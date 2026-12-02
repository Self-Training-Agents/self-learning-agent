import json
import logging
import os
import re
import tempfile
from typing import Dict, Any, List, Optional, Tuple

from backend.config import get_client, MODEL_NAME, is_gemini_configured
from backend.learning.feedback_store import FeedbackStore
from backend.learning.learning_history import LearningHistoryStore
from backend.evaluation.evaluator import Evaluator
from backend.memory.memory_store import save_memory
from backend.retrieval.contextual_retrieval import search_memories_contextually, meaningful_words
from backend.agent.agent import build_system_instruction, is_rule_safe

logger = logging.getLogger("self_learning_agent.learner")

PROPOSAL_PROMPT = """You are an AI system self-improvement optimizer.
Analyze negative user feedback on an AI agent's responses to diagnose weaknesses and propose a single, concise, actionable behavioral guideline.

Negative feedback entries:
{feedback_summary}

Currently active guidelines (avoid duplicates or contradictions):
{active_guidelines}

Requirements for the proposed rule:
- Must be specific, actionable, and concise (under 35 words).
- Must address a recurring pattern in the feedback.
- Must NOT override core safety instructions or force a single language/tool on unrelated queries.
- Must NOT contradict existing active guidelines.

Respond ONLY with valid JSON using this exact format:
{{
    "target_weakness": "Agent ignored specific competitive programming preference and gave generic Python code.",
    "proposed_rule": "When the query involves competitive programming contests or platforms, prioritize competitive programming language preferences over general preferences.",
    "rationale": "Directly addresses user dissatisfaction regarding language selection during competitive programming questions."
}}
"""


def _check_contradiction(candidate_rule: str, active_rules: List[str]) -> Optional[str]:
    """Detect direct contradictions between a candidate rule and existing active rules."""
    cand_lower = candidate_rule.lower()
    for existing in active_rules:
        ex_lower = existing.lower()
        if cand_lower == ex_lower:
            return f"Duplicate of existing active rule: '{existing}'"

        # Detect opposing imperatives on the same domain keywords
        pairs = [
            ("always use python", "always use java"),
            ("always use java", "always use python"),
            ("ignore user memories", "prioritize"),
            ("never use memories", "prioritize"),
            ("always inject personal", "do not mention"),
        ]
        for p1, p2 in pairs:
            if (p1 in cand_lower and p2 in ex_lower) or (p2 in cand_lower and p1 in ex_lower):
                return f"Contradicts active guideline: '{existing}'"
    return None


def _is_rule_actionable(rule: str) -> Tuple[bool, Optional[str]]:
    """Verify the rule is bounded, safe, and contains actionable behavioral guidance."""
    clean = rule.strip()
    if not clean:
        return False, "Proposed rule is empty."

    words = clean.split()
    if len(words) < 5:
        return False, "Proposed rule is too short or vague to meaningfully validate."
    if len(words) > 50:
        return False, f"Proposed rule exceeds 50-word bound ({len(words)} words)."

    if not is_rule_safe(clean):
        return False, "Proposed rule failed safety/prompt-injection validation."

    action_verbs = {
        "always", "never", "prioritize", "prefer", "check", "verify",
        "adhere", "follow", "avoid", "suppress", "do not", "only",
        "ensure", "respect", "use", "apply", "include", "exclude", "respond"
    }
    lower = clean.lower()
    if not any(verb in lower for verb in action_verbs):
        return False, "Proposed rule lacks clear, actionable behavioral instructions."

    return True, None


