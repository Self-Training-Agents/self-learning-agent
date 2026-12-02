import os
import json
import logging
import tempfile
import uuid
from datetime import datetime, timezone
from typing import Dict, Any, List, Optional

logger = logging.getLogger("self_learning_agent.learning_history")

LEARNING_HISTORY_FILE = "data/learning_history.json"


def current_timestamp() -> str:
    return datetime.now(timezone.utc).isoformat()


def _atomic_write_json(file_path: str, data: Any) -> None:
    dir_name = os.path.dirname(file_path) or "."
    os.makedirs(dir_name, exist_ok=True)
    temp_fd, temp_path = tempfile.mkstemp(dir=dir_name, prefix="lh_", suffix=".tmp")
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


class LearningHistoryStore:
    """
    Persistent store for improvement proposals, validation records,
    rejected rules, and active accepted behavioral guidance rules.
    """

    def __init__(self, file_path: Optional[str] = None):
        self._file_path = file_path

    @property
    def file_path(self) -> str:
        return self._file_path or os.getenv("LEARNING_HISTORY_FILE", LEARNING_HISTORY_FILE)

    def _empty_state(self) -> Dict[str, Any]:
        return {
            "active_guidance": [],
            "rejected_rules": [],
            "proposals": [],
            "statistics": {
                "total_proposals": 0,
                "accepted_proposals": 0,
                "rejected_proposals": 0,
            }
        }

    def _load_data(self) -> Dict[str, Any]:
        path = self.file_path
        if not os.path.exists(path):
            return self._empty_state()
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
                if isinstance(data, dict):
                    data.setdefault("active_guidance", [])
                    data.setdefault("rejected_rules", [])
                    data.setdefault("proposals", [])
                    data.setdefault("statistics", {})
                    return data
        except (json.JSONDecodeError, OSError) as e:
            logger.warning(f"Error loading learning history from {path}: {e}")

        return self._empty_state()

    def _save_data(self, data: Dict[str, Any]) -> None:
        _atomic_write_json(self.file_path, data)

    def get_active_guidance(self) -> List[str]:
        """Returns ONLY validated, accepted behavioral rules for prompt injection."""
        data = self._load_data()
        return [
            rule for rule in data.get("active_guidance", [])
            if isinstance(rule, str) and rule.strip()
        ]

    def get_rejected_rules(self) -> List[str]:
        """Returns rules from rejected proposals (stored strictly separate from active guidance)."""
        data = self._load_data()
        return [
            rule for rule in data.get("rejected_rules", [])
            if isinstance(rule, str) and rule.strip()
        ]

    def get_proposals(self) -> List[Dict[str, Any]]:
        """Returns all generated improvement proposals with validation outcomes."""
        data = self._load_data()
        return data.get("proposals", [])

    def get_statistics(
        self,
        feedback_stats: Optional[Dict[str, int]] = None,
        total_interactions: Optional[int] = None,
    ) -> Dict[str, Any]:
        """Returns comprehensive summary statistics for dashboard and API display."""
        data = self._load_data()
        proposals = data.get("proposals", [])
        accepted = [p for p in proposals if p.get("status") == "accepted"]
        rejected = [p for p in proposals if p.get("status") == "rejected"]

        fb = feedback_stats or {
            "total_feedback": 0,
            "positive_feedback": 0,
            "negative_feedback": 0,
            "neutral_feedback": 0,
        }

        stats = {
            "total_interactions": total_interactions if total_interactions is not None else 0,
            "total_feedback": fb.get("total_feedback", 0),
            "positive_feedback": fb.get("positive_feedback", 0),
            "negative_feedback": fb.get("negative_feedback", 0),
            "neutral_feedback": fb.get("neutral_feedback", 0),
            "total_proposals": len(proposals),
            "accepted_proposals": len(accepted),
            "rejected_proposals": len(rejected),
            "active_rules_count": len(self.get_active_guidance()),
            "acceptance_rate": round(len(accepted) / len(proposals) * 100, 2) if proposals else 0.0,
        }
        return stats

    def record_proposal(
        self,
        target_weakness: str,
        proposed_rule: str,
        rationale: str,
        validation_results: Dict[str, Any],
        status: str,
        feedback_ids: Optional[List[str]] = None,
        rejection_reason: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Record a proposal, its validation metrics, and store accepted vs rejected rules separately.
        Rejected proposals NEVER enter active_guidance.
        """
        norm_status = status.strip().lower()
        if norm_status not in ("accepted", "rejected"):
            raise ValueError("Proposal status must be 'accepted' or 'rejected'")

        data = self._load_data()
        proposal_id = str(uuid.uuid4())
        clean_rule = proposed_rule.strip()

        entry = {
            "proposal_id": proposal_id,
            "timestamp": current_timestamp(),
            "target_weakness": target_weakness.strip(),
            "proposed_rule": clean_rule,
            "rationale": rationale.strip(),
            "status": norm_status,
            "rejection_reason": rejection_reason.strip() if rejection_reason else None,
            "feedback_ids": feedback_ids or [],
            "validation_results": validation_results,
        }

        data.setdefault("proposals", []).append(entry)

        if norm_status == "accepted":
            active = data.setdefault("active_guidance", [])
            if clean_rule and clean_rule not in active:
                active.append(clean_rule)
        else:
            rejected_list = data.setdefault("rejected_rules", [])
            if clean_rule and clean_rule not in rejected_list:
                rejected_list.append(clean_rule)

        stats = data.setdefault("statistics", {})
        stats["total_proposals"] = len(data["proposals"])
        stats["accepted_proposals"] = len([p for p in data["proposals"] if p.get("status") == "accepted"])
        stats["rejected_proposals"] = len([p for p in data["proposals"] if p.get("status") == "rejected"])

        self._save_data(data)
        logger.info(f"Recorded proposal {proposal_id} with status: {norm_status}")
        return entry
