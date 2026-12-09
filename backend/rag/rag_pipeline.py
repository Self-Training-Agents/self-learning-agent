import hashlib
import json
import logging
import math
import os
from typing import List, Dict, Any, Optional

import backend.config as _config
from backend.config import is_gemini_configured, MAX_INGEST_BYTES, INGEST_ALLOWED_DIR, sanitize_error_message
from backend.db.database import db_manager, utc_now
from backend.rag.document_loader import DocumentLoader
from backend.rag.chunker import TextChunker
from backend.retrieval.contextual_retrieval import detect_context, meaningful_words, CONTEXT_MAP, keyword_matches

logger = logging.getLogger("self_learning_agent.rag")

ALLOWED_INGEST_EXTENSIONS = {".txt", ".md", ".docx", ".pdf"}


def _normalize_embedding_model_id(model_name: Optional[str]) -> str:
    """Normalize Gemini model resource names (e.g. 'models/gemini-embedding-001' -> 'gemini-embedding-001')."""
    if not model_name or not isinstance(model_name, str):
        return ""
    cleaned = model_name.strip().lower()
    if cleaned.startswith("models/"):
        cleaned = cleaned[len("models/"):]
    return cleaned


def _validate_vectors(vectors: Any, expected_count: int) -> None:
    """Validate embedding count, finite numeric values, and uniform dimensions."""
    if not vectors or len(vectors) != expected_count:
        raise RuntimeError(
            f"Embedding count mismatch: expected {expected_count}, got {len(vectors) if vectors else 0}"
        )
    expected_dim = None
    for idx, vec in enumerate(vectors):
        if (
            not isinstance(vec, list)
            or not vec
            or not all(
                isinstance(x, (int, float))
                and not isinstance(x, bool)
                and math.isfinite(x)
                for x in vec
            )
        ):
            raise RuntimeError(f"Invalid embedding vector at chunk {idx}.")
        if expected_dim is None:
            expected_dim = len(vec)
        elif len(vec) != expected_dim:
            raise RuntimeError("Inconsistent embedding dimensions across chunks.")


def validate_ingest_path(file_path: str) -> str:
    """
    Validate file path against path traversal, disallowed extensions, and file-size bounds.
    In production environments, INGEST_ALLOWED_DIR must be explicitly configured (fail-closed).
    Returns resolved canonical realpath.
    """
    if not file_path or not isinstance(file_path, str) or not file_path.strip():
        raise ValueError("File path cannot be empty.")

    raw_path = file_path.strip()
    if "\x00" in raw_path:
        raise ValueError("File path contains invalid null byte.")

    resolved = os.path.realpath(raw_path)

    allowed_dir = (
        os.getenv("INGEST_ALLOWED_DIR", "").strip()
        or (INGEST_ALLOWED_DIR or "").strip()
        or getattr(_config, "INGEST_ALLOWED_DIR", "").strip()
    )
    if not allowed_dir:
        if _config.is_production_environment():
            raise PermissionError(
                "Filesystem ingestion is disabled in production when INGEST_ALLOWED_DIR is not configured."
            )
    else:
        allowed_root = os.path.realpath(allowed_dir)
        if not os.path.isdir(allowed_root):
            raise PermissionError("Configured INGEST_ALLOWED_DIR does not exist or is not a directory.")
        try:
            common = os.path.commonpath([allowed_root, resolved])
        except ValueError:
            raise PermissionError("File path is outside the allowed ingestion directory.")
        if common != allowed_root or resolved == allowed_root:
            raise PermissionError("File path is outside the allowed ingestion directory.")

    if not os.path.exists(resolved) or not os.path.isfile(resolved):
        raise FileNotFoundError(f"File not found: {file_path}")

    ext = os.path.splitext(resolved)[1].lower()
    if ext not in ALLOWED_INGEST_EXTENSIONS:
        raise ValueError(f"Unsupported file format '{ext}'. Allowed: {sorted(ALLOWED_INGEST_EXTENSIONS)}")

    size = os.path.getsize(resolved)
    if size == 0:
        raise ValueError("Cannot ingest an empty file.")
    if size > MAX_INGEST_BYTES:
        raise ValueError(f"File exceeds maximum allowed size of {MAX_INGEST_BYTES} bytes.")

    return resolved


