import json
import os
from unittest.mock import MagicMock, patch
from fastapi.testclient import TestClient

from backend.config import GeminiRateLimitError, GeminiTimeoutError
from backend.db.database import db_manager
from backend.evaluation.response_evaluator import AcceptanceConfig, ResponseEvaluator
from backend.learning.feedback_store import FeedbackStore
from backend.learning.learning_history import LearningHistoryStore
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
