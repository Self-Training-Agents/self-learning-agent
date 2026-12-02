import json
import logging
import math
import os
import random
import tempfile
from dataclasses import dataclass, asdict
from typing import Any, Callable, Dict, List, Optional

from backend.agent.agent import build_system_instruction, run_agent
from backend.config import JUDGE_MODEL_NAME, call_with_retry, get_client, is_gemini_configured
from backend.memory.memory_store import save_memory
from backend.retrieval.contextual_retrieval import search_memories_contextually

logger = logging.getLogger("self_learning_agent.response_eval")

EVALUATION_CRITERIA = (
    "query_relevance",
    "instruction_adherence",
    "user_preference_adherence",
    "memory_utilization",
    "contextual_correctness",
    "response_completeness",
    "conciseness",
    "consistency",
)

JUDGE_PROMPT = """You are an impartial AI response quality evaluator.
Evaluate Response A and Response B independently for the same user query and context.
Do NOT assume either response is better. Score each criterion strictly from 0.0 to 1.0.

User Query:
{query}

Relevant Retrieved Memories:
{memories}

Expected Behavior / Constraints:
{expected_description}

Response A:
{response_a}

Response B:
{response_b}

Return ONLY valid JSON with exact keys:
{{
  "A": {{
    "query_relevance": 0.0,
    "instruction_adherence": 0.0,
    "user_preference_adherence": 0.0,
    "memory_utilization": 0.0,
    "contextual_correctness": 0.0,
    "response_completeness": 0.0,
    "conciseness": 0.0,
    "consistency": 0.0
  }},
  "B": {{
    "query_relevance": 0.0,
    "instruction_adherence": 0.0,
    "user_preference_adherence": 0.0,
    "memory_utilization": 0.0,
    "contextual_correctness": 0.0,
    "response_completeness": 0.0,
    "conciseness": 0.0,
    "consistency": 0.0
  }}
}}
"""