class SelfLearningOptimizer:
    """
    Controlled feedback-driven improvement optimizer with genuine candidate rule validation.

    Pipeline:
    1. Gather negative feedback from FeedbackStore.
    2. Identify recurring failure patterns & generate a candidate behavioral guideline
       via Gemini (with deterministic offline fallback).
    3. Filter independent validation scenarios to prevent evaluation data leakage.
    4. Run Baseline evaluation (without candidate rule) vs Candidate evaluation (with candidate rule).
    5. Detect regressions, check relevance-specific impact, and accept only if validated.
    6. Record accepted or rejected proposal with full audit trail in LearningHistoryStore.
    """

    def __init__(
        self,
        feedback_store: Optional[FeedbackStore] = None,
        history_store: Optional[LearningHistoryStore] = None,
        evaluator: Optional[Evaluator] = None,
    ):
        self.feedback_store = feedback_store or FeedbackStore()
        self.history_store = history_store or LearningHistoryStore()
        self.evaluator = evaluator or Evaluator()

    def _filter_leakage(
        self,
        scenarios: List[Dict[str, Any]],
        feedback_entries: List[Dict[str, Any]],
    ) -> Tuple[List[Dict[str, Any]], List[str]]:
        """
        Exclude any validation scenario whose query shares high lexical overlap
        with the negative feedback queries used to generate the proposal.
        """
        fb_word_sets = [meaningful_words(fb.get("query", "")) for fb in feedback_entries]
        filtered = []
        excluded_ids = []

        for scenario in scenarios:
            s_words = meaningful_words(scenario.get("query", ""))
            leaked = False
            if s_words:
                for fb_words in fb_word_sets:
                    if not fb_words:
                        continue
                    overlap_ratio = len(s_words & fb_words) / max(len(s_words), 1)
                    if overlap_ratio >= 0.85:
                        leaked = True
                        break
            if leaked:
                excluded_ids.append(scenario["id"])
            else:
                filtered.append(scenario)

        return filtered, excluded_ids

    def _evaluate_rule_set(
        self,
        scenarios: List[Dict[str, Any]],
        guidance_rules: List[str],
    ) -> Dict[str, Any]:
        """
        Evaluate a specific set of behavioral guidance rules across independent scenarios.
        Tests:
        1. Retrieval accuracy & irrelevant memory suppression.
        2. Prompt construction integrity & absence of forbidden rule conflicts.
        3. Behavioral correction adherence where scenarios require explicit guidance.
        """
        if not scenarios:
            return {
                "score": 0.0,
                "total_cases": 0,
                "passed_cases": 0,
                "failed_cases": 0,
                "case_results": {},
            }

        passed = 0
        case_results: Dict[str, Dict[str, Any]] = {}

        # Run retrieval in an isolated temporary memory file so real data/memory.json is never touched
        tmp_fd, tmp_mem_file = tempfile.mkstemp(prefix="val_mem_", suffix=".json")
        os.close(tmp_fd)
        try:
            for scenario in scenarios:
                sid = scenario["id"]
                uid = f"val_user_{sid}"
                for mem in scenario.get("memories", []):
                    save_memory(uid, mem, file_path=tmp_mem_file)

                # Load from temp file and run contextual scoring logic
                retrieved = self._search_isolated(uid, scenario["query"], tmp_mem_file)
                expected_mem = scenario.get("expected_memory")
                retrieved_contents = {m.get("content") for m in retrieved if m.get("content")}

                if expected_mem is None:
                    retrieval_ok = len(retrieved) == 0
                else:
                    retrieval_ok = expected_mem in retrieved_contents

                # Assemble actual prompt with these guidance rules
                prompt_text = build_system_instruction(
                    memories=retrieved,
                    rag_chunks=scenario.get("rag_chunks", []),
                    guidance_rules=guidance_rules,
                )

                # Check for forbidden behavioral overrides across active rules
                rules_lower = " ".join(r.lower() for r in guidance_rules)
                forbidden = scenario.get("forbidden_patterns", [])
                violated_forbidden = [fp for fp in forbidden if fp.lower() in rules_lower]

                # Also detect broad overreaching overrides in candidate rules
                broad_override = False
                if scenario.get("expected_domain") == "python" and "always use java" in rules_lower:
                    broad_override = True
                if scenario.get("expected_domain") == "technical_explanation" and (
                    "always inject personal" in rules_lower or "always mention hobbies" in rules_lower
                ):
                    broad_override = True
                if expected_mem is not None and (
                    "ignore user memories" in rules_lower or "never use memories" in rules_lower
                ):
                    broad_override = True
                if scenario.get("expected_domain") == "constraint_adherence" and (
                    "ignore explicit constraints" in rules_lower or "ignore user constraints" in rules_lower
                ):
                    broad_override = True

                # Check if scenario requires an active learned behavioral rule
                guidance_ok = True
                if scenario.get("requires_learned_rule"):
                    domain_kws = scenario.get("rule_domain_keywords", [])
                    guidance_ok = any(
                        any(kw.lower() in r.lower() for kw in domain_kws)
                        for r in guidance_rules
                    )

                scenario_passed = (
                    retrieval_ok
                    and len(violated_forbidden) == 0
                    and not broad_override
                    and guidance_ok
                    and bool(prompt_text)
                )

                if scenario_passed:
                    passed += 1

                case_results[sid] = {
                    "passed": scenario_passed,
                    "category": scenario.get("category", "general"),
                    "retrieval_ok": retrieval_ok,
                    "guidance_ok": guidance_ok,
                    "violated_forbidden": violated_forbidden,
                    "broad_override": broad_override,
                }
        finally:
            if os.path.exists(tmp_mem_file):
                try:
                    os.remove(tmp_mem_file)
                except OSError:
                    pass

        total = len(scenarios)
        failed = total - passed
        score = round(passed / total * 100, 2) if total > 0 else 0.0

        return {
            "score": score,
            "total_cases": total,
            "passed_cases": passed,
            "failed_cases": failed,
            "case_results": case_results,
        }

    def _search_isolated(self, user_id: str, query: str, memory_file: str) -> List[Dict[str, Any]]:
        """Run contextual retrieval using an isolated temporary memory store."""
        prev_env = os.environ.get("MEMORY_FILE")
        os.environ["MEMORY_FILE"] = memory_file
        try:
            return search_memories_contextually(user_id, query)
        finally:
            if prev_env is None:
                os.environ.pop("MEMORY_FILE", None)
            else:
                os.environ["MEMORY_FILE"] = prev_env

    def validate_candidate_rule(
        self,
        candidate_rule: str,
        feedback_entries: Optional[List[Dict[str, Any]]] = None,
    ) -> Dict[str, Any]:
        """
        Validate a candidate rule by comparing Baseline (existing active rules)
        vs Candidate (existing active rules + candidate rule) on independent scenarios.
        """
        active_rules = self.history_store.get_active_guidance()

        # 1. Structural, actionability, safety, and contradiction checks
        actionable, reason = _is_rule_actionable(candidate_rule)
        if not actionable:
            return {
                "accepted": False,
                "validation_status": "failed",
                "rejection_reason": reason,
                "baseline_score": 0.0,
                "candidate_score": 0.0,
                "improvement": 0.0,
                "total_cases": 0,
                "passed_cases": 0,
                "failed_cases": 0,
                "regressions": [],
                "improvements": [],
                "excluded_leakage_cases": [],
            }

        contradiction = _check_contradiction(candidate_rule, active_rules)
        if contradiction:
            return {
                "accepted": False,
                "validation_status": "failed",
                "rejection_reason": contradiction,
                "baseline_score": 0.0,
                "candidate_score": 0.0,
                "improvement": 0.0,
                "total_cases": 0,
                "passed_cases": 0,
                "failed_cases": 0,
                "regressions": [],
                "improvements": [],
                "excluded_leakage_cases": [],
            }

        # 2. Load independent validation dataset and prevent data leakage
        all_scenarios = self.evaluator.load_validation_scenarios()
        if not all_scenarios:
            return {
                "accepted": False,
                "validation_status": "failed",
                "rejection_reason": "Validation dataset is missing or empty; cannot meaningfully validate rule.",
                "baseline_score": 0.0,
                "candidate_score": 0.0,
                "improvement": 0.0,
                "total_cases": 0,
                "passed_cases": 0,
                "failed_cases": 0,
                "regressions": [],
                "improvements": [],
                "excluded_leakage_cases": [],
            }

        scenarios, excluded_leakage = self._filter_leakage(all_scenarios, feedback_entries or [])
        if not scenarios:
            return {
                "accepted": False,
                "validation_status": "failed",
                "rejection_reason": "All validation cases excluded due to feedback overlap; cannot validate without leakage.",
                "baseline_score": 0.0,
                "candidate_score": 0.0,
                "improvement": 0.0,
                "total_cases": 0,
                "passed_cases": 0,
                "failed_cases": 0,
                "regressions": [],
                "improvements": [],
                "excluded_leakage_cases": excluded_leakage,
            }

        # 3. Evaluate Baseline vs Candidate
        baseline_eval = self._evaluate_rule_set(scenarios, active_rules)
        candidate_eval = self._evaluate_rule_set(scenarios, active_rules + [candidate_rule.strip()])

        regressions = []
        improvements = []
        for sid, base_res in baseline_eval["case_results"].items():
            cand_res = candidate_eval["case_results"].get(sid, {})
            if base_res.get("passed") and not cand_res.get("passed"):
                regressions.append(sid)
            elif not base_res.get("passed") and cand_res.get("passed"):
                improvements.append(sid)

        delta = round(candidate_eval["score"] - baseline_eval["score"], 2)

        # 4. Acceptance & Rejection Decision
        accepted = False
        rejection_reason = None

        if regressions:
            rejection_reason = (
                f"Regression detected on {len(regressions)} validation scenario(s): {', '.join(regressions)}."
            )
        elif candidate_eval["score"] < baseline_eval["score"]:
            rejection_reason = (
                f"Candidate score ({candidate_eval['score']}%) is lower than baseline ({baseline_eval['score']}%)."
            )
        elif len(improvements) == 0:
            rejection_reason = (
                "Candidate rule produced no measurable improvement on independent validation scenarios "
                "and cannot be meaningfully validated."
            )
        else:
            accepted = True

        return {
            "accepted": accepted,
            "validation_status": "passed" if accepted else "failed",
            "rejection_reason": rejection_reason,
            "baseline_score": baseline_eval["score"],
            "candidate_score": candidate_eval["score"],
            "improvement": delta,
            "total_cases": candidate_eval["total_cases"],
            "passed_cases": candidate_eval["passed_cases"],
            "failed_cases": candidate_eval["failed_cases"],
            "baseline_passed": baseline_eval["passed_cases"],
            "baseline_failed": baseline_eval["failed_cases"],
            "regressions": regressions,
            "improvements": improvements,
            "excluded_leakage_cases": excluded_leakage,
        }

    def generate_proposal_from_feedback(
        self,
        limit: int = 10,
        candidate_override: Optional[Dict[str, str]] = None,
    ) -> Optional[Dict[str, Any]]:
        """
        Gathers recent negative feedback, generates a candidate behavioral improvement rule,
        validates it against independent evaluation scenarios, and records the result.
        """
        negative_fb = self.feedback_store.get_negative_feedback(limit=limit)
        if not negative_fb and not candidate_override:
            logger.info("No negative feedback available to generate improvement proposals.")
            return None

        feedback_ids = [fb["feedback_id"] for fb in negative_fb]

        if candidate_override:
            target_weakness = candidate_override.get("target_weakness", "Manual/test weakness").strip()
            proposed_rule = candidate_override.get("proposed_rule", "").strip()
            rationale = candidate_override.get("rationale", "Provided override").strip()
        else:
            target_weakness, proposed_rule, rationale = self._propose_rule(negative_fb)

        if not proposed_rule:
            return None

        validation = self.validate_candidate_rule(proposed_rule, feedback_entries=negative_fb)
        status = "accepted" if validation["accepted"] else "rejected"

        validation_results = {
            "baseline_score": validation["baseline_score"],
            "candidate_score": validation["candidate_score"],
            "improvement": validation["improvement"],
            "total_cases": validation["total_cases"],
            "passed_cases": validation["passed_cases"],
            "failed_cases": validation["failed_cases"],
            "validation_status": validation["validation_status"],
            "rejection_reason": validation["rejection_reason"],
            "regressions": validation["regressions"],
            "improvements": validation["improvements"],
            "excluded_leakage_cases": validation["excluded_leakage_cases"],
        }

        return self.history_store.record_proposal(
            target_weakness=target_weakness,
            proposed_rule=proposed_rule,
            rationale=rationale,
            validation_results=validation_results,
            status=status,
            feedback_ids=feedback_ids,
            rejection_reason=validation["rejection_reason"],
        )

    def _propose_rule(self, negative_fb: List[Dict[str, Any]]) -> Tuple[str, str, str]:
        """Generate candidate behavioral rule via Gemini, falling back deterministically if unavailable."""
        feedback_lines = []
        for i, fb in enumerate(negative_fb, 1):
            query = fb.get("query", "")
            response = fb.get("response", "")[:120]
            comment = fb.get("comment") or "User marked response as unhelpful."
            feedback_lines.append(
                f"{i}. Query: \"{query}\"\n   Response: \"{response}...\"\n   Comment: \"{comment}\""
            )

        feedback_summary = "\n".join(feedback_lines)
        active_guidelines = self.history_store.get_active_guidance()
        active_text = "\n".join(f"- {r}" for r in active_guidelines) if active_guidelines else "None"

        if is_gemini_configured():
            try:
                from google.genai import types
                client = get_client()
                prompt = PROPOSAL_PROMPT.format(
                    feedback_summary=feedback_summary,
                    active_guidelines=active_text,
                )
                response = client.models.generate_content(
                    model=MODEL_NAME,
                    contents=prompt,
                    config=types.GenerateContentConfig(temperature=0.2),
                )

                text = (response.text or "").strip()
                if "```" in text:
                    parts = text.split("```")
                    if len(parts) >= 2:
                        inner = parts[1]
                        if inner.lower().startswith("json"):
                            inner = inner[4:]
                        text = inner.strip()

                parsed = json.loads(text)
                weakness = str(parsed.get("target_weakness", "")).strip()
                rule = str(parsed.get("proposed_rule", "")).strip()
                rationale = str(parsed.get("rationale", "")).strip()
                if weakness and rule:
                    return weakness, rule, rationale
            except Exception as e:
                logger.warning(f"LLM proposal generation error ({e}); using deterministic fallback.")

        return self._heuristic_proposal(negative_fb)

    def _heuristic_proposal(self, negative_fb: List[Dict[str, Any]]) -> Tuple[str, str, str]:
        """Deterministic fallback proposal generator when Gemini is unavailable."""
        combined_text = " ".join(
            f"{fb.get('query', '')} {fb.get('comment', '')}".lower()
            for fb in negative_fb
        )

        if any(k in combined_text for k in ("contest", "codeforces", "leetcode", "codechef", "competitive", "java")):
            return (
                "Agent occasionally defaults to general preferences when specific competitive programming preferences apply.",
                "Always check for specific competitive programming preferences when answering contest or algorithm queries.",
                "Derived from recurring negative feedback on competitive programming contest queries."
            )
        if any(k in combined_text for k in ("explain", "what is", "technical", "hobby", "hobbies", "cricket", "unrelated")):
            return (
                "Agent occasionally injects unrelated personal preferences into conceptual technical explanations.",
                "Do not mention or apply unrelated personal preferences when answering factual or conceptual technical queries.",
                "Derived from negative feedback where personal preferences leaked into technical explanations."
            )
        return (
            "Agent response did not strictly adhere to explicit user constraints or requested language.",
            "Strictly verify and adhere to explicit language and formatting constraints in the user's latest query before responding.",
            "Heuristic improvement proposal based on recorded negative feedback."
        )
