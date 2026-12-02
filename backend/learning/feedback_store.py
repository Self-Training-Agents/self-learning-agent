import os
import json
import logging
import tempfile
import uuid
from datetime import datetime, timezone
from typing import Dict, Any, List, Optional

logger = logging.getLogger("self_learning_agent.feedback")

FEEDBACK_STORAGE_FILE = "data/feedback_store.json"
INTERACTIONS_STORAGE_FILE = "data/interactions_store.json"


class DuplicateFeedbackError(ValueError):
    """Raised when feedback has already been submitted for a given interaction."""


def current_timestamp() -> str:
    return datetime.now(timezone.utc).isoformat()


def _atomic_write_json(file_path: str, data: Any) -> None:
    dir_name = os.path.dirname(file_path) or "."
    os.makedirs(dir_name, exist_ok=True)
    temp_fd, temp_path = tempfile.mkstemp(dir=dir_name, prefix="fb_", suffix=".tmp")
    try:
        with open(temp_fd, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=4, ensure_ascii=False)
        os.replace(temp_path, file_path)
    except Exception as e:
        if os.path.exists(temp_path):
            try:
                os.remove(temp_path)
            except OSError:
                pass
        raise e


class InteractionStore:
    """
    Persistent store for chat interactions so feedback submitted against
    an interaction_id remains valid even after backend restarts.
    """

    def __init__(self, file_path: Optional[str] = None):
        self._file_path = file_path

    @property
    def file_path(self) -> str:
        return self._file_path or os.getenv("INTERACTIONS_STORAGE_FILE", INTERACTIONS_STORAGE_FILE)

    def _load_all(self) -> Dict[str, Dict[str, Any]]:
        path = self.file_path
        if not os.path.exists(path):
            return {}
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
                return data if isinstance(data, dict) else {}
        except (json.JSONDecodeError, OSError) as e:
            logger.warning(f"Error reading interactions store {path}: {e}")
            return {}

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
        data = self._load_all()
        entry = {
            "interaction_id": interaction_id,
            "timestamp": current_timestamp(),
            "user_id": user_id,
            "session_id": session_id,
            "query": query,
            "response": response,
            "memories_used": memories_used or [],
            "rag_chunks_used": rag_chunks_used or [],
            "applied_guidance": applied_guidance or [],
            "latency_ms": latency_ms,
        }
        data[interaction_id] = entry
        _atomic_write_json(self.file_path, data)
        return entry

    def get_interaction(self, interaction_id: str) -> Optional[Dict[str, Any]]:
        if not interaction_id:
            return None
        return self._load_all().get(interaction_id)

    def count_interactions(self) -> int:
        return len(self._load_all())


class FeedbackStore:
    """
    Crash-safe persistent storage for user feedback on interactions.
    Records positive, negative, or neutral ratings alongside query, response,
    memories used, RAG chunks used, optional user comments, and interaction ID.
    """

    def __init__(self, file_path: Optional[str] = None):
        self._file_path = file_path

    @property
    def file_path(self) -> str:
        return self._file_path or os.getenv("FEEDBACK_STORAGE_FILE", FEEDBACK_STORAGE_FILE)

    def load_feedback(self) -> List[Dict[str, Any]]:
        path = self.file_path
        if not os.path.exists(path):
            return []
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
                return data if isinstance(data, list) else []
        except (json.JSONDecodeError, OSError) as e:
            logger.warning(f"Error reading feedback store {path}: {e}")
            return []

    def has_feedback_for_interaction(self, interaction_id: str) -> bool:
        if not interaction_id:
            return False
        return any(fb.get("interaction_id") == interaction_id for fb in self.load_feedback())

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
        """Record explicit user feedback on a conversation interaction."""
        if not query or not str(query).strip():
            raise ValueError("Query cannot be empty.")
        if not response or not str(response).strip():
            raise ValueError("Response cannot be empty.")

        norm_rating = str(rating).strip().lower()
        if norm_rating not in ("positive", "negative", "neutral"):
            raise ValueError("Rating must be 'positive', 'negative', or 'neutral'")

        feedbacks = self.load_feedback()

        if interaction_id:
            clean_iid = str(interaction_id).strip()
            if any(fb.get("interaction_id") == clean_iid for fb in feedbacks):
                raise DuplicateFeedbackError(
                    f"Feedback has already been submitted for interaction '{clean_iid}'."
                )
        else:
            clean_iid = str(uuid.uuid4())

        entry = {
            "feedback_id": str(uuid.uuid4()),
            "interaction_id": clean_iid,
            "timestamp": current_timestamp(),
            "user_id": (user_id or "demo_user").strip(),
            "session_id": (session_id or "default").strip(),
            "query": str(query).strip(),
            "response": str(response).strip(),
            "rating": norm_rating,
            "comment": str(comment).strip() if comment else "",
            "memories_used": memories_used or [],
            "rag_chunks_used": rag_chunks_used or [],
            "applied_guidance": applied_guidance or [],
            "metadata": metadata or {},
        }

        feedbacks.append(entry)
        _atomic_write_json(self.file_path, feedbacks)
        logger.info(f"Recorded {norm_rating} feedback for user {entry['user_id']} (ID: {entry['feedback_id']})")
        return entry

    def get_negative_feedback(self, limit: int = 50) -> List[Dict[str, Any]]:
        """Retrieve recent negative feedback entries for failure pattern analysis."""
        all_fb = self.load_feedback()
        negative = [fb for fb in all_fb if fb.get("rating") == "negative"]
        return negative[-limit:]

    def get_feedback_stats(self) -> Dict[str, int]:
        """Compute aggregate counts across all recorded feedback."""
        all_fb = self.load_feedback()
        positive = sum(1 for fb in all_fb if fb.get("rating") == "positive")
        negative = sum(1 for fb in all_fb if fb.get("rating") == "negative")
        neutral = sum(1 for fb in all_fb if fb.get("rating") == "neutral")
        return {
            "total_feedback": len(all_fb),
            "positive_feedback": positive,
            "negative_feedback": negative,
            "neutral_feedback": neutral,
        }
