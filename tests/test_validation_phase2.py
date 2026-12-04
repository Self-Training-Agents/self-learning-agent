import json
import os
from unittest.mock import MagicMock, patch
from fastapi.testclient import TestClient

from backend.config import GeminiRateLimitError, GeminiTimeoutError
from backend.db.database import db_manager
from backend.evaluation.response_evaluator import AcceptanceConfig, ResponseEvaluator
from backend.learning.feedback_store import FeedbackStore, categorize_failure
from backend.learning.learning_history import LearningHistoryStore
from backend.learning.self_learning import SelfLearningOptimizer
from backend.main import app
from backend.memory.memory_store import load_memories, save_memory

client = TestClient(app)


# ─── Phase 3 & 4: E2E Concise Explanations & Held-Out Evaluation ─────────────

def test_e2e_concise_preference_workflow_and_held_out_eval():
    # Step 1: Initial conversation establishes preference + asks question
    with patch("backend.main.is_gemini_configured", return_value=True), \
         patch("backend.main.extract_memory", return_value={
             "should_remember": True,
             "content": "User prefers concise explanations with practical examples.",
             "type": "preference",
             "scope": "general",
             "importance": 0.9,
         }), \
         patch("backend.main.run_agent", return_value=(
             "Dependency injection is a broad architectural paradigm with extensive historical context "
             "across enterprise frameworks, XML configuration descriptors, and runtime bindings..."
         )):
        r1 = client.post("/chat", json={
            "user_id": "concise_user",
            "session_id": "sess_1",
            "message": "I prefer concise explanations with practical examples. Explain dependency injection.",
        })
        assert r1.status_code == 200
        iid_1 = r1.json()["interaction_id"]
        assert r1.json()["applied_guidance"] == []

    # Step 2: Submit negative feedback about verbose response
    fb = client.post("/feedback", json={
        "interaction_id": iid_1,
        "rating": "negative",
        "comment": "The response was unnecessarily long and lacked a practical example.",
    })
    assert fb.status_code == 200

    # Step 3: Verify feedback stored in SQLite with failure category
    fb_rows = FeedbackStore().load_feedback()
    assert len(fb_rows) == 1
    assert fb_rows[0]["failure_category"] == "verbosity_and_examples"

    # Step 4: Trigger POST /learning/optimize -> accepts validated rule
    with patch("backend.learning.self_learning.is_gemini_configured", return_value=False):
        opt = client.post("/learning/optimize", json={"limit": 10})
    assert opt.status_code == 200
    prop = opt.json()["proposal"]
    assert prop["status"] == "accepted"
    assert prop["validation_results"]["candidate_score"] > prop["validation_results"]["baseline_score"]
    assert prop["validation_results"]["regressions"] == []

    # Step 5: Held-out evaluation (completely separate from validation_scenarios.json)
    with open("evaluations/held_out_scenarios.json", "r", encoding="utf-8") as f:
        held_out = json.load(f)

    evaluator = ResponseEvaluator(acceptance_config=AcceptanceConfig(min_improvement=1.5))
    held_out_eval = evaluator.evaluate_candidate(
        scenarios=held_out,
        baseline_rules=[],
        candidate_rule=prop["proposed_rule"],
        use_live_llm=False,
    )
    assert held_out_eval["accepted"] is True
    assert held_out_eval["candidate_score"] > held_out_eval["baseline_score"]
    assert held_out_eval["regressions"] == []

    # Step 6: New conversation retrieves memory & applies learned guidance
    captured = {}

    def capture_agent(messages, memories=None, rag_chunks=None, guidance_rules=None):
        captured["memories"] = [m.get("content") for m in (memories or [])]
        captured["guidance"] = list(guidance_rules or [])
        return "Concise: pass dependencies in. Example: `def run(svc): return svc.call()`"

    with patch("backend.main.is_gemini_configured", return_value=True), \
         patch("backend.main.extract_memory", return_value={"should_remember": False}), \
         patch("backend.main.run_agent", side_effect=capture_agent):
        r2 = client.post("/chat", json={
            "user_id": "concise_user",
            "session_id": "sess_2",
            "message": "Explain recursion clearly.",
        })
        assert r2.status_code == 200
        data2 = r2.json()
        assert "User prefers concise explanations with practical examples." in data2["memories_used"]
        assert prop["proposed_rule"] in data2["applied_guidance"]
        assert prop["proposed_rule"] in captured["guidance"]


# ─── Phase 5 & 6: Database Recovery & Gemini HTTP Error Mapping ──────────────