class RAGPipeline:
    """
    RAG Pipeline Component backed by SQLite vector chunk storage.
    Supports safe document ingestion, deduplication, deletion, semantic retrieval,
    contextual reranking, and offline keyword-overlap fallback.
    """

    def __init__(
        self,
        chunk_size: int = 500,
        chunk_overlap: int = 100,
        storage_file: Optional[str] = None,
    ):
        self.loader = DocumentLoader()
        self.chunker = TextChunker(chunk_size=chunk_size, chunk_overlap=chunk_overlap)
        self._legacy_storage_file = storage_file

    def _load_chunks_from_db(self, user_id: Optional[str] = "demo_user") -> List[Dict[str, Any]]:
        if user_id is not None and not str(user_id).strip():
            raise ValueError("user_id cannot be blank when querying document chunks.")
        with db_manager.read_connection() as conn:
            if user_id is not None:
                rows = conn.execute(
                    """
                    SELECT id, document_id, user_id, chunk_id, source, text, embedding_json, embedding_model
                    FROM document_chunks
                    WHERE user_id = ?
                    ORDER BY id ASC
                    """,
                    (str(user_id).strip(),),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT id, document_id, user_id, chunk_id, source, text, embedding_json, embedding_model
                    FROM document_chunks
                    ORDER BY id ASC
                    """
                ).fetchall()
            chunks = []
            for r in rows:
                try:
                    emb = json.loads(r["embedding_json"])
                except json.JSONDecodeError:
                    emb = []
                chunks.append({
                    "id": r["id"],
                    "document_id": r["document_id"],
                    "user_id": r["user_id"],
                    "chunk_id": r["chunk_id"],
                    "source": r["source"],
                    "text": r["text"],
                    "embedding": emb if isinstance(emb, list) else [],
                    "embedding_model": r["embedding_model"],
                })
            return chunks

    def list_documents(self, user_id: str = "demo_user") -> List[Dict[str, Any]]:
        """List ingested documents and metadata owned by user_id."""
        if not user_id or not str(user_id).strip():
            raise ValueError("user_id is required to list documents.")
        clean_uid = str(user_id).strip()
        with db_manager.read_connection() as conn:
            rows = conn.execute(
                """
                SELECT document_id, user_id, filename, source_path, doc_type, chunk_count, created_at
                FROM documents
                WHERE user_id = ?
                ORDER BY created_at DESC
                """,
                (clean_uid,),
            ).fetchall()
            return [dict(r) for r in rows]

    def delete_document(self, filename: str, user_id: str = "demo_user") -> bool:
        """Remove an ingested document and its chunks owned by user_id."""
        if not filename or not filename.strip() or not user_id or not str(user_id).strip():
            return False
        with db_manager.transaction() as conn:
            cur = conn.execute(
                "DELETE FROM documents WHERE filename = ? AND user_id = ?",
                (filename.strip(), str(user_id).strip()),
            )
            return cur.rowcount > 0

    def ingest_document(self, file_path: str, user_id: str = "demo_user") -> bool:
        """
        DOCUMENT -> VALIDATE -> LOAD -> CHUNK -> GEMINI EMBEDDING -> SQLITE STORAGE (USER-SCOPED)
        """
        if not user_id or not str(user_id).strip():
            raise ValueError("user_id is required for document ingestion.")
        clean_uid = str(user_id).strip()

        try:
            safe_path = validate_ingest_path(file_path)
            doc = self.loader.load(safe_path)
        except Exception as e:
            logger.error(f"Document validation/loading failed for {file_path}: {e}")
            return False

        file_name = doc["filename"]
        content_hash = hashlib.sha256(doc["text"].encode("utf-8")).hexdigest()

        # Check duplicate document per-user by filename or identical content hash
        with db_manager.read_connection() as conn:
            existing = conn.execute(
                "SELECT document_id FROM documents WHERE user_id = ? AND (filename = ? OR content_hash = ?)",
                (clean_uid, file_name, content_hash),
            ).fetchone()
            if existing:
                logger.info(f"Document '{file_name}' (or identical content) already ingested for user. Skipping.")
                return True

        chunks = self.chunker.chunk_document(doc)
        if not chunks:
            logger.warning(f"No extractable chunks in {file_path}.")
            return False

        # Deduplicate identical chunk texts within the same document
        unique_chunks = []
        seen_texts = set()
        for c in chunks:
            norm = c["text"].strip()
            if norm and norm not in seen_texts:
                seen_texts.add(norm)
                unique_chunks.append(c)

        if not is_gemini_configured():
            logger.warning("Gemini is not configured; cannot generate embeddings for ingestion.")
            return False

        from backend.retrieval.embeddings import get_embeddings
        texts_to_embed = [c["text"] for c in unique_chunks]
        active_model = (_config.EMBEDDING_MODEL_NAME or "models/gemini-embedding-001").strip()
        try:
            vectors = get_embeddings(texts_to_embed)
            _validate_vectors(vectors, len(unique_chunks))
        except Exception as e:
            logger.error(f"Error generating embeddings for {file_path}: {sanitize_error_message(e)}")
            return False

        now = utc_now()
        with db_manager.transaction() as conn:
            db_manager.ensure_user_and_session(conn, clean_uid)
            conn.execute(
                """
                INSERT INTO documents (document_id, user_id, filename, source_path, doc_type, content_hash, chunk_count, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    doc["document_id"],
                    clean_uid,
                    file_name,
                    safe_path,
                    doc["type"],
                    content_hash,
                    len(unique_chunks),
                    now,
                ),
            )
            for i, chunk in enumerate(unique_chunks):
                conn.execute(
                    """
                    INSERT INTO document_chunks (document_id, user_id, chunk_id, source, text, embedding_json, embedding_model, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        doc["document_id"],
                        clean_uid,
                        i,
                        chunk["source"],
                        chunk["text"],
                        json.dumps(vectors[i]),
                        active_model,
                        now,
                    ),
                )

        logger.info(f"Successfully ingested {len(unique_chunks)} chunks from {file_name}")
        return True

    def reembed_stale_documents(
        self,
        target_model: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Safely re-embed existing chunks whose stored embedding_model does not match
        the active embedding model space, without destructive migrations or deleting data.
        Updates happen in a single atomic transaction only after all embeddings succeed.
        """
        resolved_model = (target_model or _config.EMBEDDING_MODEL_NAME or "models/gemini-embedding-001").strip()
        target_norm = _normalize_embedding_model_id(resolved_model)

        chunks = self._load_chunks_from_db(user_id=user_id)
        stale_chunks = [
            c for c in chunks
            if c.get("text", "").strip()
            and _normalize_embedding_model_id(c.get("embedding_model")) != target_norm
        ]
        if not stale_chunks:
            return {"updated_chunks": 0, "target_model": resolved_model, "skipped": 0}

        if not is_gemini_configured():
            raise RuntimeError("GEMINI_API_KEY is not configured; cannot re-embed stale chunks.")

        from backend.retrieval.embeddings import get_embeddings
        texts = [c["text"] for c in stale_chunks]
        vectors = get_embeddings(texts, model=resolved_model)
        _validate_vectors(vectors, len(stale_chunks))

        with db_manager.transaction() as conn:
            for chunk, vec in zip(stale_chunks, vectors):
                conn.execute(
                    """
                    UPDATE document_chunks
                    SET embedding_json = ?, embedding_model = ?
                    WHERE id = ?
                    """,
                    (json.dumps(vec), resolved_model, chunk["id"]),
                )

        logger.info(f"Re-embedded {len(stale_chunks)} stale chunk(s) to model {resolved_model}.")
        return {"updated_chunks": len(stale_chunks), "target_model": resolved_model, "skipped": 0}

    def query(
        self,
        query_text: str,
        top_k: int = 3,
        top_n_candidates: int = 10,
        user_id: str = "demo_user",
    ) -> List[Dict[str, Any]]:
        """
        QUERY -> EMBEDDING -> SEMANTIC SIMILARITY -> CONTEXTUAL RERANKING -> TOP RELEVANT CHUNKS
        Strictly scoped to chunks owned by user_id.
        """
        if not query_text or not query_text.strip():
            return []
        if not user_id or not str(user_id).strip():
            raise ValueError("user_id is required for RAG query.")
        top_k = max(1, int(top_k))
        top_n_candidates = max(top_k, int(top_n_candidates))

        chunks = self._load_chunks_from_db(user_id=str(user_id).strip())
        if not chunks:
            return []

        if not is_gemini_configured():
            logger.debug("Gemini not configured; falling back to text matching for RAG query.")
            return self._fallback_text_query(query_text, chunks, top_k)

        from backend.retrieval.embeddings import get_embedding
        from backend.retrieval.semantic_search import cosine_similarity

        try:
            query_vector = get_embedding(query_text)
        except Exception as e:
            logger.warning(f"Error generating query embedding ({sanitize_error_message(e)}); falling back to text matching.")
            return self._fallback_text_query(query_text, chunks, top_k)

        active_model_norm = _normalize_embedding_model_id(_config.EMBEDDING_MODEL_NAME)
        scored_chunks = []
        incompatible_count = 0
        for chunk in chunks:
            emb = chunk.get("embedding")
            if not emb:
                continue
            chunk_model_norm = _normalize_embedding_model_id(chunk.get("embedding_model"))
            # Never compare vectors generated by a different/legacy embedding model space
            if chunk_model_norm != active_model_norm:
                incompatible_count += 1
                continue
            sim = cosine_similarity(query_vector, emb)
            scored_chunks.append({
                "chunk": chunk,
                "semantic_score": sim,
            })

        if incompatible_count > 0:
            logger.warning(
                f"Skipped vector comparison for {incompatible_count} chunk(s) embedded with an "
                f"incompatible/legacy model space; re-embed stale documents to upgrade them to "
                f"{_config.EMBEDDING_MODEL_NAME}."
            )

        scored_chunks.sort(key=lambda x: x["semantic_score"], reverse=True)
        candidates = scored_chunks[:top_n_candidates]
        if not candidates:
            return self._fallback_text_query(query_text, chunks, top_k)

        detected_contexts = detect_context(query_text)
        query_words = meaningful_words(query_text)

        reranked = []
        for c in candidates:
            chunk_data = c["chunk"]
            text_content = chunk_data.get("text", "").lower()
            content_words = meaningful_words(text_content)

            raw_context = len(query_words & content_words) * 2.0
            for context in detected_contexts:
                context_keywords = CONTEXT_MAP.get(context, [])
                if any(keyword_matches(text_content, k) for k in context_keywords):
                    raw_context += 10.0

            c["raw_context"] = raw_context
            reranked.append(c)

        max_context = max([c["raw_context"] for c in reranked]) if reranked else 0.0
        SEMANTIC_WEIGHT = 0.6
        CONTEXT_WEIGHT = 0.4

        final_results = []
        for c in reranked:
            context_score = (c["raw_context"] / max_context) if max_context > 0 else 0.0
            # Filter clearly irrelevant chunks when there's zero word overlap and low similarity
            if c["raw_context"] == 0.0 and c["semantic_score"] < 0.30:
                continue

            final_score = (SEMANTIC_WEIGHT * c["semantic_score"]) + (CONTEXT_WEIGHT * context_score)
            final_results.append({
                "text": c["chunk"]["text"],
                "source": c["chunk"]["source"],
                "chunk_id": c["chunk"]["chunk_id"],
                "semantic_score": c["semantic_score"],
                "final_score": final_score,
            })

        final_results.sort(key=lambda x: x["final_score"], reverse=True)
        return final_results[:top_k]

    def _fallback_text_query(
        self,
        query_text: str,
        chunks: List[Dict[str, Any]],
        top_k: int,
    ) -> List[Dict[str, Any]]:
        query_words = meaningful_words(query_text)
        if not query_words:
            return []
        matches = []
        for chunk in chunks:
            text = chunk.get("text", "")
            words = meaningful_words(text)
            overlap = len(query_words & words)
            if overlap > 0:
                matches.append({
                    "text": text,
                    "source": chunk.get("source", "unknown"),
                    "chunk_id": chunk.get("chunk_id", 0),
                    "semantic_score": 0.0,
                    "final_score": float(overlap),
                })
        matches.sort(key=lambda x: x["final_score"], reverse=True)
        return matches[:top_k]
