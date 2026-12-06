import json
import logging
import os
import tempfile
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from backend.config import MAX_MEMORIES_PER_USER
from backend.db.database import db_manager, utc_now

logger = logging.getLogger("self_learning_agent.memory")

MEMORY_FILE = "data/memory.json"


def _safe_unit_float(value: Any, default: float = 0.5) -> float:
    """Safely parse and clamp float score to [0.0, 1.0]."""
    try:
        parsed = float(value)
    except (ValueError, TypeError):
        parsed = default
    return max(0.0, min(1.0, parsed))


def current_timestamp() -> str:
    """Return ISO 8601 UTC timestamp."""
    return datetime.now(timezone.utc).isoformat()


def _row_to_memory(row) -> Dict[str, Any]:
    return {
        "id": row["id"],
        "content": row["content"],
        "type": row["type"],
        "scope": row["scope"],
        "importance": float(row["importance"]),
        "confidence": float(row["confidence"]),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "last_used_at": row["last_used_at"],
    }


def load_memories(user_id: str, file_path: Optional[str] = None) -> List[Dict[str, Any]]:
    """
    Safely load all memories for a specific user from SQLite (or explicit JSON file_path).
    Enforces strict user-level isolation.
    """
    if not user_id or not user_id.strip():
        return []
    clean_uid = user_id.strip()

    if file_path:
        if not os.path.exists(file_path):
            return []
        try:
            with open(file_path, "r", encoding="utf-8") as f:
                data = json.load(f)
                return data.get(clean_uid, []) if isinstance(data, dict) else []
        except (json.JSONDecodeError, OSError):
            return []

    with db_manager.read_connection() as conn:
        rows = conn.execute(
            """
            SELECT id, content, type, scope, importance, confidence, created_at, updated_at, last_used_at
            FROM memories
            WHERE user_id = ?
            ORDER BY id ASC
            """,
            (clean_uid,),
        ).fetchall()
        return [_row_to_memory(r) for r in rows]