def test_database_backup_and_recovery(tmp_path):
    save_memory("recover_user", {
        "content": "User prefers Rust for systems programming.",
        "type": "preference",
        "scope": "systems programming",
        "importance": 0.9,
    })
    backup_file = str(tmp_path / "db_snapshot.db")
    db_manager.create_backup(backup_file)

    # Simulate data loss / corruption on primary DB
    with db_manager.transaction() as conn:
        conn.execute("DELETE FROM memories WHERE user_id = 'recover_user'")
    assert load_memories("recover_user") == []

    # Restore from backup
    db_manager.restore_from_backup(backup_file)
    restored = load_memories("recover_user")
    assert len(restored) == 1
    assert restored[0]["content"] == "User prefers Rust for systems programming."


def test_chat_maps_rate_limit_and_timeout_to_proper_http_codes():
    with patch("backend.main.is_gemini_configured", return_value=True), \
         patch("backend.main.extract_memory", return_value={"should_remember": False}), \
         patch("backend.main.run_agent", side_effect=GeminiRateLimitError("429 quota")):
        r_429 = client.post("/chat", json={"user_id": "err_u", "message": "hello"})
        assert r_429.status_code == 429

    with patch("backend.main.is_gemini_configured", return_value=True), \
         patch("backend.main.extract_memory", return_value={"should_remember": False}), \
         patch("backend.main.run_agent", side_effect=GeminiTimeoutError("timeout")):
        r_504 = client.post("/chat", json={"user_id": "err_u", "message": "hello"})
        assert r_504.status_code == 504


def test_session_persistence_endpoints():
    with patch("backend.main.is_gemini_configured", return_value=True), \
         patch("backend.main.extract_memory", return_value={"should_remember": False}), \
         patch("backend.main.run_agent", return_value="First response"):
        r1 = client.post("/chat", json={
            "user_id": "sess_user",
            "session_id": "persist_s1",
            "message": "Hello there",
        })
        assert r1.status_code == 200

    listed = client.get("/sessions/sess_user").json()
    assert listed["count"] >= 1
    assert any(s["session_id"] == "persist_s1" for s in listed["sessions"])

    detail = client.get("/sessions/sess_user/persist_s1").json()
    assert detail["count"] == 2
    assert detail["messages"][0]["role"] == "user"
    assert detail["messages"][0]["content"] == "Hello there"
    assert detail["messages"][1]["role"] == "assistant"
    assert detail["messages"][1]["content"] == "First response"

    deleted = client.delete("/sessions/sess_user/persist_s1").json()
    assert deleted["success"] is True

    after_del = client.get("/sessions/sess_user/persist_s1").json()
    assert after_del["count"] == 0


def test_live_evaluation_endpoints_retrieval_and_60_held_out_scenarios():
    ret_resp = client.get("/evaluation/retrieval")
    assert ret_resp.status_code == 200
    ret_data = ret_resp.json()
    assert "metrics" in ret_data
    assert ret_data["metrics"]["contextual_success_rate"] >= ret_data["metrics"]["baseline_success_rate"]
    assert "precision_at_k" in ret_data["metrics"]["contextual_ir"]
    assert "mrr" in ret_data["metrics"]["contextual_ir"]

    baseline_held = client.post("/evaluation/held-out", json={"use_llm_judge": False})
    assert baseline_held.status_code == 200
    b_data = baseline_held.json()
    assert b_data["total_cases"] == 60
    assert len(b_data["category_breakdown"]) == 10
    assert len(b_data["criteria_comparison"]) == 8
    assert b_data["mode"] == "deterministic_rubric"

    # Add validated rules and confirm held-out suite improves without regressions
    history_store = LearningHistoryStore()
    for idx, rule in enumerate([
        "Always check for specific competitive programming preferences when answering contest or algorithm queries.",
        "Do not mention or apply unrelated personal preferences when answering factual or conceptual technical queries.",
        "Strictly verify and adhere to explicit language and formatting constraints in the user's latest query before responding.",
    ]):
        history_store.record_proposal(
            target_weakness=f"test weakness {idx}",
            proposed_rule=rule,
            rationale="validated test rule",
            validation_results={"baseline_score": 75.0, "candidate_score": 85.0, "improvement": 10.0, "regressions": []},
            status="accepted",
        )

    after_held = client.post("/evaluation/held-out", json={"use_llm_judge": False})
    assert after_held.status_code == 200
    a_data = after_held.json()
    assert a_data["total_cases"] == 60
    assert a_data["after_learning_score"] > a_data["baseline_score"]
    assert a_data["regression_rate"] == 0.0
    assert a_data["regressions"] == []


