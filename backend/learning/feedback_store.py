import json
import logging
import uuid
from typing import Dict, Any, List, Optional

from backend.config import MAX_INPUT_CHARS
from backend.db.database import db_manager, utc_now

logger = logging.getLogger("self_learning_agent.feedback")


class DuplicateFeedbackError(ValueError):
    """Raised when feedback has already been submitted for a given interaction."""


def categorize_failure(query: str, comment: str = "", rating: str = "negative") -> Optional[str]:
    """Classify negative feedback into a structured failure category for clustering."""
    if rating != "negative":
        return None
    text = f"{query} {comment}".lower()

    if any(k in text for k in ("contest", "codeforces", "leetcode", "codechef", "competitive", "wrong language", "prefer java", "prefer python", "conflict")):
        return "preference_conflict"
    if any(k in text for k in ("hobby", "hobbies", "cricket", "unrelated", "irrelevant", "leaked", "personal")):
        return "irrelevant_memory_leakage"
    if any(k in text for k in ("wrong memory", "retrieval", "wrong context", "missed memory", "did not retrieve")):
        return "incorrect_contextual_retrieval"
    if any(k in text for k in ("too long", "unnecessarily long", "verbose", "wordy", "concise", "brief", "practical example", "examples")):
        return "verbosity_and_examples"
    if any(k in text for k in ("format", "bullet", "constraint", "c++", "strictly", "length", "short", "sql", "json", "rust")):
        return "constraint_violation"
    if any(k in text for k in ("document", "pdf", "rag", "source", "missing context")):
        return "rag_context_missed"
    if any(k in text for k in ("incomplete", "missing", "didn't answer", "did not answer", "partial")):
        return "incomplete_response"
    return "general_quality"


class InteractionStore:
    """
    Persistent SQLite store for chat interactions so feedback submitted against
    an interaction_id remains valid across backend restarts.
    """

    def __init__(self, file_path: Optional[str] = None):
        self._legacy_file_path = file_path

    def record_interaction(
        self,
        interaction_id: str,
        user_id: str,
        session_id: str,
        query: str,
        response: str,
        memories_used: Optional[List[str]] = None,
        rag_chunks_used: Optional[List[str]] = None,
        applied_guidance: Optional[List[str]] = None,
        latency_ms: Optional[int] = None,
    ) -> Dict[str, Any]:
        now = utc_now()
        clean_uid = (user_id or "demo_user").strip()
        clean_sid = (session_id or "default").strip()

        with db_manager.transaction() as conn:
            db_manager.ensure_user_and_session(conn, clean_uid, clean_sid)
            conn.execute(
                """
                INSERT INTO interactions (
                    interaction_id, user_id, session_id, query, response,
                    memories_used_json, rag_chunks_used_json, applied_guidance_json,
                    latency_ms, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(interaction_id) DO UPDATE SET
                    response = excluded.response,
                    latency_ms = excluded.latency_ms
                """,
                (
                    interaction_id,
                    clean_uid,
                    clean_sid,
                    query,
                    response,
                    json.dumps(memories_used or [], ensure_ascii=False),
                    json.dumps(rag_chunks_used or [], ensure_ascii=False),
                    json.dumps(applied_guidance or [], ensure_ascii=False),
                    latency_ms,
                    now,
                ),
            )

        return {
            "interaction_id": interaction_id,
            "timestamp": now,
            "user_id": clean_uid,
            "session_id": clean_sid,
            "query": query,
            "response": response,
            "memories_used": memories_used or [],
            "rag_chunks_used": rag_chunks_used or [],
            "applied_guidance": applied_guidance or [],
            "latency_ms": latency_ms,
        }

    def get_interaction(self, interaction_id: str) -> Optional[Dict[str, Any]]:
        if not interaction_id:
            return None
        with db_manager.read_connection() as conn:
            row = conn.execute(
                "SELECT * FROM interactions WHERE interaction_id = ?",
                (interaction_id.strip(),),
            ).fetchone()
            if not row:
                return None
            return {
                "interaction_id": row["interaction_id"],
                "timestamp": row["created_at"],
                "user_id": row["user_id"],
                "session_id": row["session_id"],
                "query": row["query"],
                "response": row["response"],
                "memories_used": json.loads(row["memories_used_json"]),
                "rag_chunks_used": json.loads(row["rag_chunks_used_json"]),
                "applied_guidance": json.loads(row["applied_guidance_json"]),
                "latency_ms": row["latency_ms"],
            }

    def count_interactions(self, user_id: Optional[str] = None) -> int:
        with db_manager.read_connection() as conn:
            if user_id is not None:
                row = conn.execute(
                    "SELECT COUNT(*) AS cnt FROM interactions WHERE user_id = ?",
                    (user_id.strip(),),
                ).fetchone()
            else:
                row = conn.execute("SELECT COUNT(*) AS cnt FROM interactions").fetchone()
            return int(row["cnt"]) if row else 0