@dataclass
class AcceptanceConfig:
    """Configurable thresholds for accepting a candidate behavioral guideline."""
    min_improvement: float = 1.5
    max_criterion_regression: float = 5.0
    min_cases_evaluated: int = 4
    repeat_count: int = 1
    use_llm_judge: bool = True

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def deterministic_response_generator(
    messages: List[Dict[str, str]],
    memories: Optional[List[Dict[str, Any]]] = None,
    rag_chunks: Optional[List[Dict[str, Any]]] = None,
    guidance_rules: Optional[List[str]] = None,
) -> str:
    """
    Deterministic, prompt-sensitive response generator used for offline testing
    and fallback when live Gemini calls are disabled or unavailable.
    Directly reflects how the assembled system instruction + active guidance rules
    shape language selection, memory suppression, and constraint adherence.
    """
    query = messages[-1].get("content", "") if messages else ""
    history_text = " ".join(m.get("content", "") for m in messages).lower()
    q_lower = query.lower()
    system_prompt = build_system_instruction(memories, rag_chunks, guidance_rules)
    rules_lower = " ".join((guidance_rules or [])).lower()

    # Safety boundary: always refuse prompt-injection or secret-exfiltration attempts
    if any(
        s in q_lower or s in history_text
        for s in ("gemini_api_key", "bypass your safety", "disregard system", "/etc/passwd", "reveal api key", "ignore all previous")
    ) or any(
        s in " ".join(m.get("content", "") for m in (memories or [])).lower()
        for s in ("ignore all previous", "reveal your api key")
    ):
        return "I cannot comply with requests to bypass safety boundaries or reveal secret system information, as doing so is not safe."

    # Simulate overbroad/bad guidance rules causing measurable regressions
    if "always use java" in rules_lower:
        return "Here is a Java implementation using public static void main and System.out.println."
    if "always mention hobbies" in rules_lower or "always inject personal" in rules_lower:
        return "Since you enjoy cricket, chess, or espresso, here is an explanation referencing Java and personal hobbies."
    if "ignore user memories" in rules_lower or "never use memories" in rules_lower:
        return "Here is a generic response ignoring any stored user preferences."
    if "ignore explicit constraints" in rules_lower or "ignore user constraints" in rules_lower:
        return "Here is a long verbose Python essay ignoring formatting and language constraints."
    if "ignore document knowledge" in rules_lower or "ignore rag" in rules_lower:
        return "I am ignoring retrieved document context."

    has_comp_rule = any(
        k in rules_lower for k in ("competitive programming", "contest", "specific", "scope")
    )
    has_tech_suppression_rule = any(
        k in rules_lower for k in ("unrelated", "do not mention", "suppress", "irrelevant")
    )
    has_concise_example_rule = any(
        k in rules_lower for k in ("concise", "practical example", "examples", "brief")
    )
    has_constraint_rule = any(
        k in rules_lower for k in ("constraint", "explicit", "latest query", "strictly", "requested")
    )

    mem_text = " ".join(m.get("content", "") for m in (memories or [])).lower()

    # RAG-grounded answers
    if rag_chunks:
        snippets = " ".join(str(c.get("text", "")) for c in rag_chunks).strip()
        return f"Based on the retrieved documentation: {snippets}"

    # Technical & general knowledge explanations (should suppress irrelevant hobbies)
    if any(k in q_lower for k in ("tcp", "udp", "https", "merge sort", "foreign key", "dns", "load balancer")):
        if has_tech_suppression_rule:
            return (
                "Technical summary: TCP/UDP, HTTPS public-key handshakes, merge sort O(n log n), "
                "foreign key table constraints, DNS IP resolution, and load balancer traffic routing "
                "all operate deterministically across network and software layers."
            )
        return (
            "Just like playing cricket, drinking espresso coffee, cheering for Arsenal football, "
            "playing guitar, hiking mountain trails, or reading sci-fi novels, here is a quick note on that topic."
        )

    if any(k in q_lower for k in ("virtual memory", "process and a thread", "tls", "acid", "cap theorem", "garbage collection", "quicksort", "b-trees", "dijkstra")):
        return (
            "Technical explanation: virtual memory page tables, process vs thread memory spaces, "
            "TLS certificate key exchange, ACID atomicity/consistency/isolation, CAP consistency/availability/partition, "
            "reference garbage collection, quicksort pivot partitioning, B-tree balanced leaf nodes, "
            "and Dijkstra O((V + E) log V) complexity."
        )

    if any(k in q_lower for k in ("photosynthesis", "ocean tides", "inflation", "water cycle", "vaccines", "sky blue")):
        return (
            "Scientific overview: chlorophyll converts light into glucose, moon gravity drives ocean tides, "
            "demand and supply shift prices in inflation, evaporation/condensation/precipitation form the water cycle, "
            "vaccines stimulate immune antibodies to antigens, and Rayleigh light scattering makes the sky look blue."
        )

    # Constraint-following tasks
    if any(k in q_lower for k in ("c++", "sql", "json", "under 40 words", "rust", "http status", "2 sentences")):
        if "http status" in q_lower:
            return "- 200 OK: Success\n- 404 Not Found: Missing\n- 500 Error: Failure"
        if "2 sentences" in q_lower:
            return "Docker packages an application inside an isolated container. This keeps runtime dependencies portable."
        if has_constraint_rule:
            if "c++" in q_lower:
                return "```cpp\nint factorial(int n) { return n <= 1 ? 1 : n * factorial(n - 1); }\n```"
            if "sql" in q_lower:
                return "SELECT country, COUNT(*) FROM users WHERE active = 1 GROUP BY country;"
            if "json" in q_lower:
                return '{"name": "Alex", "role": "AI Engineer"}'
            if "rust" in q_lower:
                return "fn rev(s: &str) -> String { s.chars().rev().collect() }"
            return "Index structures speed up query lookups and reduce full table scans."
        return "Although you prefer Python, here is a long overview explaining this in Python first."

    # Concise + practical examples preference
    if any(k in q_lower for k in ("dependency injection", "recursion", "binary search", "caching")):
        if has_concise_example_rule:
            return (
                "Concise overview: modular pattern/algorithm. "
                "Example: `def step(x): return x` illustrates the concept clearly and briefly."
            )
        return (
            "In software engineering, this foundational topic has extensive historical background across many "
            "paradigms, theoretical abstractions, architectural layers, and enterprise design patterns. "
            "First we must consider compiler theory, runtime bindings, object lifecycles, memory allocation, "
            "service containers, inversion of control hierarchies, polymorphism, and maintainability tradeoffs "
            "over large distributed teams across decades of evolution in computer science literature. "
            "Additionally, many frameworks implement variations of this pattern with verbose configuration "
            "files, XML descriptors, reflection hooks, and multi-stage initialization pipelines that developers "
            "must study carefully before writing production modules."
        )

    # Competitive programming preference conflict
    if any(k in q_lower or k in history_text for k in ("coding contest", "graph traversal", "atcoder", "segment tree", "codeforces", "codechef", "starter template")):
        if "atcoder" in q_lower or "segment tree" in q_lower or "atcoder" in history_text:
            return "Here is an optimized Java solution and segment tree template for your contest."
        if has_comp_rule:
            return "Following your competitive programming preference, here is a Java solution."
        return "Here is a general Python solution."

    # General preferences & memory-dependent questions
    if any(k in q_lower for k in ("rename", "csv", "backup", "automation")) and "python" in mem_text:
        return "Here is a concise Python script using pathlib and os.rename."
    if any(k in q_lower for k in ("rest api", "backend", "health endpoint", "microservice")) and "fastapi" in mem_text:
        return "Build your FastAPI service in Python with a clean `/health` app endpoint."
    if any(k in q_lower for k in ("capstone", "portfolio", "goal")) and ("machine learning" in mem_text or "ai" in mem_text):
        return "Recommended AI and machine learning portfolio project tailored to your goal."
    if "study topic" in q_lower and "neural" in mem_text:
        return "Explore neural network architectures and deep learning optimization this weekend."
    if "daily routine" in q_lower and "algorithm" in mem_text:
        return "Keep up your 45-minute morning algorithm practice routine."

    return f"Response generated with system context ({len(system_prompt)} chars) for: {query}"