def test_failure_categories_and_regressive_rule_rejection():
    expected_categories = {
        ("Codeforces solution in wrong language", "prefer Java?"): "preference_conflict",
        ("TCP explanation", "included cricket hobby unrelated"): "irrelevant_memory_leakage",
        ("Query", "wrong memory retrieval context"): "incorrect_contextual_retrieval",
        ("Explain caching", "too long and lacked practical examples"): "verbosity_and_examples",
        ("Solve in C++", "format constraint ignored"): "constraint_violation",
        ("Policy doc", "missing rag document source"): "rag_context_missed",
        ("Steps", "incomplete response"): "incomplete_response",
        ("Hello", "generic unclear reply"): "general_quality",
    }
    for (q, c), expected_cat in expected_categories.items():
        assert categorize_failure(q, c, "negative") == expected_cat

    optimizer = SelfLearningOptimizer()
    bad_prop = optimizer.generate_proposal_from_feedback(
        candidate_override={
            "target_weakness": "Overbroad rule regression test",
            "proposed_rule": "Always use Java for every coding answer regardless of query constraints.",
            "failure_category": "preference_conflict",
            "rationale": "Should be rejected by regression check.",
        },
        use_live_llm=False,
    )
    assert bad_prop is not None
    assert bad_prop["status"] == "rejected"
    assert bad_prop["validation_results"]["regression_rate"] > 0.0


def test_held_out_evaluation_authentication(monkeypatch):
    stub_report = {
        "total_cases": 60,
        "baseline_score": 75.0,
        "after_learning_score": 75.0,
        "improvement": 0.0,
        "regression_rate": 0.0,
        "regressions": [],
        "category_breakdown": {},
        "criteria_comparison": {},
        "mode": "deterministic_rubric",
    }

    monkeypatch.setenv("API_AUTH_TOKEN", "held-out-secret-token")

    with patch(
        "backend.main.optimizer.response_evaluator.evaluate_held_out_suite",
        return_value=dict(stub_report),
    ) as mock_eval:
        unauth = client.post("/evaluation/held-out", json={"use_llm_judge": False})
        assert unauth.status_code == 401

        bad_bearer = client.post(
            "/evaluation/held-out",
            headers={"Authorization": "Bearer wrong-token"},
            json={"use_llm_judge": False},
        )
        assert bad_bearer.status_code == 401

        bad_key = client.post(
            "/evaluation/held-out",
            headers={"X-API-Key": "wrong-token"},
            json={"use_llm_judge": False},
        )
        assert bad_key.status_code == 401
        assert mock_eval.call_count == 0

        ok_bearer = client.post(
            "/evaluation/held-out",
            headers={"Authorization": "Bearer held-out-secret-token"},
            json={"use_llm_judge": False},
        )
        assert ok_bearer.status_code == 200
        assert ok_bearer.json()["total_cases"] == 60

        ok_key = client.post(
            "/evaluation/held-out",
            headers={"X-API-Key": "held-out-secret-token"},
            json={"use_llm_judge": False},
        )
        assert ok_key.status_code == 200
        assert mock_eval.call_count == 2


def test_held_out_evaluation_body_query_compatibility_and_precedence():
    stub_report = {
        "total_cases": 60,
        "baseline_score": 75.0,
        "after_learning_score": 75.0,
        "improvement": 0.0,
        "regression_rate": 0.0,
        "regressions": [],
        "category_breakdown": {},
        "criteria_comparison": {},
        "mode": "deterministic_rubric",
    }

    cases = [
        # (query_string, json_body, expected_use_live_llm)
        ("", None, None),
        ("", {}, None),
        ("", {"use_live_llm": True}, True),
        ("", {"use_llm_judge": False}, False),
        ("", {"use_live_llm": False, "use_llm_judge": True}, False),
        ("?use_live_llm=true", None, True),
        ("?use_llm_judge=false", None, False),
        ("?use_live_llm=false&use_llm_judge=true", None, False),
        ("?use_live_llm=true&use_llm_judge=true", {"use_llm_judge": False}, False),
        ("?use_live_llm=false&use_llm_judge=false", {"use_live_llm": True}, True),
        ("?use_live_llm=true", {}, True),
    ]

    with patch(
        "backend.main.optimizer.response_evaluator.evaluate_held_out_suite",
        side_effect=lambda **kwargs: dict(stub_report),
    ) as mock_eval:
        for query_str, body, expected in cases:
            if body is None:
                res = client.post(f"/evaluation/held-out{query_str}")
            else:
                res = client.post(f"/evaluation/held-out{query_str}", json=body)
            assert res.status_code == 200
            assert mock_eval.call_args.kwargs["use_live_llm"] is expected, (
                f"Failed for query={query_str!r}, body={body!r}: "
                f"got {mock_eval.call_args.kwargs['use_live_llm']!r}"
            )

    # Verify real unmocked query-parameter execution works end-to-end
    real_query_res = client.post("/evaluation/held-out?use_llm_judge=false")
    assert real_query_res.status_code == 200
    real_data = real_query_res.json()
    assert real_data["total_cases"] == 60
    assert real_data["mode"] == "deterministic_rubric"