class FeedbackStore:
    """
    SQLite-backed transactional storage for explicit user feedback.
    Supports positive/negative/neutral ratings, duplicate prevention per interaction,
    failure categorization, clustering, and concurrent access safety.
    """

    def __init__(self, file_path: Optional[str] = None):
        self._legacy_file_path = file_path

    def _row_to_dict(self, row) -> Dict[str, Any]:
        return {
            "feedback_id": row["feedback_id"],
            "interaction_id": row["interaction_ref"] or row["interaction_id"],
            "timestamp": row["created_at"],
            "user_id": row["user_id"],
            "session_id": row["session_id"],
            "query": row["query"],
            "response": row["response"],
            "rating": row["rating"],
            "failure_category": row["failure_category"],
            "comment": row["comment"],
            "memories_used": json.loads(row["memories_used_json"]),
            "rag_chunks_used": json.loads(row["rag_chunks_used_json"]),
            "applied_guidance": json.loads(row["applied_guidance_json"]),
            "metadata": json.loads(row["metadata_json"]),
        }

    def load_feedback(
        self,
        limit: Optional[int] = None,
        offset: int = 0,
        user_id: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        with db_manager.read_connection() as conn:
            where = "WHERE user_id = ? " if user_id is not None else ""
            params: List[Any] = [user_id.strip()] if user_id is not None else []
            if limit is not None:
                params.extend([int(limit), int(offset)])
                rows = conn.execute(
                    f"SELECT * FROM feedback {where}ORDER BY created_at ASC LIMIT ? OFFSET ?",
                    tuple(params),
                ).fetchall()
            else:
                rows = conn.execute(
                    f"SELECT * FROM feedback {where}ORDER BY created_at ASC",
                    tuple(params),
                ).fetchall()
            return [self._row_to_dict(r) for r in rows]

    def has_feedback_for_interaction(self, interaction_id: str) -> bool:
        if not interaction_id:
            return False
        clean = interaction_id.strip()
        with db_manager.read_connection() as conn:
            row = conn.execute(
                "SELECT 1 FROM feedback WHERE interaction_id = ? OR interaction_ref = ?",
                (clean, clean),
            ).fetchone()
            return row is not None

    def record_feedback(
        self,
        query: str,
        response: str,
        rating: str,
        user_id: str = "demo_user",
        session_id: str = "default",
        interaction_id: Optional[str] = None,
        memories_used: Optional[List[str]] = None,
        rag_chunks_used: Optional[List[str]] = None,
        applied_guidance: Optional[List[str]] = None,
        comment: Optional[str] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Record explicit user feedback inside an atomic SQLite transaction."""
        clean_query = str(query or "").replace("\x00", "").strip()
        clean_response = str(response or "").replace("\x00", "").strip()
        if not clean_query:
            raise ValueError("Query cannot be empty.")
        if not clean_response:
            raise ValueError("Response cannot be empty.")
        if len(clean_query) > MAX_INPUT_CHARS:
            raise ValueError(f"Query exceeds maximum length of {MAX_INPUT_CHARS} characters.")

        norm_rating = str(rating).strip().lower()
        if norm_rating not in ("positive", "negative", "neutral"):
            raise ValueError("Rating must be 'positive', 'negative', or 'neutral'")

        clean_uid = (user_id or "demo_user").strip()
        clean_sid = (session_id or "default").strip()
        clean_comment = str(comment or "").replace("\x00", "").strip()[:2000]
        clean_iid = str(interaction_id).strip() if interaction_id else str(uuid.uuid4())
        feedback_id = str(uuid.uuid4())
        failure_cat = categorize_failure(clean_query, clean_comment, norm_rating)
        now = utc_now()

        with db_manager.transaction() as conn:
            db_manager.ensure_user_and_session(conn, clean_uid, clean_sid)

            existing = conn.execute(
                "SELECT 1 FROM feedback WHERE interaction_id = ? OR interaction_ref = ?",
                (clean_iid, clean_iid),
            ).fetchone()
            if existing:
                raise DuplicateFeedbackError(
                    f"Feedback has already been submitted for interaction '{clean_iid}'."
                )

            # Bind FK if interaction row exists; otherwise NULL so direct feedback still persists
            fk_iid = None
            int_row = conn.execute(
                "SELECT 1 FROM interactions WHERE interaction_id = ?",
                (clean_iid,),
            ).fetchone()
            if int_row:
                fk_iid = clean_iid

            conn.execute(
                """
                INSERT INTO feedback (
                    feedback_id, interaction_id, interaction_ref, user_id, session_id, query, response,
                    rating, failure_category, comment, memories_used_json,
                    rag_chunks_used_json, applied_guidance_json, metadata_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    feedback_id,
                    fk_iid,
                    clean_iid,
                    clean_uid,
                    clean_sid,
                    clean_query,
                    clean_response,
                    norm_rating,
                    failure_cat,
                    clean_comment,
                    json.dumps(memories_used or [], ensure_ascii=False),
                    json.dumps(rag_chunks_used or [], ensure_ascii=False),
                    json.dumps(applied_guidance or [], ensure_ascii=False),
                    json.dumps(metadata or {}, ensure_ascii=False),
                    now,
                ),
            )

        logger.info(f"Recorded {norm_rating} feedback for user {clean_uid} (ID: {feedback_id})")
        return {
            "feedback_id": feedback_id,
            "interaction_id": clean_iid,
            "timestamp": now,
            "user_id": clean_uid,
            "session_id": clean_sid,
            "query": clean_query,
            "response": clean_response,
            "rating": norm_rating,
            "failure_category": failure_cat,
            "comment": clean_comment,
            "memories_used": memories_used or [],
            "rag_chunks_used": rag_chunks_used or [],
            "applied_guidance": applied_guidance or [],
            "metadata": metadata or {},
        }

    def get_negative_feedback(
        self,
        limit: int = 50,
        user_id: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        with db_manager.read_connection() as conn:
            if user_id is not None:
                rows = conn.execute(
                    "SELECT * FROM feedback WHERE rating = 'negative' AND user_id = ? ORDER BY created_at DESC LIMIT ?",
                    (user_id.strip(), int(limit)),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM feedback WHERE rating = 'negative' ORDER BY created_at DESC LIMIT ?",
                    (int(limit),),
                ).fetchall()
            return [self._row_to_dict(r) for r in reversed(rows)]

    def get_negative_feedback_clusters(
        self,
        limit: int = 50,
        user_id: Optional[str] = None,
    ) -> Dict[str, List[Dict[str, Any]]]:
        """Group negative feedback by diagnosed failure_category."""
        negatives = self.get_negative_feedback(limit=limit, user_id=user_id)
        clusters: Dict[str, List[Dict[str, Any]]] = {}
        for fb in negatives:
            cat = fb.get("failure_category") or categorize_failure(
                fb.get("query", ""), fb.get("comment", ""), "negative"
            ) or "general_quality"
            clusters.setdefault(cat, []).append(fb)
        return clusters

    def get_feedback_stats(self, user_id: Optional[str] = None) -> Dict[str, Any]:
        with db_manager.read_connection() as conn:
            if user_id is not None:
                rows = conn.execute(
                    "SELECT rating, failure_category, COUNT(*) AS cnt FROM feedback WHERE user_id = ? GROUP BY rating, failure_category",
                    (user_id.strip(),),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT rating, failure_category, COUNT(*) AS cnt FROM feedback GROUP BY rating, failure_category"
                ).fetchall()
            total = 0
            positive = 0
            negative = 0
            neutral = 0
            mistake_freq: Dict[str, int] = {}

            for r in rows:
                cnt = int(r["cnt"])
                total += cnt
                rating = r["rating"]
                if rating == "positive":
                    positive += cnt
                elif rating == "negative":
                    negative += cnt
                    cat = r["failure_category"] or "general_quality"
                    mistake_freq[cat] = mistake_freq.get(cat, 0) + cnt
                else:
                    neutral += cnt

            return {
                "total_feedback": total,
                "positive_feedback": positive,
                "negative_feedback": negative,
                "neutral_feedback": neutral,
                "positive_feedback_pct": round(positive / total * 100, 2) if total else 0.0,
                "negative_feedback_pct": round(negative / total * 100, 2) if total else 0.0,
                "repeated_mistake_frequency": mistake_freq,
            }
