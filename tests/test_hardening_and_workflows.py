import concurrent.futures
import json
from unittest.mock import MagicMock, patch
import pytest
from fastapi.testclient import TestClient

from backend.config import (
    GeminiRateLimitError,
    GeminiTimeoutError,
    call_with_retry,
    sanitize_error_message,
)
from backend.db.database import db_manager
from backend.db.migrations import migrate_json_to_sqlite
from backend.evaluation.metrics import (
    evaluate_retrieval_ir,
    hit_rate_at_k,
    mean_reciprocal_rank,
    precision_at_k,
    recall_at_k,
)
from backend.evaluation.response_evaluator import AcceptanceConfig, ResponseEvaluator
from backend.learning.feedback_store import FeedbackStore
from backend.learning.learning_history import LearningHistoryStore
from backend.learning.self_learning import SelfLearningOptimizer
from backend.main import app
from backend.memory.memory_store import (
    SessionStore,
    delete_memory,
    detect_memory_conflict,
    load_memories,
    save_memory,
)
from backend.rag.rag_pipeline import RAGPipeline

client = TestClient(app)


# ─── 1. Gemini Retry, Timeout, Rate Limit & Key Redaction ────────────────────

def test_gemini_retry_on_transient_rate_limit():
    attempts = {"count": 0}

    def flaky():
        attempts["count"] += 1
        if attempts["count"] < 3:
            raise RuntimeError("429 RESOURCE_EXHAUSTED rate limit")
        return "recovered"

    result = call_with_retry(flaky, operation_name="test_flaky", max_retries=3, base_delay=0.01)
    assert result == "recovered"
    assert attempts["count"] == 3


def test_gemini_exhausted_rate_limit_and_timeout_errors():
    def always_429():
        raise RuntimeError("429 rate limit exceeded")

    with pytest.raises(GeminiRateLimitError):
        call_with_retry(always_429, max_retries=2, base_delay=0.01)

    def always_timeout():
        raise TimeoutError("request timed out")

    with pytest.raises(GeminiTimeoutError):
        call_with_retry(always_timeout, max_retries=2, base_delay=0.01)


def test_api_key_redaction(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "AIzaSyFakeSecretKey1234567890")
    redacted = sanitize_error_message("Failed with key AIzaSyFakeSecretKey1234567890 in URL")
    assert "AIzaSyFakeSecretKey1234567890" not in redacted
    assert "[REDACTED_API_KEY]" in redacted


# ─── 2. Memory Deletion, Conflict Detection & Multi-User Isolation ───────────

def test_memory_isolation_conflict_detection_and_deletion():
    save_memory("alice", {
        "content": "User prefers Java for competitive programming.",
        "type": "preference",
        "scope": "competitive programming",
        "importance": 0.9,
    })
    save_memory("bob", {
        "content": "User prefers C++ for competitive programming.",
        "type": "preference",
        "scope": "competitive programming",
        "importance": 0.9,
    })

    alice_mems = load_memories("alice")
    bob_mems = load_memories("bob")
    assert len(alice_mems) == 1
    assert len(bob_mems) == 1
    assert alice_mems[0]["content"] != bob_mems[0]["content"]

    conflict = detect_memory_conflict("alice", {
        "content": "User prefers Rust for competitive programming.",
        "type": "preference",
        "scope": "competitive programming",
    })
    assert conflict is not None
    assert "Java" in conflict["content"]

    mem_id = alice_mems[0]["id"]
    del_res = client.delete(f"/memories/alice/{mem_id}")
    assert del_res.status_code == 200
    assert load_memories("alice") == []
    assert len(load_memories("bob")) == 1  # Bob untouched


# ─── 3. RAG Security, Deduplication & Deletion ───────────────────────────────

