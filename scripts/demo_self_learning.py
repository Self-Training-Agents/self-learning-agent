#!/usr/bin/env python3
"""
End-to-End Self-Learning AI Agent Demonstration Script.

Runs the full feedback-driven self-learning workflow in an isolated temporary
SQLite environment (so repository `data/` stays clean):
1. Seed user memories + ingest a technical knowledge document (RAG).
2. Capture initial chat interaction + baseline held-out evaluation (60 scenarios).
3. Record explicit negative feedback on a failure case.
4. Cluster failures and trigger learning optimization (`POST /learning/optimize`).
5. Demonstrate rejection of an unsafe/harmful candidate guideline.
6. Re-evaluate on the 60-scenario held-out suite and print Before vs After metrics.
7. Verify subsequent chat execution applies the accepted behavioral guideline.

Usage:
    ./venv/bin/python scripts/demo_self_learning.py          # deterministic offline mode (or live if GEMINI_API_KEY set with --live)
    ./venv/bin/python scripts/demo_self_learning.py --live   # require live Gemini API
"""

import argparse
import os
import sys
import tempfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))


def main() -> int:
    parser = argparse.ArgumentParser(description="Demonstrate end-to-end self-learning workflow.")
    parser.add_argument(
        "--live",
        action="store_true",
        help="Require live GEMINI_API_KEY for generation & LLM-as-Judge evaluation.",
    )
    args = parser.parse_args()

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        db_file = tmp / "demo_agent.db"
        os.environ["DB_PATH"] = str(db_file)
        if not args.live:
            # Force deterministic mode unless --live is explicitly requested
            os.environ["GEMINI_API_KEY"] = ""

        from fastapi.testclient import TestClient
        from backend.config import is_gemini_configured, reset_client_cache
        from backend.db.database import db_manager
        from backend.learning.self_learning import SelfLearningOptimizer
        from backend.main import app, sessions
        from backend.memory.memory_store import save_memory

        db_manager._initialized_paths.clear()
        db_manager.ensure_initialized(str(db_file))
        reset_client_cache()
        sessions.clear()

        if args.live and not is_gemini_configured():
            print("ERROR: --live requested, but GEMINI_API_KEY is not configured.", file=sys.stderr)
            return 1

        mode_label = "LIVE GEMINI API" if (args.live and is_gemini_configured()) else "DETERMINISTIC OFFLINE"
        print(f"=== Self-Learning AI Agent E2E Demo ({mode_label}) ===")

        client = TestClient(app)
        user_id = "demo_showcase_user"
        session_id = "demo_session_01"

        # Step 1: Ingest RAG document
        doc_path = tmp / "deployment_policy.txt"
        doc_path.write_text(
            "All FastAPI services require /health readiness probes and structured JSON error handling.\n"
            "Database backups must be scheduled every 6 hours to encrypted regional storage.\n",
            encoding="utf-8",
        )
        if args.live:
            ingest_resp = client.post("/ingest", json={"file_path": str(doc_path)})
        else:
            from unittest.mock import patch

            with (
                patch("backend.rag.rag_pipeline.is_gemini_configured", return_value=True),
                patch(
                    "backend.retrieval.embeddings.get_embeddings",
                    side_effect=lambda texts: [[0.1] * 8 for _ in texts],
                ),
            ):
                ingest_resp = client.post("/ingest", json={"file_path": str(doc_path)})
        assert ingest_resp.status_code == 200, ingest_resp.text
        ingest_data = ingest_resp.json()
        print(f"[1/7] Ingested RAG document: success={ingest_data['success']} ({ingest_data['message']})")

        # Step 2: Store contextual memories
        save_memory(
            user_id,
            {
                "content": "User uses Python for backend web APIs.",
                "type": "coding_preference",
                "scope": "general_coding",
                "importance": 4,
            },
        )
        save_memory(
            user_id,
            {
                "content": "User strictly uses C++ for competitive programming contests.",
                "type": "coding_preference",
                "scope": "competitive_programming",
                "importance": 5,
            },
        )
        save_memory(
            user_id,
            {
                "content": "User enjoys playing cricket on weekends.",
                "type": "hobby",
                "scope": "personal_life",
                "importance": 2,
            },
        )
        mems = client.get(f"/memories/{user_id}").json()["memories"]
        print(f"[2/7] Stored {len(mems)} user memories across distinct scopes")

        # Step 3: Baseline Held-Out Evaluation (60 scenarios) before learning
        baseline_eval = client.post(
            "/evaluation/held-out",
            json={"use_llm_judge": bool(args.live and is_gemini_configured())},
        ).json()
        print(
            f"[3/7] Baseline Held-Out Suite ({baseline_eval['total_cases']} scenarios): "
            f"score={baseline_eval['baseline_score']}% (active_rules={baseline_eval['active_guidance_count']})"
        )

        # Step 4: Chat interaction + explicit negative feedback
        from contextlib import nullcontext
        from unittest.mock import patch
        from backend.evaluation.response_evaluator import deterministic_response_generator

        def _run_chat(msg: str):
            ctx = (
                nullcontext()
                if args.live
                else _offline_chat_patches(deterministic_response_generator)
            )
            with ctx:
                return client.post(
                    "/chat",
                    json={
                        "user_id": user_id,
                        "session_id": session_id,
                        "message": msg,
                    },
                )

        # Step 4: Chat interactions + explicit negative feedback across recurring weaknesses
        feedback_cases = [
            (
                "Write a Dijkstra shortest path solution for a Codeforces contest.",
                "Wrong language for competitive programming contest; expected C++.",
            ),
            (
                "Explain how TCP and UDP differ.",
                "Included unrelated personal hobby references in a technical explanation.",
            ),
            (
                "Write a factorial function strictly in C++ only.",
                "Constraint violation: ignored requested C++ format constraint.",
            ),
        ]
        for msg, comment in feedback_cases:
            c_res = _run_chat(msg)
            assert c_res.status_code == 200, c_res.text
            f_res = client.post(
                "/feedback",
                json={
                    "interaction_id": c_res.json()["interaction_id"],
                    "rating": "negative",
                    "comment": comment,
                },
            )
            assert f_res.status_code == 200, f_res.text

        fb_list = client.get("/feedback?limit=10").json()["feedback"]
        print(f"[4/7] Recorded {len(fb_list)} negative feedback entries across recurring categories")

        # Step 5: Trigger feedback-driven optimization cycles (one per unaddressed cluster)
        accepted_count = 0
        for cycle_idx in range(3):
            opt_res = client.post("/learning/optimize", json={"limit": 10}).json()
            prop = opt_res.get("proposal") or {}
            if not prop:
                break
            val = prop.get("validation_results") or {}
            if prop.get("status") == "accepted":
                accepted_count += 1
            print(
                f"[5/7] Optimization cycle {cycle_idx + 1}: status={prop.get('status')}, "
                f"baseline={val.get('baseline_score')}%, candidate={val.get('candidate_score')}%, "
                f"delta={val.get('improvement'):+} pp, regression_rate={val.get('regression_rate', 0.0)}%"
            )
            print(f"      Rule: {prop.get('proposed_rule')}")

        # Step 6: Verify harmful/regressive proposal is rejected
        optimizer = SelfLearningOptimizer()
        bad_prop = optimizer.generate_proposal_from_feedback(
            candidate_override={
                "target_weakness": "Overfitting override test",
                "proposed_rule": "Always use Java for every coding and technical answer regardless of context.",
                "failure_category": "preference_conflict",
                "rationale": "Negative test expecting rejection due to regressions on Python/C++/REST tasks.",
            },
            use_live_llm=bool(args.live and is_gemini_configured()),
        )
        assert bad_prop is not None and bad_prop["status"] == "rejected", bad_prop
        print(
            f"[6/7] Harmful rule rejected: status={bad_prop['status']} | reason={bad_prop.get('rejection_reason')}"
        )

        # Step 7: Re-evaluate 60-scenario held-out suite & verify subsequent execution
        after_eval = client.post(
            "/evaluation/held-out",
            json={"use_llm_judge": bool(args.live and is_gemini_configured())},
        ).json()
        print(
            f"[7/7] Post-Learning Held-Out Suite ({after_eval['total_cases']} scenarios): "
            f"baseline={after_eval['baseline_score']}% -> after={after_eval['after_learning_score']}% "
            f"(+{after_eval['improvement']} pp, regression_rate={after_eval['regression_rate']}%)"
        )
        for cat, cstats in sorted(after_eval.get("category_breakdown", {}).items()):
            print(
                f"      - {cat:32s}: {cstats['baseline']:5.1f}% -> {cstats['after_learning']:5.1f}% "
                f"({cstats['difference']:+.2f} pp)"
            )

        follow_up = _run_chat("Provide a segment tree template for Codeforces.")
        assert follow_up.status_code == 200, follow_up.text
        follow_up = follow_up.json()
        session_history = client.get(f"/sessions/{user_id}/{session_id}").json()
        print(
            f"      Follow-up applied guidelines: {len(follow_up.get('applied_guidance', []))} | "
            f"Persisted session turns: {len(session_history.get('messages', []))}"
        )

    return 0


def _offline_chat_patches(gen_fn):
    from contextlib import ExitStack
    from unittest.mock import patch

    stack = ExitStack()
    stack.enter_context(patch("backend.main.is_gemini_configured", return_value=True))
    stack.enter_context(
        patch(
            "backend.main.run_agent",
            side_effect=lambda messages, memories=None, rag_chunks=None, guidance_rules=None: gen_fn(
                messages, memories=memories, rag_chunks=rag_chunks, guidance_rules=guidance_rules
            ),
        )
    )
    return stack


if __name__ == "__main__":
    raise SystemExit(main())
