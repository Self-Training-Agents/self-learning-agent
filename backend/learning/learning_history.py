import json
import logging
import uuid
from typing import Dict, Any, List, Optional

from backend.db.database import LEGACY_QUARANTINE_USER_ID, db_manager, utc_now

logger = logging.getLogger("self_learning_agent.learning_history")


class LearningHistoryStore:
    """
    SQLite-backed persistent store for improvement proposals, candidate validation
    and before-vs-after evaluation records, rejected/inconclusive rules, and active guidelines.
    """

    def __init__(self, file_path: Optional[str] = None):
        self._legacy_file_path = file_path

    def _user_scope_clause(self, user_id: Optional[str], alias: str = "") -> tuple[str, tuple]:
        prefix = f"{alias}." if alias else ""
        if user_id is not None:
            return f"{prefix}user_id = ?", (user_id.strip(),)
        return f"{prefix}user_id != ?", (LEGACY_QUARANTINE_USER_ID,)

    def get_active_guidance(self, user_id: Optional[str] = "demo_user") -> List[str]:
        """Returns ONLY validated, accepted behavioral rules for prompt injection."""
        clause, params = self._user_scope_clause(user_id)
        with db_manager.read_connection() as conn:
            rows = conn.execute(
                f"SELECT rule_text FROM active_guidance WHERE {clause} AND is_active = 1 ORDER BY rule_id ASC",
                params,
            ).fetchall()
            return [r["rule_text"] for r in rows if r["rule_text"]]

    def _guidance_row_to_dict(self, row) -> Dict[str, Any]:
        return {
            "rule_id": int(row["rule_id"]),
            "proposal_id": row["proposal_id"],
            "rule_text": row["rule_text"],
            "failure_category": row["failure_category"],
            "is_active": bool(row["is_active"]),
            "created_at": row["created_at"],
        }

    def get_guidance_records(
        self,
        include_inactive: bool = True,
        user_id: Optional[str] = "demo_user",
    ) -> List[Dict[str, Any]]:
        """List behavioral guidance records stored in active_guidance."""
        clause, params = self._user_scope_clause(user_id)
        query = (
            "SELECT rule_id, proposal_id, rule_text, failure_category, is_active, created_at "
            f"FROM active_guidance WHERE {clause}"
        )
        if not include_inactive:
            query += " AND is_active = 1"
        query += " ORDER BY rule_id ASC"

        with db_manager.read_connection() as conn:
            rows = conn.execute(query, params).fetchall()
            return [self._guidance_row_to_dict(r) for r in rows]

    def list_guidance(
        self,
        active_only: bool = False,
        user_id: Optional[str] = "demo_user",
    ) -> List[Dict[str, Any]]:
        """Compatible alias returning structured validated behavioral guidelines with activation status."""
        return self.get_guidance_records(include_inactive=not active_only, user_id=user_id)

    def set_guidance_active(
        self,
        rule_id: int,
        is_active: bool,
        user_id: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        """Activate or deactivate an existing guidance rule by rule_id (scoped by user_id when supplied). Returns None if not found."""
        if not isinstance(rule_id, int) or isinstance(rule_id, bool) or rule_id <= 0:
            raise ValueError("rule_id must be a positive integer.")

        clause, scope_params = self._user_scope_clause(user_id)
        next_flag = 1 if is_active else 0
        with db_manager.transaction() as conn:
            existing = conn.execute(
                f"SELECT rule_id FROM active_guidance WHERE rule_id = ? AND {clause}",
                (rule_id, *scope_params),
            ).fetchone()
            if not existing:
                return None

            conn.execute(
                f"UPDATE active_guidance SET is_active = ? WHERE rule_id = ? AND {clause}",
                (next_flag, rule_id, *scope_params),
            )
            updated = conn.execute(
                "SELECT rule_id, proposal_id, rule_text, failure_category, is_active, created_at "
                f"FROM active_guidance WHERE rule_id = ? AND {clause}",
                (rule_id, *scope_params),
            ).fetchone()
            return self._guidance_row_to_dict(updated) if updated else None

    def get_rejected_rules(self, user_id: Optional[str] = "demo_user") -> List[str]:
        """Returns proposed rules that were rejected or inconclusive (never injected)."""
        clause, params = self._user_scope_clause(user_id)
        with db_manager.read_connection() as conn:
            rows = conn.execute(
                f"SELECT proposed_rule FROM learning_proposals WHERE {clause} AND status IN ('rejected', 'inconclusive') ORDER BY created_at ASC",
                params,
            ).fetchall()
            return [r["proposed_rule"] for r in rows if r["proposed_rule"]]

    def has_proposal_for_rule(
        self,
        proposed_rule: str,
        user_id: Optional[str] = "demo_user",
    ) -> Optional[str]:
        """Check if an identical rule was already accepted or rejected previously for this user."""
        if not proposed_rule or not proposed_rule.strip():
            return None
        target = " ".join(proposed_rule.strip().lower().split())
        clause, params = self._user_scope_clause(user_id)
        with db_manager.read_connection() as conn:
            row = conn.execute(
                f"SELECT status FROM learning_proposals WHERE {clause} AND LOWER(TRIM(proposed_rule)) = ? ORDER BY created_at DESC LIMIT 1",
                (*params, target),
            ).fetchone()
            return row["status"] if row else None

    def get_proposals(
        self,
        limit: Optional[int] = None,
        offset: int = 0,
        user_id: Optional[str] = "demo_user",
    ) -> List[Dict[str, Any]]:
        clause, params = self._user_scope_clause(user_id)
        with db_manager.read_connection() as conn:
            if limit is not None:
                rows = conn.execute(
                    f"SELECT * FROM learning_proposals WHERE {clause} ORDER BY created_at ASC LIMIT ? OFFSET ?",
                    (*params, int(limit), int(offset)),
                ).fetchall()
            else:
                rows = conn.execute(
                    f"SELECT * FROM learning_proposals WHERE {clause} ORDER BY created_at ASC",
                    params,
                ).fetchall()

            return [
                {
                    "proposal_id": r["proposal_id"],
                    "timestamp": r["created_at"],
                    "target_weakness": r["target_weakness"],
                    "failure_category": r["failure_category"],
                    "proposed_rule": r["proposed_rule"],
                    "rationale": r["rationale"],
                    "status": r["status"],
                    "rejection_reason": r["rejection_reason"],
                    "feedback_ids": json.loads(r["feedback_ids_json"]),
                    "validation_results": json.loads(r["validation_results_json"]),
                }
                for r in rows
            ]

    def record_evaluation_result(
        self,
        proposal_id: Optional[str],
        eval_type: str,
        evaluator_model: str,
        baseline_score: float,
        candidate_score: float,
        improvement_delta: float,
        total_cases: int,
        passed_cases: int,
        failed_cases: int,
        inconclusive: bool = False,
        details: Optional[Dict[str, Any]] = None,
        user_id: str = "demo_user",
    ) -> str:
        eval_id = str(uuid.uuid4())
        now = utc_now()
        owner_uid = (user_id or "demo_user").strip()
        with db_manager.transaction() as conn:
            conn.execute(
                """
                INSERT INTO evaluation_results (
                    eval_id, user_id, proposal_id, eval_type, evaluator_model,
                    baseline_score, candidate_score, improvement_delta,
                    total_cases, passed_cases, failed_cases, inconclusive,
                    details_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    eval_id,
                    owner_uid,
                    proposal_id,
                    eval_type,
                    evaluator_model,
                    float(baseline_score),
                    float(candidate_score),
                    float(improvement_delta),
                    int(total_cases),
                    int(passed_cases),
                    int(failed_cases),
                    1 if inconclusive else 0,
                    json.dumps(details or {}, ensure_ascii=False),
                    now,
                ),
            )
        return eval_id

    def record_proposal(
        self,
        target_weakness: str,
        proposed_rule: str,
        rationale: str,
        validation_results: Dict[str, Any],
        status: str,
        feedback_ids: Optional[List[str]] = None,
        rejection_reason: Optional[str] = None,
        failure_category: str = "general_quality",
        user_id: str = "demo_user",
    ) -> Dict[str, Any]:
        """
        Atomically record a proposal, its validation metrics, and store accepted rules
        in active_guidance while keeping rejected/inconclusive rules isolated.
        """
        norm_status = status.strip().lower()
        if norm_status not in ("accepted", "rejected", "inconclusive"):
            raise ValueError("Proposal status must be 'accepted', 'rejected', or 'inconclusive'")

        proposal_id = str(uuid.uuid4())
        clean_rule = proposed_rule.strip()
        owner_uid = (user_id or "demo_user").strip()
        now = utc_now()

        with db_manager.transaction() as conn:
            conn.execute(
                """
                INSERT INTO learning_proposals (
                    proposal_id, user_id, target_weakness, failure_category, proposed_rule,
                    rationale, status, rejection_reason, feedback_ids_json,
                    validation_results_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    proposal_id,
                    owner_uid,
                    target_weakness.strip(),
                    failure_category.strip() or "general_quality",
                    clean_rule,
                    rationale.strip(),
                    norm_status,
                    rejection_reason.strip() if rejection_reason else None,
                    json.dumps(feedback_ids or [], ensure_ascii=False),
                    json.dumps(validation_results or {}, ensure_ascii=False),
                    now,
                ),
            )

            if norm_status == "accepted" and clean_rule:
                conn.execute(
                    """
                    INSERT INTO active_guidance (user_id, proposal_id, rule_text, failure_category, is_active, created_at)
                    VALUES (?, ?, ?, ?, 1, ?)
                    ON CONFLICT(user_id, rule_text) DO NOTHING
                    """,
                    (owner_uid, proposal_id, clean_rule, failure_category, now),
                )

            if validation_results:
                conn.execute(
                    """
                    INSERT INTO evaluation_results (
                        eval_id, user_id, proposal_id, eval_type, evaluator_model,
                        baseline_score, candidate_score, improvement_delta,
                        total_cases, passed_cases, failed_cases, inconclusive,
                        details_json, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        str(uuid.uuid4()),
                        owner_uid,
                        proposal_id,
                        validation_results.get("eval_type", "before_vs_after_response"),
                        validation_results.get("evaluator_model", "deterministic_rubric"),
                        float(validation_results.get("baseline_score", 0.0)),
                        float(validation_results.get("candidate_score", 0.0)),
                        float(validation_results.get("improvement", 0.0)),
                        int(validation_results.get("total_cases", 0)),
                        int(validation_results.get("passed_cases", 0)),
                        int(validation_results.get("failed_cases", 0)),
                        1 if norm_status == "inconclusive" else 0,
                        json.dumps(validation_results, ensure_ascii=False),
                        now,
                    ),
                )

        logger.info(f"Recorded proposal {proposal_id} with status: {norm_status}")
        return {
            "proposal_id": proposal_id,
            "timestamp": now,
            "target_weakness": target_weakness.strip(),
            "failure_category": failure_category,
            "proposed_rule": clean_rule,
            "rationale": rationale.strip(),
            "status": norm_status,
            "rejection_reason": rejection_reason.strip() if rejection_reason else None,
            "feedback_ids": feedback_ids or [],
            "validation_results": validation_results,
        }

    def get_statistics(
        self,
        feedback_stats: Optional[Dict[str, Any]] = None,
        total_interactions: Optional[int] = None,
        user_id: Optional[str] = "demo_user",
    ) -> Dict[str, Any]:
        """Compute genuine learning effectiveness metrics dynamically from SQLite."""
        proposals = self.get_proposals(user_id=user_id)
        accepted = [p for p in proposals if p.get("status") == "accepted"]
        rejected = [p for p in proposals if p.get("status") == "rejected"]
        inconclusive = [p for p in proposals if p.get("status") == "inconclusive"]
        active_rules = self.get_active_guidance(user_id=user_id)

        fb = feedback_stats or {
            "total_feedback": 0,
            "positive_feedback": 0,
            "negative_feedback": 0,
            "neutral_feedback": 0,
            "positive_feedback_pct": 0.0,
            "negative_feedback_pct": 0.0,
            "repeated_mistake_frequency": {},
        }

        clause, params = self._user_scope_clause(user_id, alias="e")
        with db_manager.read_connection() as conn:
            eval_rows = conn.execute(
                f"""
                SELECT e.proposal_id, e.baseline_score, e.candidate_score, e.improvement_delta,
                       e.evaluator_model, e.details_json, e.created_at, p.status
                FROM evaluation_results e
                LEFT JOIN learning_proposals p ON e.proposal_id = p.proposal_id
                WHERE {clause}
                ORDER BY e.created_at ASC
                """,
                params,
            ).fetchall()

        baseline_scores = [float(r["baseline_score"]) for r in eval_rows if r["baseline_score"] is not None]
        accepted_after_scores = [
            float(r["candidate_score"]) for r in eval_rows if r["status"] == "accepted"
        ]

        consistency_scores = []
        historical_comparisons = []
        for r in eval_rows:
            try:
                details = json.loads(r["details_json"])
            except json.JSONDecodeError:
                details = {}
            cand_criteria = details.get("candidate_criteria", {})
            if isinstance(cand_criteria, dict) and "consistency" in cand_criteria:
                consistency_scores.append(float(cand_criteria["consistency"]))
            historical_comparisons.append({
                "proposal_id": r["proposal_id"],
                "timestamp": r["created_at"],
                "status": r["status"],
                "baseline_score": float(r["baseline_score"]),
                "candidate_score": float(r["candidate_score"]),
                "improvement_delta": float(r["improvement_delta"]),
                "evaluator_model": r["evaluator_model"],
            })

        total_props = len(proposals)
        acceptance_rate = round(len(accepted) / total_props * 100, 2) if total_props else 0.0
        before_avg = round(sum(baseline_scores) / len(baseline_scores), 2) if baseline_scores else 0.0
        after_avg = (
            round(sum(accepted_after_scores) / len(accepted_after_scores), 2)
            if accepted_after_scores
            else before_avg
        )
        consistency_avg = (
            round(sum(consistency_scores) / len(consistency_scores), 2)
            if consistency_scores
            else 0.0
        )

        # Retention rate: percentage of accepted proposals whose rules remain active without subsequent regression
        retained = sum(
            1 for p in accepted
            if p.get("proposed_rule") in active_rules
            and not (p.get("validation_results") or {}).get("regressions")
        )
        retention_rate = round(retained / len(accepted) * 100, 2) if accepted else 0.0

        return {
            "total_interactions": total_interactions if total_interactions is not None else 0,
            "total_feedback": fb.get("total_feedback", 0),
            "positive_feedback": fb.get("positive_feedback", 0),
            "negative_feedback": fb.get("negative_feedback", 0),
            "neutral_feedback": fb.get("neutral_feedback", 0),
            "positive_feedback_pct": fb.get("positive_feedback_pct", 0.0),
            "negative_feedback_pct": fb.get("negative_feedback_pct", 0.0),
            "repeated_mistake_frequency": fb.get("repeated_mistake_frequency", {}),
            "total_proposals": total_props,
            "accepted_proposals": len(accepted),
            "rejected_proposals": len(rejected),
            "inconclusive_proposals": len(inconclusive),
            "active_rules_count": len(active_rules),
            "acceptance_rate": acceptance_rate,
            "candidate_validation_success_rate": acceptance_rate,
            "before_learning_avg_score": before_avg,
            "after_learning_avg_score": after_avg,
            "behavioral_consistency": consistency_avg,
            "improvement_retention_rate": retention_rate,
            "historical_comparisons": historical_comparisons,
        }