def test_rag_security_and_document_lifecycle(tmp_path, monkeypatch):
    allowed_dir = tmp_path / "allowed"
    allowed_dir.mkdir()
    outside_file = tmp_path / "secret.txt"
    outside_file.write_text("Top secret outside allowed dir.", encoding="utf-8")

    monkeypatch.setenv("INGEST_ALLOWED_DIR", str(allowed_dir))
    import backend.rag.rag_pipeline as rag_mod
    monkeypatch.setattr(rag_mod, "INGEST_ALLOWED_DIR", str(allowed_dir))

    res_forbidden = client.post("/ingest", json={"file_path": str(outside_file)})
    assert res_forbidden.status_code == 403

    bad_ext = allowed_dir / "script.py"
    bad_ext.write_text("print('hi')", encoding="utf-8")
    res_bad_ext = client.post("/ingest", json={"file_path": str(bad_ext)})
    assert res_bad_ext.status_code == 400

    valid_doc = allowed_dir / "notes.md"
    valid_doc.write_text("FastAPI supports async endpoints and OpenAPI schemas.", encoding="utf-8")

    rag = RAGPipeline()
    with patch("backend.rag.rag_pipeline.is_gemini_configured", return_value=True), \
         patch("backend.retrieval.embeddings.is_gemini_configured", return_value=True), \
         patch("backend.retrieval.embeddings.get_embeddings", return_value=[[0.2, 0.8]]), \
         patch("backend.retrieval.embeddings.get_embedding", return_value=[0.2, 0.8]):
        assert rag.ingest_document(str(valid_doc)) is True
        # Duplicate content ingested under different name is skipped cleanly
        dup_doc = allowed_dir / "notes_copy.md"
        dup_doc.write_text("FastAPI supports async endpoints and OpenAPI schemas.", encoding="utf-8")
        assert rag.ingest_document(str(dup_doc)) is True
        assert len(rag.list_documents()) == 1
        assert rag.delete_document("notes.md") is True
        assert len(rag.list_documents()) == 0


# ─── 4. Information Retrieval Metrics ────────────────────────────────────────

def test_ir_metrics_precision_recall_mrr_hit_rate():
    retrieved = ["doc_b", "doc_a", "doc_c"]
    relevant = {"doc_a", "doc_d"}

    assert precision_at_k(retrieved, relevant, 2) == pytest.approx(0.5)
    assert recall_at_k(retrieved, relevant, 2) == pytest.approx(0.5)
    assert mean_reciprocal_rank([
        {"retrieved": ["doc_b", "doc_a"], "relevant": {"doc_a"}},
        {"retrieved": ["doc_a"], "relevant": {"doc_a"}},
    ]) == pytest.approx(0.75)
    assert hit_rate_at_k([
        {"retrieved": ["doc_b", "doc_a"], "relevant": {"doc_a"}},
        {"retrieved": ["doc_x"], "relevant": {"doc_a"}},
    ], k=2) == pytest.approx(0.5)

    ir_summary = evaluate_retrieval_ir([
        {"expected_memory": "mem_1", "contextual": [{"content": "mem_1"}]},
        {"expected_memory": None, "contextual": []},
    ], k=3, mode_key="contextual")
    assert ir_summary["precision_at_k"] == 1.0
    assert ir_summary["recall_at_k"] == 1.0
    assert ir_summary["mrr"] == 1.0
    assert ir_summary["hit_rate"] == 1.0


# ─── 5. Legacy JSON -> SQLite Migration & Backup ─────────────────────────────