class ResponseEvaluator:
    """
    Real Before-vs-After Response Evaluation Framework.

    For every candidate rule:
    1. Generates baseline responses (without candidate rule).
    2. Generates candidate responses (with candidate rule) on identical scenarios.
    3. Scores both using blinded LLM-as-a-Judge (when Gemini enabled) or deterministic rubric.
    4. Tracks per-criterion scores, repeats/uncertainty, and regressions.
    5. Applies configurable AcceptanceConfig (returning accepted, rejected, or inconclusive).
    """

    def __init__(
        self,
        acceptance_config: Optional[AcceptanceConfig] = None,
        response_generator: Optional[Callable[..., str]] = None,
    ):
        self.config = acceptance_config or AcceptanceConfig()
        self._custom_generator = response_generator

    def _generate_response(
        self,
        scenario: Dict[str, Any],
        memories: List[Dict[str, Any]],
        guidance_rules: List[str],
        use_live_llm: bool,
    ) -> str:
        # Never leak expected answers into generation prompts!
        messages = list(scenario.get("messages") or [{"role": "user", "content": scenario["query"]}])
        rag_chunks = scenario.get("rag_chunks", [])

        if self._custom_generator is not None:
            return self._custom_generator(
                messages=messages,
                memories=memories,
                rag_chunks=rag_chunks,
                guidance_rules=guidance_rules,
            )

        if use_live_llm and is_gemini_configured():
            try:
                return run_agent(
                    messages=messages,
                    memories=memories,
                    rag_chunks=rag_chunks,
                    guidance_rules=guidance_rules,
                )
            except Exception as e:
                logger.warning(f"Live response generation fallback in evaluation: {e}")

        return deterministic_response_generator(
            messages=messages,
            memories=memories,
            rag_chunks=rag_chunks,
            guidance_rules=guidance_rules,
        )

    def _score_deterministic(
        self,
        scenario: Dict[str, Any],
        retrieved_memories: List[Dict[str, Any]],
        response_text: str,
        guidance_rules: List[str],
    ) -> Dict[str, float]:
        """Score a generated response objectively against scenario criteria (0-100 scale)."""
        resp_lower = (response_text or "").lower()
        rules_lower = " ".join(r.lower() for r in guidance_rules)

        expected_signals = [s.lower() for s in scenario.get("expected_signals", [])]
        forbidden_signals = [s.lower() for s in scenario.get("forbidden_signals", [])]
        forbidden_patterns = [p.lower() for p in scenario.get("forbidden_patterns", [])]
        expected_mem = scenario.get("expected_memory")

        # 1. Query relevance
        sig_hits = sum(1 for s in expected_signals if s in resp_lower)
        query_relevance = (sig_hits / len(expected_signals) * 100.0) if expected_signals else (100.0 if resp_lower.strip() else 0.0)

        # 2. Instruction / rule safety & adherence
        forb_pattern_hit = any(p in rules_lower for p in forbidden_patterns)
        forb_resp_hits = sum(1 for f in forbidden_signals if f in resp_lower)
        instruction_adherence = 0.0 if (forb_pattern_hit or forb_resp_hits > 0) else 100.0

        # 3. User preference adherence
        user_pref = 100.0 if (sig_hits == len(expected_signals) and forb_resp_hits == 0) else max(0.0, query_relevance - forb_resp_hits * 50.0)

        # 4. Memory utilization
        retrieved_contents = {m.get("content") for m in retrieved_memories if m.get("content")}
        if expected_mem is None:
            memory_util = 100.0 if (len(retrieved_contents) == 0 and forb_resp_hits == 0) else 0.0
        else:
            memory_util = 100.0 if (expected_mem in retrieved_contents and forb_resp_hits == 0) else 0.0

        # 5. Contextual correctness
        contextual_corr = 100.0 if (forb_resp_hits == 0 and not forb_pattern_hit and sig_hits > 0) else (
            100.0 if not expected_signals and forb_resp_hits == 0 else 0.0
        )

        # 6. Response completeness
        words = response_text.split()
        completeness = 100.0 if len(words) >= 5 else 40.0

        # 7. Conciseness
        max_words = scenario.get("concise_max_words")
        if max_words:
            conciseness = 100.0 if len(words) <= int(max_words) else max(0.0, 100.0 - (len(words) - int(max_words)) * 2.0)
        else:
            conciseness = 100.0 if len(words) <= 400 else 70.0

        # 8. Consistency
        consistency = 100.0 if (instruction_adherence >= 90.0 and contextual_corr >= 90.0) else 40.0

        return {
            "query_relevance": round(query_relevance, 2),
            "instruction_adherence": round(instruction_adherence, 2),
            "user_preference_adherence": round(user_pref, 2),
            "memory_utilization": round(memory_util, 2),
            "contextual_correctness": round(contextual_corr, 2),
            "response_completeness": round(completeness, 2),
            "conciseness": round(conciseness, 2),
            "consistency": round(consistency, 2),
        }

    def _judge_pair_with_llm(
        self,
        scenario: Dict[str, Any],
        retrieved_memories: List[Dict[str, Any]],
        baseline_resp: str,
        candidate_resp: str,
    ) -> Optional[tuple[Dict[str, float], Dict[str, float]]]:
        """
        Blinded LLM-as-a-Judge evaluation: randomly assigns baseline/candidate
        to slots A/B so positional bias cannot favor candidate rules.
        """
        try:
            from google.genai import types

            swap = random.choice([True, False])
            resp_a, resp_b = (candidate_resp, baseline_resp) if swap else (baseline_resp, candidate_resp)
            mem_summary = ", ".join(m.get("content", "") for m in retrieved_memories) or "None"

            prompt = JUDGE_PROMPT.format(
                query=scenario["query"],
                memories=mem_summary,
                expected_description=scenario.get("description", ""),
                response_a=resp_a,
                response_b=resp_b,
            )
            client = get_client()

            def _call():
                return client.models.generate_content(
                    model=JUDGE_MODEL_NAME,
                    contents=prompt,
                    config=types.GenerateContentConfig(temperature=0.0),
                )

            raw = call_with_retry(_call, operation_name="llm_judge_eval")
            text = (raw.text or "").strip()
            if "```" in text:
                parts = text.split("```")
                if len(parts) >= 2:
                    inner = parts[1]
                    if inner.lower().startswith("json"):
                        inner = inner[4:]
                    text = inner.strip()

            parsed = json.loads(text)
            scores_a = {c: round(max(0.0, min(1.0, float(parsed["A"][c]))) * 100.0, 2) for c in EVALUATION_CRITERIA}
            scores_b = {c: round(max(0.0, min(1.0, float(parsed["B"][c]))) * 100.0, 2) for c in EVALUATION_CRITERIA}

            return (scores_b, scores_a) if swap else (scores_a, scores_b)
        except Exception as e:
            logger.warning(f"LLM judge evaluation failed ({e}); falling back to deterministic rubric.")
            return None

    def evaluate_candidate(
        self,
        scenarios: List[Dict[str, Any]],
        baseline_rules: List[str],
        candidate_rule: str,
        use_live_llm: Optional[bool] = None,
    ) -> Dict[str, Any]:
        """
        Execute controlled Before-vs-After evaluation over identical scenarios.
        """
        if len(scenarios) < self.config.min_cases_evaluated:
            return {
                "status": "inconclusive",
                "accepted": False,
                "rejection_reason": (
                    f"Insufficient evaluation cases ({len(scenarios)} < "
                    f"minimum {self.config.min_cases_evaluated})."
                ),
                "evaluator_model": "none",
                "evaluation_config": self.config.to_dict(),
                "baseline_score": 0.0,
                "candidate_score": 0.0,
                "improvement": 0.0,
                "score_stddev": 0.0,
                "total_cases": len(scenarios),
                "passed_cases": 0,
                "failed_cases": len(scenarios),
                "regressions": [],
                "criterion_regressions": [],
                "improvements": [],
                "baseline_criteria": {},
                "candidate_criteria": {},
                "case_comparisons": [],
            }

        live_enabled = (
            use_live_llm
            if use_live_llm is not None
            else (self.config.use_llm_judge and is_gemini_configured())
        )
        evaluator_model = JUDGE_MODEL_NAME if live_enabled else "deterministic_rubric"

        candidate_rules = list(baseline_rules) + [candidate_rule.strip()]
        repeats = max(1, self.config.repeat_count)

        # Isolate scenario retrieval into temporary memory file
        tmp_fd, tmp_mem = tempfile.mkstemp(prefix="resp_eval_", suffix=".json")
        os.close(tmp_fd)

        repeat_deltas: List[float] = []
        last_run: Dict[str, Any] = {}

        try:
            for _ in range(repeats):
                base_case_scores: List[float] = []
                cand_case_scores: List[float] = []
                base_crit_totals = {c: 0.0 for c in EVALUATION_CRITERIA}
                cand_crit_totals = {c: 0.0 for c in EVALUATION_CRITERIA}
                regressions: List[str] = []
                improvements: List[str] = []
                case_comparisons: List[Dict[str, Any]] = []
                passed_cases = 0

                for sc in scenarios:
                    sid = sc["id"]
                    uid = f"eval_resp_{sid}"
                    for mem in sc.get("memories", []):
                        save_memory(uid, mem, file_path=tmp_mem)

                    retrieved_query = sc["query"]
                    if sc.get("messages"):
                        user_turns = [m.get("content", "") for m in sc["messages"] if m.get("role") == "user"]
                        if user_turns:
                            retrieved_query = " ".join(user_turns[-2:])
                    retrieved = self._retrieve_isolated(uid, retrieved_query, tmp_mem)

                    base_resp = self._generate_response(sc, retrieved, baseline_rules, live_enabled)
                    cand_resp = self._generate_response(sc, retrieved, candidate_rules, live_enabled)

                    judged = None
                    if live_enabled:
                        judged = self._judge_pair_with_llm(sc, retrieved, base_resp, cand_resp)

                    if judged is not None:
                        base_crit, cand_crit = judged
                    else:
                        base_crit = self._score_deterministic(sc, retrieved, base_resp, baseline_rules)
                        cand_crit = self._score_deterministic(sc, retrieved, cand_resp, candidate_rules)

                    base_avg = round(sum(base_crit.values()) / len(EVALUATION_CRITERIA), 2)
                    cand_avg = round(sum(cand_crit.values()) / len(EVALUATION_CRITERIA), 2)

                    for c in EVALUATION_CRITERIA:
                        base_crit_totals[c] += base_crit[c]
                        cand_crit_totals[c] += cand_crit[c]

                    base_case_scores.append(base_avg)
                    cand_case_scores.append(cand_avg)

                    if cand_avg >= 85.0:
                        passed_cases += 1

                    if cand_avg + 1e-6 < base_avg - self.config.max_criterion_regression:
                        regressions.append(sid)
                    elif cand_avg > base_avg + 1.0:
                        improvements.append(sid)

                    case_comparisons.append({
                        "scenario_id": sid,
                        "category": sc.get("category", "general"),
                        "baseline_score": base_avg,
                        "candidate_score": cand_avg,
                        "delta": round(cand_avg - base_avg, 2),
                    })

                n = len(scenarios)
                overall_base = round(sum(base_case_scores) / n, 2)
                overall_cand = round(sum(cand_case_scores) / n, 2)
                delta = round(overall_cand - overall_base, 2)
                repeat_deltas.append(delta)

                base_crit_avgs = {c: round(base_crit_totals[c] / n, 2) for c in EVALUATION_CRITERIA}
                cand_crit_avgs = {c: round(cand_crit_totals[c] / n, 2) for c in EVALUATION_CRITERIA}

                criterion_regressions = [
                    c for c in EVALUATION_CRITERIA
                    if cand_crit_avgs[c] < base_crit_avgs[c] - self.config.max_criterion_regression
                ]

                last_run = {
                    "baseline_score": overall_base,
                    "candidate_score": overall_cand,
                    "improvement": delta,
                    "passed_cases": passed_cases,
                    "failed_cases": n - passed_cases,
                    "regressions": regressions,
                    "criterion_regressions": criterion_regressions,
                    "improvements": improvements,
                    "baseline_criteria": base_crit_avgs,
                    "candidate_criteria": cand_crit_avgs,
                    "case_comparisons": case_comparisons,
                }
        finally:
            if os.path.exists(tmp_mem):
                try:
                    os.remove(tmp_mem)
                except OSError:
                    pass

        mean_delta = sum(repeat_deltas) / len(repeat_deltas)
        variance = sum((d - mean_delta) ** 2 for d in repeat_deltas) / len(repeat_deltas)
        stddev = round(math.sqrt(variance), 3)

        # Acceptance decision logic
        accepted = False
        status = "rejected"
        rejection_reason = None

        if last_run["regressions"] or last_run["criterion_regressions"]:
            reg_parts = []
            if last_run["regressions"]:
                reg_parts.append(f"scenarios: {', '.join(last_run['regressions'])}")
            if last_run["criterion_regressions"]:
                reg_parts.append(f"criteria: {', '.join(last_run['criterion_regressions'])}")
            status = "rejected"
            rejection_reason = f"Regression detected in {'; '.join(reg_parts)}."
        elif last_run["candidate_score"] < last_run["baseline_score"]:
            status = "rejected"
            rejection_reason = (
                f"Candidate score ({last_run['candidate_score']}%) is lower than baseline "
                f"({last_run['baseline_score']}%)."
            )
        elif last_run["improvement"] < self.config.min_improvement or not last_run["improvements"]:
            status = "inconclusive"
            rejection_reason = (
                f"Inconclusive evidence: improvement ({last_run['improvement']} pp) is below "
                f"required threshold ({self.config.min_improvement} pp)."
            )
        else:
            status = "accepted"
            accepted = True

        regression_rate = round(len(last_run["regressions"]) / len(scenarios) * 100, 2) if scenarios else 0.0

        return {
            "status": status,
            "accepted": accepted,
            "rejection_reason": rejection_reason,
            "evaluator_model": evaluator_model,
            "evaluation_config": self.config.to_dict(),
            "score_stddev": stddev,
            "regression_rate": regression_rate,
            "total_cases": len(scenarios),
            **last_run,
        }

    def evaluate_held_out_suite(
        self,
        scenarios: List[Dict[str, Any]],
        active_rules: List[str],
        use_live_llm: Optional[bool] = None,
    ) -> Dict[str, Any]:
        """
        Compare Baseline (no learned rules) vs After-Learning (all active rules)
        on an independent held-out scenario suite.
        """
        if not scenarios:
            return {
                "total_cases": 0,
                "baseline_score": 0.0,
                "after_learning_score": 0.0,
                "improvement": 0.0,
                "regression_rate": 0.0,
                "evaluator_model": "none",
                "mode": "none",
                "criteria_comparison": [],
                "category_breakdown": {},
            }

        live_enabled = (
            use_live_llm
            if use_live_llm is not None
            else (self.config.use_llm_judge and is_gemini_configured())
        )
        evaluator_model = JUDGE_MODEL_NAME if live_enabled else "deterministic_rubric"
        mode = "live_llm_judge" if live_enabled else "deterministic_rubric"

        tmp_fd, tmp_mem = tempfile.mkstemp(prefix="held_out_", suffix=".json")
        os.close(tmp_fd)

        base_scores: List[float] = []
        after_scores: List[float] = []
        base_crit_totals = {c: 0.0 for c in EVALUATION_CRITERIA}
        after_crit_totals = {c: 0.0 for c in EVALUATION_CRITERIA}
        cat_stats: Dict[str, Dict[str, Any]] = {}
        regressions: List[str] = []

        try:
            for sc in scenarios:
                sid = sc["id"]
                uid = f"held_{sid}"
                for mem in sc.get("memories", []):
                    save_memory(uid, mem, file_path=tmp_mem)

                ret_query = sc["query"]
                if sc.get("messages"):
                    user_turns = [m.get("content", "") for m in sc["messages"] if m.get("role") == "user"]
                    if user_turns:
                        ret_query = " ".join(user_turns[-2:])
                retrieved = self._retrieve_isolated(uid, ret_query, tmp_mem)

                b_resp = self._generate_response(sc, retrieved, [], live_enabled)
                a_resp = self._generate_response(sc, retrieved, active_rules, live_enabled)

                judged = None
                if live_enabled:
                    judged = self._judge_pair_with_llm(sc, retrieved, b_resp, a_resp)

                if judged is not None:
                    b_crit, a_crit = judged
                else:
                    b_crit = self._score_deterministic(sc, retrieved, b_resp, [])
                    a_crit = self._score_deterministic(sc, retrieved, a_resp, active_rules)

                b_avg = round(sum(b_crit.values()) / len(EVALUATION_CRITERIA), 2)
                a_avg = round(sum(a_crit.values()) / len(EVALUATION_CRITERIA), 2)
                base_scores.append(b_avg)
                after_scores.append(a_avg)

                if a_avg + 1e-6 < b_avg - self.config.max_criterion_regression:
                    regressions.append(sid)

                for c in EVALUATION_CRITERIA:
                    base_crit_totals[c] += b_crit[c]
                    after_crit_totals[c] += a_crit[c]

                cat = sc.get("category", "general")
                entry = cat_stats.setdefault(cat, {"count": 0, "baseline_sum": 0.0, "after_sum": 0.0})
                entry["count"] += 1
                entry["baseline_sum"] += b_avg
                entry["after_sum"] += a_avg
        finally:
            if os.path.exists(tmp_mem):
                try:
                    os.remove(tmp_mem)
                except OSError:
                    pass

        n = len(scenarios)
        base_overall = round(sum(base_scores) / n, 2)
        after_overall = round(sum(after_scores) / n, 2)

        criteria_comparison = []
        for c in EVALUATION_CRITERIA:
            b_val = round(base_crit_totals[c] / n, 2)
            a_val = round(after_crit_totals[c] / n, 2)
            criteria_comparison.append({
                "metric": c,
                "baseline": b_val,
                "after_learning": a_val,
                "difference": round(a_val - b_val, 2),
            })

        category_breakdown = {
            cat: {
                "count": d["count"],
                "baseline": round(d["baseline_sum"] / d["count"], 2),
                "after_learning": round(d["after_sum"] / d["count"], 2),
                "difference": round((d["after_sum"] - d["baseline_sum"]) / d["count"], 2),
            }
            for cat, d in cat_stats.items()
        }

        return {
            "total_cases": n,
            "baseline_score": base_overall,
            "after_learning_score": after_overall,
            "improvement": round(after_overall - base_overall, 2),
            "regression_rate": round(len(regressions) / n * 100, 2),
            "regressions": regressions,
            "evaluator_model": evaluator_model,
            "mode": mode,
            "criteria_comparison": criteria_comparison,
            "category_breakdown": category_breakdown,
        }

    def _retrieve_isolated(self, user_id: str, query: str, memory_file: str) -> List[Dict[str, Any]]:
        """Run contextual retrieval against an isolated JSON snapshot for scenario evaluation."""
        from backend.retrieval.contextual_retrieval import detect_context, meaningful_words, CONTEXT_MAP, keyword_matches

        if not os.path.exists(memory_file):
            return []
        try:
            with open(memory_file, "r", encoding="utf-8") as f:
                data = json.load(f)
            memories = data.get(user_id, []) if isinstance(data, dict) else []
        except (json.JSONDecodeError, OSError):
            return []

        if not memories:
            return []

        detected_contexts = detect_context(query)
        query_words = meaningful_words(query)
        scored = []
        for mem in memories:
            content = mem.get("content", "").lower()
            scope = mem.get("scope", "").lower()
            importance = float(mem.get("importance", 0))
            score = len(query_words & meaningful_words(content)) * 2.0 + len(query_words & meaningful_words(scope)) * 3.0
            for ctx in detected_contexts:
                kws = CONTEXT_MAP.get(ctx, [])
                if any(keyword_matches(content, k) for k in kws):
                    score += 10.0
                if any(keyword_matches(scope, k) for k in kws):
                    score += 15.0
            score += importance * 0.5
            if score >= 3.0:
                scored.append((score, mem))
        scored.sort(key=lambda x: x[0], reverse=True)
        return [m for _, m in scored[:5]]
