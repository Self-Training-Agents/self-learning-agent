import hashlib
import json
import logging
import os
import shutil
from typing import Dict, Any, Optional

from backend.config import is_production_environment
from backend.db.database import DatabaseManager, LEGACY_QUARANTINE_USER_ID, db_manager, utc_now

logger = logging.getLogger("self_learning_agent.migrations")


def _safe_load_json(path: str) -> Any:
    if not path or not os.path.exists(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (json.JSONDecodeError, OSError) as e:
        logger.warning(f"Skipping unreadable JSON migration source {path}: {e}")
        return None


def _backup_legacy_file(path: str, backup_dir: str) -> None:
    if not os.path.exists(path):
        return
    os.makedirs(backup_dir, exist_ok=True)
    base = os.path.basename(path)
    dst = os.path.join(backup_dir, f"{base}.bak")
    if not os.path.exists(dst):
        shutil.copy2(path, dst)


def migrate_json_to_sqlite(
    db: Optional[DatabaseManager] = None,
    memory_file: Optional[str] = None,
    rag_file: Optional[str] = None,
    feedback_file: Optional[str] = None,
    interactions_file: Optional[str] = None,
    learning_history_file: Optional[str] = None,
    backup_dir: str = "data/legacy_backups",
) -> Dict[str, int]:
    """
    Idempotently migrate legacy JSON files into SQLite without deleting source files.
    Creates backups of existing JSON files prior to import.
    """
    manager = db or db_manager
    manager.ensure_initialized()

    mem_path = memory_file or os.getenv("MEMORY_FILE", "data/memory.json")
    rag_path = rag_file or os.getenv("RAG_STORAGE_FILE", "data/rag_store.json")
    fb_path = feedback_file or os.getenv("FEEDBACK_STORAGE_FILE", "data/feedback_store.json")
    int_path = interactions_file or os.getenv("INTERACTIONS_STORAGE_FILE", "data/interactions_store.json")
    lh_path = learning_history_file or os.getenv("LEARNING_HISTORY_FILE", "data/learning_history.json")

    counts = {
        "memories": 0,
        "chunks": 0,
        "interactions": 0,
        "feedback": 0,
        "proposals": 0,
        "guidance": 0,
    }

    now = utc_now()
    legacy_scope_owner = LEGACY_QUARANTINE_USER_ID if is_production_environment() else "demo_user"

    with manager.transaction() as conn:
        # Check if migration v2 already recorded for this DB
        cur = conn.execute("SELECT COUNT(*) FROM schema_migrations WHERE version = 2")
        already_ran = cur.fetchone()[0] > 0

        # 1. Memories JSON
        mem_data = _safe_load_json(mem_path)
        if isinstance(mem_data, dict):
            _backup_legacy_file(mem_path, backup_dir)
            for user_id, mem_list in mem_data.items():
                if not isinstance(mem_list, list) or not user_id:
                    continue
                manager.ensure_user_and_session(conn, user_id)
                for m in mem_list:
                    if not isinstance(m, dict):
                        continue
                    content = str(m.get("content", "")).strip()
                    if not content:
                        continue
                    conn.execute(
                        """
                        INSERT INTO memories (
                            user_id, content, content_lower, type, scope,
                            importance, confidence, created_at, updated_at, last_used_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(user_id, content_lower) DO NOTHING
                        """,
                        (
                            user_id,
                            content,
                            content.lower(),
                            str(m.get("type", "preference")).strip() or "preference",
                            str(m.get("scope", "general")).strip() or "general",
                            float(m.get("importance", 0.5)),
                            float(m.get("confidence", m.get("importance", 0.5))),
                            m.get("created_at", now),
                            m.get("updated_at", now),
                            m.get("last_used_at"),
                        ),
                    )
                    counts["memories"] += 1

        # 2. Interactions JSON
        int_data = _safe_load_json(int_path)
        if isinstance(int_data, dict):
            _backup_legacy_file(int_path, backup_dir)
            for iid, entry in int_data.items():
                if not isinstance(entry, dict) or not iid:
                    continue
                uid = str(entry.get("user_id", "demo_user")).strip() or "demo_user"
                sid = str(entry.get("session_id", "default")).strip() or "default"
                manager.ensure_user_and_session(conn, uid, sid)
                conn.execute(
                    """
                    INSERT INTO interactions (
                        interaction_id, user_id, session_id, query, response,
                        memories_used_json, rag_chunks_used_json, applied_guidance_json,
                        latency_ms, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(interaction_id) DO NOTHING
                    """,
                    (
                        iid,
                        uid,
                        sid,
                        str(entry.get("query", "")),
                        str(entry.get("response", "")),
                        json.dumps(entry.get("memories_used", [])),
                        json.dumps(entry.get("rag_chunks_used", [])),
                        json.dumps(entry.get("applied_guidance", [])),
                        entry.get("latency_ms"),
                        entry.get("timestamp", now),
                    ),
                )
                counts["interactions"] += 1

        # 3. Feedback JSON
        fb_data = _safe_load_json(fb_path)
        if isinstance(fb_data, list):
            _backup_legacy_file(fb_path, backup_dir)
            for entry in fb_data:
                if not isinstance(entry, dict):
                    continue
                fid = entry.get("feedback_id")
                if not fid:
                    continue
                uid = str(entry.get("user_id", "demo_user")).strip() or "demo_user"
                sid = str(entry.get("session_id", "default")).strip() or "default"
                iid = entry.get("interaction_id")
                manager.ensure_user_and_session(conn, uid, sid)
                # Only bind FK if interaction exists; otherwise store NULL to preserve feedback
                fk_iid = None
                if iid:
                    exists = conn.execute(
                        "SELECT 1 FROM interactions WHERE interaction_id = ?", (iid,)
                    ).fetchone()
                    if exists:
                        fk_iid = iid
                rating = str(entry.get("rating", "neutral")).lower()
                if rating not in ("positive", "negative", "neutral"):
                    rating = "neutral"
                conn.execute(
                    """
                    INSERT INTO feedback (
                        feedback_id, interaction_id, user_id, session_id, query, response,
                        rating, failure_category, comment, memories_used_json,
                        rag_chunks_used_json, applied_guidance_json, metadata_json, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(feedback_id) DO NOTHING
                    """,
                    (
                        fid,
                        fk_iid,
                        uid,
                        sid,
                        str(entry.get("query", "")),
                        str(entry.get("response", "")),
                        rating,
                        entry.get("failure_category"),
                        str(entry.get("comment", "")),
                        json.dumps(entry.get("memories_used", [])),
                        json.dumps(entry.get("rag_chunks_used", [])),
                        json.dumps(entry.get("applied_guidance", [])),
                        json.dumps(entry.get("metadata", {})),
                        entry.get("timestamp", now),
                    ),
                )
                counts["feedback"] += 1

        # 4. Learning History JSON
        lh_data = _safe_load_json(lh_path)
        if isinstance(lh_data, dict):
            _backup_legacy_file(lh_path, backup_dir)
            for p in lh_data.get("proposals", []):
                if not isinstance(p, dict) or not p.get("proposal_id"):
                    continue
                status_val = str(p.get("status", "rejected")).lower()
                if status_val not in ("accepted", "rejected", "inconclusive"):
                    status_val = "rejected"
                conn.execute(
                    """
                    INSERT INTO learning_proposals (
                        proposal_id, user_id, target_weakness, failure_category, proposed_rule,
                        rationale, status, rejection_reason, feedback_ids_json,
                        validation_results_json, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(proposal_id) DO NOTHING
                    """,
                    (
                        p["proposal_id"],
                        legacy_scope_owner,
                        str(p.get("target_weakness", "")),
                        str(p.get("failure_category", "general_quality")),
                        str(p.get("proposed_rule", "")),
                        str(p.get("rationale", "")),
                        status_val,
                        p.get("rejection_reason"),
                        json.dumps(p.get("feedback_ids", [])),
                        json.dumps(p.get("validation_results", {})),
                        p.get("timestamp", now),
                    ),
                )
                counts["proposals"] += 1

            for rule in lh_data.get("active_guidance", []):
                if not isinstance(rule, str) or not rule.strip():
                    continue
                conn.execute(
                    """
                    INSERT INTO active_guidance (user_id, rule_text, created_at, is_active)
                    VALUES (?, ?, ?, 1)
                    ON CONFLICT(user_id, rule_text) DO NOTHING
                    """,
                    (legacy_scope_owner, rule.strip(), now),
                )
                counts["guidance"] += 1

        # 5. RAG Store JSON
        rag_data = _safe_load_json(rag_path)
        if isinstance(rag_data, list):
            _backup_legacy_file(rag_path, backup_dir)
            docs_seen: Dict[str, str] = {}
            for chunk in rag_data:
                if not isinstance(chunk, dict) or not chunk.get("text"):
                    continue
                source = str(chunk.get("source", "unknown"))
                doc_id = str(chunk.get("document_id") or hashlib.sha256(source.encode()).hexdigest()[:16])
                if source not in docs_seen:
                    ext = os.path.splitext(source)[1].lower() or ".txt"
                    conn.execute(
                        """
                        INSERT INTO documents (
                            document_id, user_id, filename, source_path, doc_type, content_hash, chunk_count, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, 0, ?)
                        ON CONFLICT(user_id, filename) DO NOTHING
                        """,
                        (doc_id, legacy_scope_owner, source, source, ext, hashlib.sha256(source.encode()).hexdigest(), now),
                    )
                    row = conn.execute(
                        "SELECT document_id FROM documents WHERE user_id = ? AND filename = ?",
                        (legacy_scope_owner, source),
                    ).fetchone()
                    if row:
                        doc_id = row["document_id"]
                    docs_seen[source] = doc_id
                else:
                    doc_id = docs_seen[source]

                conn.execute(
                    """
                    INSERT INTO document_chunks (document_id, user_id, chunk_id, source, text, embedding_json, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(document_id, chunk_id) DO NOTHING
                    """,
                    (
                        doc_id,
                        legacy_scope_owner,
                        int(chunk.get("chunk_id", 0)),
                        source,
                        str(chunk["text"]),
                        json.dumps(chunk.get("embedding", [])),
                        now,
                    ),
                )
                counts["chunks"] += 1

            for doc_id in set(docs_seen.values()):
                conn.execute(
                    """
                    UPDATE documents
                    SET chunk_count = (SELECT COUNT(*) FROM document_chunks WHERE document_id = ?)
                    WHERE document_id = ?
                    """,
                    (doc_id, doc_id),
                )

        if not already_ran:
            conn.execute(
                "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
                (2, "legacy_json_import", now),
            )

    return counts