def test_legacy_json_migration_and_backup(tmp_path):
    mem_file = tmp_path / "memory.json"
    fb_file = tmp_path / "feedback.json"
    int_file = tmp_path / "interactions.json"
    lh_file = tmp_path / "learning_history.json"
    rag_file = tmp_path / "rag_store.json"
    corrupt_file = tmp_path / "corrupt.json"

    mem_file.write_text(json.dumps({
        "migrated_user": [{"content": "User likes Go.", "type": "preference", "scope": "general", "importance": 0.8}]
    }), encoding="utf-8")
    int_file.write_text(json.dumps({
        "int_mig_1": {"user_id": "migrated_user", "session_id": "s1", "query": "hi", "response": "hello"}
    }), encoding="utf-8")
    fb_file.write_text(json.dumps([
        {"feedback_id": "fb_mig_1", "interaction_id": "int_mig_1", "user_id": "migrated_user",
         "session_id": "s1", "query": "hi", "response": "hello", "rating": "positive"}
    ]), encoding="utf-8")
    lh_file.write_text(json.dumps({
        "active_guidance": ["Always verify explicit user constraints."],
        "proposals": []
    }), encoding="utf-8")
    rag_file.write_text(json.dumps([
        {"document_id": "d1", "chunk_id": 0, "source": "doc.txt", "text": "Sample text", "embedding": [0.1, 0.2]}
    ]), encoding="utf-8")
    corrupt_file.write_text("{broken json", encoding="utf-8")

    counts = migrate_json_to_sqlite(
        db=db_manager,
        memory_file=str(mem_file),
        rag_file=str(rag_file),
        feedback_file=str(fb_file),
        interactions_file=str(int_file),
        learning_history_file=str(lh_file),
        backup_dir=str(tmp_path / "backups"),
    )
    assert counts["memories"] == 1
    assert counts["interactions"] == 1
    assert counts["feedback"] == 1
    assert counts["guidance"] == 1
    assert counts["chunks"] == 1
    # Original JSON files preserved + backups created
    assert mem_file.exists()
    assert (tmp_path / "backups" / "memory.json.bak").exists()

    assert len(load_memories("migrated_user")) == 1
    assert len(FeedbackStore().load_feedback()) == 1
    assert LearningHistoryStore().get_active_guidance() == ["Always verify explicit user constraints."]

    # Corrupt file recovery test
    migrate_json_to_sqlite(
        db=db_manager,
        memory_file=str(corrupt_file),
        rag_file=str(tmp_path / "nonexistent_rag.json"),
        feedback_file=str(tmp_path / "nonexistent_fb.json"),
        interactions_file=str(tmp_path / "nonexistent_int.json"),
        learning_history_file=str(tmp_path / "nonexistent_lh.json"),
        backup_dir=str(tmp_path / "backups"),
    )

    # Backup DB test
    backup_db = tmp_path / "backup_agent.db"
    db_manager.create_backup(str(backup_db))
    assert backup_db.exists() and backup_db.stat().st_size > 0


# ─── 6. Before-vs-After Response Evaluation (Mocked LLM Judge & Inconclusive) ─

def test_response_evaluator_llm_judge_and_inconclusive():
    with open("evaluations/validation_scenarios.json", "r", encoding="utf-8") as f:
        scenarios = json.load(f)

    # 1. Insufficient cases -> inconclusive
    ev_small = ResponseEvaluator(acceptance_config=AcceptanceConfig(min_cases_evaluated=5))
    res_inc = ev_small.evaluate_candidate(scenarios[:2], [], "Always check preferences.")
    assert res_inc["status"] == "inconclusive"
    assert res_inc["accepted"] is False

    # 2. Blinded LLM-as-a-Judge mock with repeat uncertainty tracking
    judge_scores = {
        "A": {k: 0.9 for k in (
            "query_relevance", "instruction_adherence", "user_preference_adherence",
            "memory_utilization", "contextual_correctness", "response_completeness",
            "conciseness", "consistency",
        )},
        "B": {k: 0.9 for k in (
            "query_relevance", "instruction_adherence", "user_preference_adherence",
            "memory_utilization", "contextual_correctness", "response_completeness",
            "conciseness", "consistency",
        )},
    }
    mock_resp = MagicMock()
    mock_resp.text = json.dumps(judge_scores)
    mock_client = MagicMock()
    mock_client.models.generate_content.return_value = mock_resp

    ev_judge = ResponseEvaluator(
        acceptance_config=AcceptanceConfig(min_improvement=2.0, repeat_count=2, use_llm_judge=True),
        response_generator=lambda **kw: "Deterministic mock response",
    )
    with patch("backend.evaluation.response_evaluator.is_gemini_configured", return_value=True), \
         patch("backend.evaluation.response_evaluator.get_client", return_value=mock_client):
        res_judge = ev_judge.evaluate_candidate(scenarios[:5], [], "Always verify user constraints.", use_live_llm=True)

    # Identical scores for A and B -> improvement 0.0 -> marked inconclusive, not accepted!
    assert res_judge["status"] == "inconclusive"
    assert res_judge["accepted"] is False
    assert res_judge["score_stddev"] == 0.0


