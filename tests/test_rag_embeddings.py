import json
import math
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

import backend.config as backend_config
from backend.config import GeminiAPIError, GeminiConfigError, GeminiRateLimitError
from backend.db.database import db_manager, utc_now
from backend.main import app
from backend.rag.rag_pipeline import RAGPipeline
from backend.retrieval.embeddings import get_embedding, get_embeddings

client = TestClient(app)


def _make_fake_vector(dim: int = 768, dominant_idx: int = 0) -> list[float]:
    vec = [0.01] * dim
    vec[dominant_idx % dim] = 1.0
    return vec


def _make_embed_response(vectors: list[list[float]]):
    return SimpleNamespace(
        embeddings=[SimpleNamespace(values=vec) for vec in vectors]
    )


# ─── A. Embedding Tests ───────────────────────────────────────────────────────


def test_single_text_embedding_uses_gemini_embedding_001_and_normalizes(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-123456789")
    monkeypatch.setattr(backend_config, "GEMINI_API_KEY", "test-key-123456789")
    monkeypatch.setattr(backend_config, "EMBEDDING_MODEL_NAME", "models/gemini-embedding-001")
    monkeypatch.setattr(backend_config, "EMBEDDING_OUTPUT_DIMENSIONALITY", 768)

    raw_vec = _make_fake_vector(768, dominant_idx=3)
    mock_client = MagicMock()
    mock_client.models.embed_content.return_value = _make_embed_response([raw_vec])

    with patch("backend.retrieval.embeddings.get_client", return_value=mock_client):
        vec = get_embedding("Self-learning agent RAG retrieval test.")

    assert len(vec) == 768
    assert all(isinstance(x, float) and math.isfinite(x) for x in vec)
    norm = math.sqrt(sum(x * x for x in vec))
    assert norm == pytest.approx(1.0, abs=1e-6)

    call_kwargs = mock_client.models.embed_content.call_args.kwargs
    assert call_kwargs["model"] == "models/gemini-embedding-001"
    assert call_kwargs["contents"] == "Self-learning agent RAG retrieval test."
    assert call_kwargs["config"].output_dimensionality == 768


def test_batch_embedding_and_sub_batching(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-123456789")
    monkeypatch.setattr(backend_config, "GEMINI_API_KEY", "test-key-123456789")

    texts = [f"Document chunk number {i}" for i in range(105)]
    mock_client = MagicMock()

    def _side_effect(*, model, contents, config=None):
        assert model == "models/gemini-embedding-001"
        assert config.output_dimensionality == 768
        assert isinstance(contents, list)
        assert len(contents) <= 100
        return _make_embed_response(
            [_make_fake_vector(768, dominant_idx=idx) for idx, _ in enumerate(contents)]
        )

    mock_client.models.embed_content.side_effect = _side_effect

    with patch("backend.retrieval.embeddings.get_client", return_value=mock_client):
        vectors = get_embeddings(texts)

    assert mock_client.models.embed_content.call_count == 2
    assert len(vectors) == 105
    assert all(len(v) == 768 for v in vectors)
    for v in vectors:
        assert math.sqrt(sum(x * x for x in v)) == pytest.approx(1.0, abs=1e-6)


def test_batch_embedding_sequential_fallback_on_failure_and_count_mismatch(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-123456789")
    monkeypatch.setattr(backend_config, "GEMINI_API_KEY", "test-key-123456789")

    texts = ["Chunk A", "Chunk B", "Chunk C"]
    mock_client = MagicMock()

    def _side_effect(*, model, contents, config=None):
        if isinstance(contents, list):
            # Simulate non-transient batch failure so fallback triggers immediately
            raise RuntimeError("Batch request payload rejected")
        idx = texts.index(contents)
        return _make_embed_response([_make_fake_vector(768, dominant_idx=idx)])

    mock_client.models.embed_content.side_effect = _side_effect

    with patch("backend.retrieval.embeddings.get_client", return_value=mock_client):
        vectors = get_embeddings(texts)

    assert len(vectors) == 3
    assert all(len(v) == 768 for v in vectors)
    # 1 failed batch call + 3 sequential fallback calls
    assert mock_client.models.embed_content.call_count == 4

    # Also test fallback when batch returns wrong number of embeddings
    mock_client.reset_mock()

    def _mismatch_side_effect(*, model, contents, config=None):
        if isinstance(contents, list):
            return _make_embed_response([_make_fake_vector(768, dominant_idx=0)])
        idx = texts.index(contents)
        return _make_embed_response([_make_fake_vector(768, dominant_idx=idx + 10)])

    mock_client.models.embed_content.side_effect = _mismatch_side_effect

    with patch("backend.retrieval.embeddings.get_client", return_value=mock_client):
        vectors_mismatch = get_embeddings(texts)

    assert len(vectors_mismatch) == 3
    assert mock_client.models.embed_content.call_count == 4


def test_embedding_empty_input_handling(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-123456789")
    monkeypatch.setattr(backend_config, "GEMINI_API_KEY", "test-key-123456789")

    with pytest.raises(ValueError):
        get_embedding("")

    with pytest.raises(ValueError):
        get_embedding("   \n\t  ")

    with pytest.raises(ValueError):
        get_embeddings([])

    with pytest.raises(ValueError):
        get_embeddings(["valid text", "   "])


@pytest.mark.parametrize(
    "bad_response",
    [
        None,
        SimpleNamespace(embeddings=[]),
        SimpleNamespace(embeddings=[SimpleNamespace(values=None)]),
        SimpleNamespace(embeddings=[SimpleNamespace(values=[])]),
        SimpleNamespace(embeddings=[SimpleNamespace(values=[0.1, float("nan"), 0.2])]),
        SimpleNamespace(embeddings=[SimpleNamespace(values=[0.1, float("inf"), 0.2])]),
        SimpleNamespace(embeddings=[SimpleNamespace(values=["bad", 0.2])]),
        SimpleNamespace(embeddings=[SimpleNamespace(values=[True, 0.2])]),
        SimpleNamespace(embeddings=[SimpleNamespace(values=[0.0, 0.0, 0.0])]),
    ],
)
def test_invalid_embedding_response_handling(monkeypatch, bad_response):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-123456789")
    monkeypatch.setattr(backend_config, "GEMINI_API_KEY", "test-key-123456789")

    mock_client = MagicMock()
    mock_client.models.embed_content.return_value = bad_response

    with patch("backend.retrieval.embeddings.get_client", return_value=mock_client):
        with pytest.raises(RuntimeError):
            get_embedding("Test invalid vector handling")


def test_embedding_api_failure_handling_and_auth_propagation(monkeypatch):
    with pytest.raises(GeminiConfigError):
        get_embedding("No API key configured")

    with pytest.raises(GeminiConfigError):
        get_embeddings(["No API key configured"])

    monkeypatch.setenv("GEMINI_API_KEY", "AIzaSyFakeSecretKey1234567890")
    monkeypatch.setattr(backend_config, "GEMINI_API_KEY", "AIzaSyFakeSecretKey1234567890")
    monkeypatch.setattr(backend_config, "GEMINI_MAX_RETRIES", 2)
    monkeypatch.setattr(backend_config, "GEMINI_RETRY_BASE_DELAY", 0.0)

    mock_client = MagicMock()
    mock_client.models.embed_content.side_effect = RuntimeError(
        "404 NOT_FOUND with key AIzaSyFakeSecretKey1234567890"
    )
    with patch("backend.retrieval.embeddings.get_client", return_value=mock_client):
        with pytest.raises(GeminiAPIError) as exc_info:
            get_embedding("Trigger 404")
        assert "AIzaSyFakeSecretKey1234567890" not in str(exc_info.value)

    mock_client.reset_mock()
    mock_client.models.embed_content.side_effect = RuntimeError("401 UNAUTHENTICATED")
    with patch("backend.retrieval.embeddings.get_client", return_value=mock_client):
        with pytest.raises(GeminiConfigError):
            get_embeddings(["Chunk 1", "Chunk 2", "Chunk 3"])
        assert mock_client.models.embed_content.call_count == 1

    mock_client.reset_mock()
    mock_client.models.embed_content.side_effect = RuntimeError("429 RESOURCE_EXHAUSTED")
    with patch("backend.retrieval.embeddings.get_client", return_value=mock_client):
        with pytest.raises(GeminiRateLimitError):
            get_embedding("Trigger rate limit")


# ─── B, C, D. Full Ingestion, Persistence, Retrieval, RAG Chat, Deletion ──────


def test_full_rag_lifecycle_ingest_persist_retrieve_chat_delete(tmp_path, monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-123456789")
    monkeypatch.setattr(backend_config, "GEMINI_API_KEY", "test-key-123456789")

    doc_path = tmp_path / "orbit_project_spec.md"
    doc_path.write_text(
        "# Project ORBIT-Q7 Specification\n\n"
        "The verification phrase for Project ORBIT-Q7 is SILVER COMET 4821.\n"
        "The project coordinator is Mira Sen.\n\n"
        + ("Additional operational telemetry notes for system monitoring. " * 20),
        encoding="utf-8",
    )

    def _embed_side_effect(*, model, contents, config=None):
        assert model == "models/gemini-embedding-001"
        assert config.output_dimensionality == 768
        items = contents if isinstance(contents, list) else [contents]
        vecs = []
        for item in items:
            if "ORBIT-Q7" in item or "verification phrase" in item or "Mira Sen" in item:
                vecs.append(_make_fake_vector(768, dominant_idx=0))
            else:
                vecs.append(_make_fake_vector(768, dominant_idx=5))
        return _make_embed_response(vecs)

    mock_client = MagicMock()
    mock_client.models.embed_content.side_effect = _embed_side_effect

    with patch("backend.retrieval.embeddings.get_client", return_value=mock_client):
        ingest_res = client.post("/ingest", json={"file_path": str(doc_path)})
        assert ingest_res.status_code == 200
        assert ingest_res.json() == {
            "success": True,
            "message": "Document ingested successfully.",
        }

        docs_res = client.get("/documents")
        assert docs_res.status_code == 200
        docs_data = docs_res.json()
        assert docs_data["count"] == 1
        doc_meta = docs_data["documents"][0]
        assert doc_meta["filename"] == "orbit_project_spec.md"
        assert doc_meta["doc_type"] == ".md"
        assert doc_meta["chunk_count"] >= 2

        with db_manager.read_connection() as conn:
            chunk_rows = conn.execute(
                "SELECT document_id, chunk_id, source, text, embedding_json, embedding_model FROM document_chunks"
            ).fetchall()
            assert len(chunk_rows) == doc_meta["chunk_count"]
            for row in chunk_rows:
                assert row["source"] == "orbit_project_spec.md"
                assert row["embedding_model"] == "models/gemini-embedding-001"
                emb = json.loads(row["embedding_json"])
                assert len(emb) == 768
                assert math.sqrt(sum(x * x for x in emb)) == pytest.approx(1.0, abs=1e-6)

        rag = RAGPipeline()
        hits = rag.query("What verification phrase does Project ORBIT-Q7 use?", top_k=2)
        assert len(hits) >= 1
        assert "SILVER COMET 4821" in hits[0]["text"]
        assert hits[0]["source"] == "orbit_project_spec.md"
        assert hits[0]["semantic_score"] > 0.9

        captured = {}

        def _fake_run_agent(*, messages, memories, rag_chunks, guidance_rules):
            captured["rag_chunks"] = rag_chunks
            return "Project ORBIT-Q7 uses the verification phrase SILVER COMET 4821."

        with patch("backend.main.run_agent", side_effect=_fake_run_agent):
            chat_res = client.post(
                "/chat",
                json={
                    "user_id": "rag_test_user",
                    "session_id": "rag_sess_1",
                    "message": "What verification phrase does Project ORBIT-Q7 use?",
                    "use_rag": True,
                    "use_memory": False,
                },
            )
        assert chat_res.status_code == 200
        chat_data = chat_res.json()
        assert "SILVER COMET 4821" in chat_data["response"]
        assert len(chat_data["rag_chunks_used"]) >= 1
        assert any("SILVER COMET 4821" in c["text"] for c in captured["rag_chunks"])

        del_res = client.delete("/documents/orbit_project_spec.md")
        assert del_res.status_code == 200
        assert del_res.json() == {"success": True, "filename": "orbit_project_spec.md"}

        assert client.get("/documents").json() == {"count": 0, "documents": []}
        with db_manager.read_connection() as conn:
            remaining_docs = conn.execute("SELECT COUNT(*) FROM documents").fetchone()[0]
            remaining_chunks = conn.execute("SELECT COUNT(*) FROM document_chunks").fetchone()[0]
            assert remaining_docs == 0
            assert remaining_chunks == 0


def test_failed_ingestion_leaves_zero_partial_records(tmp_path, monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-123456789")
    monkeypatch.setattr(backend_config, "GEMINI_API_KEY", "test-key-123456789")

    doc_path = tmp_path / "failing_doc.txt"
    doc_path.write_text("First chunk content.\n\nSecond chunk content.", encoding="utf-8")

    mock_client = MagicMock()
    mock_client.models.embed_content.side_effect = RuntimeError("404 NOT_FOUND")

    with patch("backend.retrieval.embeddings.get_client", return_value=mock_client):
        res = client.post("/ingest", json={"file_path": str(doc_path)})

    assert res.status_code == 200
    assert res.json()["success"] is False
    assert client.get("/documents").json()["count"] == 0

    with db_manager.read_connection() as conn:
        assert conn.execute("SELECT COUNT(*) FROM documents").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM document_chunks").fetchone()[0] == 0

    with patch("backend.retrieval.embeddings.get_embeddings", return_value=[]):
        res2 = client.post("/ingest", json={"file_path": str(doc_path)})

    assert res2.status_code == 200
    assert res2.json()["success"] is False
    with db_manager.read_connection() as conn:
        assert conn.execute("SELECT COUNT(*) FROM documents").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM document_chunks").fetchone()[0] == 0


def test_incompatible_legacy_vectors_not_compared_and_safe_reembedding(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-123456789")
    monkeypatch.setattr(backend_config, "GEMINI_API_KEY", "test-key-123456789")

    # Seed legacy 768-dim chunks from text-embedding-004 (one explicit, one NULL metadata)
    legacy_vec = _make_fake_vector(768, dominant_idx=2)
    now = utc_now()
    with db_manager.transaction() as conn:
        conn.execute(
            """
            INSERT INTO documents (document_id, filename, source_path, doc_type, content_hash, chunk_count, created_at)
            VALUES ('legacy-doc-1', 'legacy_004.txt', '/tmp/legacy_004.txt', '.txt', 'hash-legacy-1', 2, ?)
            """,
            (now,),
        )
        conn.execute(
            """
            INSERT INTO document_chunks (document_id, chunk_id, source, text, embedding_json, embedding_model, created_at)
            VALUES ('legacy-doc-1', 0, 'legacy_004.txt', 'Legacy compatibility note for migration.', ?, 'models/text-embedding-004', ?)
            """,
            (json.dumps(legacy_vec), now),
        )
        conn.execute(
            """
            INSERT INTO document_chunks (document_id, chunk_id, source, text, embedding_json, embedding_model, created_at)
            VALUES ('legacy-doc-1', 1, 'legacy_004.txt', 'Unlabeled legacy vector chunk.', ?, NULL, ?)
            """,
            (json.dumps(legacy_vec), now),
        )

    mock_client = MagicMock()
    mock_client.models.embed_content.return_value = _make_embed_response(
        [_make_fake_vector(768, dominant_idx=2)]
    )

    rag = RAGPipeline()

    # 1. Incompatible legacy vectors must NOT be compared via cosine_similarity against gemini-embedding-001
    with patch("backend.retrieval.embeddings.get_client", return_value=mock_client), \
         patch("backend.retrieval.semantic_search.cosine_similarity") as mock_cos:
        hits = rag.query("Legacy compatibility migration", top_k=2)

    mock_cos.assert_not_called()
    # Safe text-overlap fallback still finds matching chunks without using incompatible vector scores
    assert len(hits) == 2
    assert hits[0]["chunk_id"] == 0
    assert hits[0]["source"] == "legacy_004.txt"
    assert all(h["semantic_score"] == 0.0 for h in hits)

    # 2. Failed re-embedding leaves existing records untouched
    failing_client = MagicMock()
    failing_client.models.embed_content.side_effect = RuntimeError("API failure")
    with patch("backend.retrieval.embeddings.get_client", return_value=failing_client):
        with pytest.raises(GeminiAPIError):
            rag.reembed_stale_documents()

    with db_manager.read_connection() as conn:
        models_before = [
            r["embedding_model"]
            for r in conn.execute("SELECT embedding_model FROM document_chunks ORDER BY chunk_id").fetchall()
        ]
    assert models_before == ["models/text-embedding-004", None]

    # 3. Safe atomic re-embedding upgrades all stale chunks to models/gemini-embedding-001
    upgrade_client = MagicMock()
    upgrade_client.models.embed_content.side_effect = lambda *, model, contents, config=None: _make_embed_response(
        [_make_fake_vector(768, dominant_idx=2) for _ in (contents if isinstance(contents, list) else [contents])]
    )
    with patch("backend.retrieval.embeddings.get_client", return_value=upgrade_client):
        summary = rag.reembed_stale_documents()
        assert summary["updated_chunks"] == 2
        assert summary["target_model"] == "models/gemini-embedding-001"

        # Calling again is a no-op
        assert rag.reembed_stale_documents()["updated_chunks"] == 0

        # Now semantic similarity runs cleanly on the upgraded chunks
        upgraded_hits = rag.query("Legacy compatibility migration", top_k=1)

    assert len(upgraded_hits) == 1
    assert upgraded_hits[0]["semantic_score"] > 0.9