def detect_memory_conflict(user_id: str, memory: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """
    Detect if an incoming memory conflicts with an existing memory for the same user
    (same type & non-general scope, different content).
    """
    if not user_id or not memory:
        return None
    clean_uid = user_id.strip()
    mem_type = str(memory.get("type", "preference")).strip()
    scope = str(memory.get("scope", "general")).strip().lower()
    content_lower = str(memory.get("content", "")).strip().lower()

    if not scope or scope == "general":
        return None

    with db_manager.read_connection() as conn:
        row = conn.execute(
            """
            SELECT id, content, type, scope, importance, confidence, created_at, updated_at, last_used_at
            FROM memories
            WHERE user_id = ? AND type = ? AND LOWER(scope) = ? AND content_lower != ?
            LIMIT 1
            """,
            (clean_uid, mem_type, scope, content_lower),
        ).fetchone()
        return _row_to_memory(row) if row else None


def save_memory(user_id: str, memory: Dict[str, Any], file_path: Optional[str] = None) -> bool:
    """
    Save or update a memory item for a user atomically in SQLite (or explicit JSON file_path).
    - Prevents duplicates based on exact content match.
    - Updates existing memory when specific (non-general) type + scope match.
    """
    if not user_id or not user_id.strip() or not memory or not isinstance(memory, dict):
        return False

    clean_uid = user_id.strip()
    content = str(memory.get("content", "")).strip()
    if not content:
        return False

    now = utc_now()
    mem_type = str(memory.get("type", "preference")).strip() or "preference"
    mem_scope = str(memory.get("scope", "general")).strip() or "general"
    importance = _safe_unit_float(memory.get("importance", 0.5), 0.5)
    confidence = _safe_unit_float(memory.get("confidence", importance), importance)

    if file_path:
        return _save_memory_json(clean_uid, {
            "content": content,
            "type": mem_type,
            "scope": mem_scope,
            "importance": importance,
            "confidence": confidence,
            "created_at": memory.get("created_at", now),
            "updated_at": now,
        }, file_path)

    content_lower = content.lower()
    scope_lower = mem_scope.lower()

    with db_manager.transaction() as conn:
        db_manager.ensure_user_and_session(conn, clean_uid)

        # 1. Exact content match (deduplication)
        existing_exact = conn.execute(
            "SELECT id, importance, confidence FROM memories WHERE user_id = ? AND content_lower = ?",
            (clean_uid, content_lower),
        ).fetchone()

        if existing_exact:
            conn.execute(
                """
                UPDATE memories
                SET updated_at = ?, importance = ?, confidence = ?, type = ?, scope = ?
                WHERE id = ?
                """,
                (
                    now,
                    max(float(existing_exact["importance"]), importance),
                    max(float(existing_exact["confidence"]), confidence),
                    mem_type,
                    mem_scope,
                    existing_exact["id"],
                ),
            )
            return True

        # 2. Same specific (non-general) type & scope -> update outdated memory in place
        if scope_lower and scope_lower != "general":
            existing_scoped = conn.execute(
                """
                SELECT id FROM memories
                WHERE user_id = ? AND type = ? AND LOWER(scope) = ?
                LIMIT 1
                """,
                (clean_uid, mem_type, scope_lower),
            ).fetchone()
            if existing_scoped:
                conn.execute(
                    """
                    UPDATE memories
                    SET content = ?, content_lower = ?, importance = ?, confidence = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (content, content_lower, importance, confidence, now, existing_scoped["id"]),
                )
                return True

        # 3. Insert new memory (enforcing per-user cap to prevent unbounded memory growth)
        conn.execute(
            """
            INSERT INTO memories (
                user_id, content, content_lower, type, scope,
                importance, confidence, created_at, updated_at, last_used_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
            """,
            (
                clean_uid,
                content,
                content_lower,
                mem_type,
                mem_scope,
                importance,
                confidence,
                memory.get("created_at", now),
                now,
            ),
        )

        cap = int(os.getenv("MAX_MEMORIES_PER_USER", MAX_MEMORIES_PER_USER))
        if cap > 0:
            cnt_row = conn.execute(
                "SELECT COUNT(*) AS cnt FROM memories WHERE user_id = ?",
                (clean_uid,),
            ).fetchone()
            total = int(cnt_row["cnt"]) if cnt_row else 0
            if total > cap:
                excess = total - cap
                conn.execute(
                    """
                    DELETE FROM memories
                    WHERE id IN (
                        SELECT id FROM memories
                        WHERE user_id = ?
                        ORDER BY importance ASC, COALESCE(last_used_at, updated_at) ASC, id ASC
                        LIMIT ?
                    )
                    """,
                    (clean_uid, excess),
                )
        return True


def _save_memory_json(user_id: str, mem_copy: Dict[str, Any], file_path: str) -> bool:
    """Legacy JSON file save helper when an explicit file_path is provided."""
    dir_name = os.path.dirname(file_path) or "."
    os.makedirs(dir_name, exist_ok=True)
    data: Dict[str, Any] = {}
    if os.path.exists(file_path):
        try:
            with open(file_path, "r", encoding="utf-8") as f:
                loaded = json.load(f)
                if isinstance(loaded, dict):
                    data = loaded
        except (json.JSONDecodeError, OSError):
            data = {}
    existing_memories = data.setdefault(user_id, [])
    target_lower = mem_copy["content"].lower()
    for idx, ex in enumerate(existing_memories):
        if str(ex.get("content", "")).strip().lower() == target_lower:
            ex["updated_at"] = mem_copy["updated_at"]
            existing_memories[idx] = ex
            break
    else:
        mem_copy["last_used_at"] = None
        existing_memories.append(mem_copy)
    fd, tmp_path = tempfile.mkstemp(dir=dir_name, prefix="mem_", suffix=".tmp")
    with open(fd, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=4, ensure_ascii=False)
    os.replace(tmp_path, file_path)
    return True


def get_all_memories(user_id: str, file_path: Optional[str] = None) -> List[Dict[str, Any]]:
    """Return all stored memories for a user."""
    return load_memories(user_id, file_path=file_path)


def mark_memory_used(user_id: str, memory_content: str) -> None:
    """Record that a specific memory was retrieved and applied in conversation."""
    if not user_id or not memory_content:
        return
    clean_uid = user_id.strip()
    target = memory_content.strip().lower()
    now = utc_now()

    with db_manager.transaction() as conn:
        conn.execute(
            """
            UPDATE memories
            SET last_used_at = ?
            WHERE user_id = ? AND content_lower = ?
            """,
            (now, clean_uid, target),
        )


def delete_memory(
    user_id: str,
    memory_id: Optional[int] = None,
    content: Optional[str] = None,
) -> bool:
    """Delete a memory for a user by numeric ID or exact content."""
    if not user_id or not user_id.strip():
        return False
    clean_uid = user_id.strip()

    with db_manager.transaction() as conn:
        if memory_id is not None:
            cur = conn.execute(
                "DELETE FROM memories WHERE user_id = ? AND id = ?",
                (clean_uid, int(memory_id)),
            )
            return cur.rowcount > 0
        if content and content.strip():
            cur = conn.execute(
                "DELETE FROM memories WHERE user_id = ? AND content_lower = ?",
                (clean_uid, content.strip().lower()),
            )
            return cur.rowcount > 0
    return False


class SessionStore:
    """Persistent SQLite storage for multi-turn conversation sessions."""

    def get_messages(self, user_id: str, session_id: str) -> List[Dict[str, str]]:
        if not user_id or not session_id:
            return []
        with db_manager.read_connection() as conn:
            row = conn.execute(
                "SELECT messages_json FROM sessions WHERE session_id = ? AND user_id = ?",
                (session_id.strip(), user_id.strip()),
            ).fetchone()
            if not row:
                return []
            try:
                msgs = json.loads(row["messages_json"])
                return msgs if isinstance(msgs, list) else []
            except json.JSONDecodeError:
                return []

    def append_messages(
        self,
        user_id: str,
        session_id: str,
        new_messages: List[Dict[str, str]],
        max_history: int = 50,
    ) -> List[Dict[str, str]]:
        clean_uid = user_id.strip()
        clean_sid = session_id.strip()
        now = utc_now()

        with db_manager.transaction() as conn:
            db_manager.ensure_user_and_session(conn, clean_uid, clean_sid)
            row = conn.execute(
                "SELECT messages_json FROM sessions WHERE session_id = ? AND user_id = ?",
                (clean_sid, clean_uid),
            ).fetchone()
            history: List[Dict[str, str]] = []
            if row:
                try:
                    loaded = json.loads(row["messages_json"])
                    if isinstance(loaded, list):
                        history = loaded
                except json.JSONDecodeError:
                    history = []

            history.extend(new_messages)
            history = history[-max_history:]

            conn.execute(
                """
                UPDATE sessions
                SET messages_json = ?, updated_at = ?
                WHERE session_id = ? AND user_id = ?
                """,
                (json.dumps(history, ensure_ascii=False), now, clean_sid, clean_uid),
            )
            return history

    def list_sessions(self, user_id: str, limit: int = 20) -> List[Dict[str, Any]]:
        if not user_id or not user_id.strip():
            return []
        with db_manager.read_connection() as conn:
            rows = conn.execute(
                """
                SELECT session_id, user_id, messages_json, created_at, updated_at
                FROM sessions
                WHERE user_id = ?
                ORDER BY updated_at DESC
                LIMIT ?
                """,
                (user_id.strip(), int(limit)),
            ).fetchall()
            result = []
            for r in rows:
                try:
                    msgs = json.loads(r["messages_json"])
                except json.JSONDecodeError:
                    msgs = []
                result.append({
                    "session_id": r["session_id"],
                    "user_id": r["user_id"],
                    "message_count": len(msgs) if isinstance(msgs, list) else 0,
                    "created_at": r["created_at"],
                    "updated_at": r["updated_at"],
                })
            return result

    def delete_session(self, user_id: str, session_id: str) -> bool:
        if not user_id or not session_id:
            return False
        with db_manager.transaction() as conn:
            cur = conn.execute(
                "DELETE FROM sessions WHERE session_id = ? AND user_id = ?",
                (session_id.strip(), user_id.strip()),
            )
            return cur.rowcount > 0