# ─── 7. API Hardening: Auth, Pagination, Request ID & Input Size ─────────────

def test_api_hardening_auth_pagination_and_limits(monkeypatch):
    monkeypatch.setenv("API_AUTH_TOKEN", "secret-test-token")

    unauth = client.post("/feedback", json={"query": "q", "response": "r", "rating": "positive"})
    assert unauth.status_code == 401

    auth_res = client.post(
        "/feedback",
        headers={"Authorization": "Bearer secret-test-token"},
        json={"query": "q1", "response": "r1", "rating": "positive"},
    )
    assert auth_res.status_code == 200
    assert "X-Request-ID" in auth_res.headers

    client.post(
        "/feedback",
        headers={"X-API-Key": "secret-test-token"},
        json={"query": "q2", "response": "r2", "rating": "negative"},
    )

    unauth_get = client.get("/feedback?limit=1&offset=1")
    assert unauth_get.status_code == 401

    page = client.get(
        "/feedback?limit=1&offset=1",
        headers={"Authorization": "Bearer secret-test-token"},
    )
    assert page.status_code == 200
    assert page.json()["total"] == 2
    assert len(page.json()["feedback"]) == 1

    # Oversized message rejected
    huge = client.post(
        "/chat",
        headers={"X-API-Key": "secret-test-token"},
        json={"user_id": "u1", "message": "x" * 15000},
    )
    assert huge.status_code == 422


# ─── 8. Workflow D (Restart Persistence) & Concurrency Safety ────────────────

def test_server_restart_persistence_workflow_d(tmp_path):
    # Turn 1 via /chat
    with patch("backend.main.is_gemini_configured", return_value=True), \
         patch("backend.main.extract_memory", return_value={
             "should_remember": True,
             "content": "User prefers Java for competitive programming.",
             "type": "preference",
             "scope": "competitive programming",
             "importance": 0.9,
         }), \
         patch("backend.main.run_agent", return_value="Python solution"):
        r1 = client.post("/chat", json={
            "user_id": "restart_user",
            "session_id": "restart_sess",
            "message": "Solve a Codeforces problem.",
        })
        assert r1.status_code == 200
        iid = r1.json()["interaction_id"]

    # Negative feedback
    fb = client.post("/feedback", json={
        "interaction_id": iid,
        "rating": "negative",
        "comment": "Should have used Java for competitive programming contest.",
    })
    assert fb.status_code == 200

    # Optimize -> accepts rule
    with patch("backend.learning.self_learning.is_gemini_configured", return_value=False):
        opt = client.post("/learning/optimize", json={"limit": 10})
    assert opt.status_code == 200
    assert opt.json()["proposal"]["status"] == "accepted"

    # Simulate restart by clearing initialized path cache and creating fresh store instances
    db_manager._initialized_paths.clear()
    fresh_sess = SessionStore().get_messages("restart_user", "restart_sess")
    assert len(fresh_sess) == 2
    assert len(load_memories("restart_user")) == 1
    assert len(FeedbackStore().load_feedback()) == 1
    assert len(LearningHistoryStore().get_active_guidance()) == 1

    # Stats check via API after restart
    hist = client.get("/learning/history").json()
    stats = hist["statistics"]
    assert stats["before_learning_avg_score"] > 0
    assert stats["after_learning_avg_score"] >= stats["before_learning_avg_score"]
    assert len(stats["historical_comparisons"]) == 1


def test_concurrent_requests_safety():
    def worker(i: int):
        res = client.post("/feedback", json={
            "user_id": f"conc_user_{i % 3}",
            "session_id": f"sess_{i}",
            "query": f"Query {i}",
            "response": f"Response {i}",
            "rating": "positive" if i % 2 == 0 else "negative",
        })
        return res.status_code

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        codes = list(pool.map(worker, range(16)))

    assert all(c == 200 for c in codes)
    assert FeedbackStore().get_feedback_stats()["total_feedback"] == 16
