import json
import sqlite3
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import jwt
import pytest
from fastapi.testclient import TestClient

from backend.auth.security import auth_service
from backend.config import get_jwt_audience, get_jwt_issuer, get_jwt_secret_key
from backend.db.database import DatabaseManager, LEGACY_QUARANTINE_USER_ID, db_manager, utc_now
from backend.learning.feedback_store import FeedbackStore
from backend.learning.learning_history import LearningHistoryStore
from backend.main import app, rate_limiter
from backend.memory.memory_store import load_memories, save_memory
from backend.rag.rag_pipeline import RAGPipeline

client = TestClient(app)


def _register_and_login(email: str, password: str = "StrongPass123!"):
    res = client.post("/auth/register", json={"email": email, "password": password})
    assert res.status_code == 201, res.text
    data = res.json()
    return {
        "user": data["user"],
        "user_id": data["user"]["user_id"],
        "token": data["access_token"],
        "headers": {"Authorization": f"Bearer {data['access_token']}"},
        "cookies": dict(res.cookies),
    }


# ─── 1. Authentication Lifecycle, Hashing, JWT Validation & Revocation ────────


def test_registration_login_me_and_account_enumeration_protection(monkeypatch):
    monkeypatch.setenv("AUTH_REQUIRED", "true")
    monkeypatch.setenv("JWT_SECRET_KEY", "test-jwt-secret-key-at-least-32-characters!")

    # Weak passwords & invalid emails rejected
    assert client.post("/auth/register", json={"email": "not-an-email", "password": "Password123"}).status_code == 400
    assert client.post("/auth/register", json={"email": "a@example.com", "password": "short1"}).status_code == 400
    assert client.post("/auth/register", json={"email": "a@example.com", "password": "alllettersonly"}).status_code == 400

    # Successful registration
    reg = client.post(
        "/auth/register",
        json={"email": "Alice@Example.com", "password": "AlicePassword123"},
    )
    assert reg.status_code == 201
    reg_body = reg.json()
    assert reg_body["access_token"]
    assert reg_body["token_type"] == "bearer"
    assert reg_body["user"]["email"] == "alice@example.com"
    assert "password" not in reg.text.lower()
    assert "argon2" not in reg.text.lower()
    assert "sla_refresh_token" in reg.cookies
    assert "sla_csrf_token" in reg.cookies

    # Duplicate email prevented (case-insensitive)
    dup = client.post(
        "/auth/register",
        json={"email": "alice@example.com", "password": "AnotherPassword123"},
    )
    assert dup.status_code == 409

    # Verify Argon2id password hash persisted (never plaintext)
    with db_manager.read_connection() as conn:
        row = conn.execute(
            "SELECT password_hash, is_legacy FROM users WHERE email = 'alice@example.com'"
        ).fetchone()
    assert row is not None
    assert row["is_legacy"] == 0
    assert row["password_hash"].startswith("$argon2id$")
    assert "AlicePassword123" not in row["password_hash"]

    # Wrong password vs non-existent email return identical generic 401 message (no enumeration)
    wrong_pw = client.post(
        "/auth/login",
        json={"email": "alice@example.com", "password": "WrongPassword999"},
    )
    unknown_user = client.post(
        "/auth/login",
        json={"email": "nobody@example.com", "password": "WrongPassword999"},
    )
    assert wrong_pw.status_code == 401
    assert unknown_user.status_code == 401
    assert wrong_pw.json()["detail"] == unknown_user.json()["detail"] == "Invalid email or password."

    # Successful login + GET /auth/me
    login_res = client.post(
        "/auth/login",
        json={"email": "alice@example.com", "password": "AlicePassword123"},
    )
    assert login_res.status_code == 200
    token = login_res.json()["access_token"]

    me_res = client.get("/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me_res.status_code == 200
    assert me_res.json()["email"] == "alice@example.com"
    assert me_res.json()["user_id"] == reg_body["user"]["user_id"]
    assert "password_hash" not in me_res.json()

    # Unauthenticated /auth/me rejected
    assert client.get("/auth/me").status_code == 401


def test_jwt_validation_rejects_expired_tampered_wrong_claims_and_revoked_tokens(monkeypatch):
    monkeypatch.setenv("AUTH_REQUIRED", "true")
    monkeypatch.setenv("JWT_SECRET_KEY", "test-jwt-secret-key-at-least-32-characters!")

    alice = _register_and_login("jwt_alice@example.com")
    uid = alice["user_id"]

    # 1. Expired JWT rejected
    expired_payload = {
        "sub": uid,
        "email": "jwt_alice@example.com",
        "iss": get_jwt_issuer(),
        "aud": get_jwt_audience(),
        "iat": int((datetime.now(timezone.utc) - timedelta(hours=2)).timestamp()),
        "exp": int((datetime.now(timezone.utc) - timedelta(hours=1)).timestamp()),
        "jti": "expired-jti-1",
        "type": "access",
    }
    expired_jwt = jwt.encode(expired_payload, get_jwt_secret_key(), algorithm="HS256")
    assert client.get("/auth/me", headers={"Authorization": f"Bearer {expired_jwt}"}).status_code == 401

    # 2. Wrong signature rejected
    wrong_sig_jwt = jwt.encode(
        {
            **expired_payload,
            "exp": int((datetime.now(timezone.utc) + timedelta(minutes=15)).timestamp()),
            "jti": "bad-sig-1",
        },
        "completely-different-secret-key-at-least-32-chars!",
        algorithm="HS256",
    )
    assert client.get("/auth/me", headers={"Authorization": f"Bearer {wrong_sig_jwt}"}).status_code == 401

    # 3. Wrong issuer / audience rejected
    wrong_iss_jwt = jwt.encode(
        {
            **expired_payload,
            "iss": "evil-issuer",
            "exp": int((datetime.now(timezone.utc) + timedelta(minutes=15)).timestamp()),
            "jti": "bad-iss-1",
        },
        get_jwt_secret_key(),
        algorithm="HS256",
    )
    assert client.get("/auth/me", headers={"Authorization": f"Bearer {wrong_iss_jwt}"}).status_code == 401

    # 4. Tampered JWT payload rejected
    parts = alice["token"].split(".")
    tampered_token = f"{parts[0]}.{parts[1][:-2]}aa.{parts[2]}"
    assert client.get("/auth/me", headers={"Authorization": f"Bearer {tampered_token}"}).status_code == 401

    # 5. Refresh rotation with CSRF check + reuse detection + logout revocation
    local_client = TestClient(app)
    login_res = local_client.post(
        "/auth/login",
        json={"email": "jwt_alice@example.com", "password": "StrongPass123!"},
    )
    assert login_res.status_code == 200
    access_1 = login_res.json()["access_token"]
    csrf_1 = login_res.cookies.get("sla_csrf_token")
    old_refresh = login_res.cookies.get("sla_refresh_token")
    assert csrf_1 and old_refresh

    # Refresh tokens stored ONLY hashed in DB
    with db_manager.read_connection() as conn:
        rt_rows = conn.execute("SELECT token_hash FROM refresh_tokens WHERE user_id = ?", (uid,)).fetchall()
    assert len(rt_rows) >= 1
    assert all(r["token_hash"] != old_refresh for r in rt_rows)

    # Cookie refresh without CSRF header fails with 403
    assert local_client.post("/auth/refresh").status_code == 403

    # Valid refresh rotates token and issues new access token
    ref_ok = local_client.post("/auth/refresh", headers={"X-CSRF-Token": csrf_1})
    assert ref_ok.status_code == 200
    access_2 = ref_ok.json()["access_token"]
    csrf_2 = ref_ok.cookies.get("sla_csrf_token")
    assert access_2 != access_1

    # Reuse of rotated old_refresh token revokes the whole family and fails (401)
    reuse_res = local_client.post("/auth/refresh", json={"refresh_token": old_refresh})
    assert reuse_res.status_code == 401
    assert local_client.post("/auth/refresh", headers={"X-CSRF-Token": csrf_2}).status_code == 401

    # Fresh login then logout invalidates BOTH refresh token and current access JWT jti
    login_2 = local_client.post(
        "/auth/login",
        json={"email": "jwt_alice@example.com", "password": "StrongPass123!"},
    )
    access_3 = login_2.json()["access_token"]
    csrf_3 = login_2.cookies.get("sla_csrf_token")
    refresh_3 = login_2.cookies.get("sla_refresh_token")

    out = local_client.post(
        "/auth/logout",
        headers={"Authorization": f"Bearer {access_3}", "X-CSRF-Token": csrf_3},
    )
    assert out.status_code == 200

    # Revoked access JWT cannot access /auth/me or protected routes
    assert local_client.get("/auth/me", headers={"Authorization": f"Bearer {access_3}"}).status_code == 401
    assert local_client.get("/documents", headers={"Authorization": f"Bearer {access_3}"}).status_code == 401
    # Revoked refresh token cannot mint new tokens
    assert local_client.post("/auth/refresh", json={"refresh_token": refresh_3}).status_code == 401


# ─── 2. Complete Cross-User Authorization & RAG Isolation ──────────────────────


def test_complete_cross_user_isolation_across_all_subsystems(tmp_path, monkeypatch):
    monkeypatch.setenv("AUTH_REQUIRED", "true")
    monkeypatch.setenv("JWT_SECRET_KEY", "multi-user-isolation-jwt-secret-key-32-chars!")
    rate_limiter.reset()

    user_a = _register_and_login("user_a@example.com")
    user_b = _register_and_login("user_b@example.com")
    uid_a, hdr_a = user_a["user_id"], user_a["headers"]
    uid_b, hdr_b = user_b["user_id"], user_b["headers"]
    assert uid_a != uid_b

    # --- A. Chat & User-ID Manipulation ---
    with patch("backend.main.is_gemini_configured", return_value=True), \
         patch("backend.main.extract_memory", return_value={
             "should_remember": True,
             "content": "User A secret project is Helios.",
             "type": "preference",
             "scope": "work",
             "importance": 0.9,
         }), \
         patch("backend.main.run_agent", return_value="Reply for User A"):
        # User A cannot spoof User B's user_id in /chat
        spoof_chat = client.post(
            "/chat",
            headers=hdr_a,
            json={"user_id": uid_b, "session_id": "s1", "message": "Spoof attempt"},
        )
        assert spoof_chat.status_code == 403

        # User A sends chat omitting user_id -> derived from JWT sub
        chat_a = client.post(
            "/chat",
            headers=hdr_a,
            json={"session_id": "priv_sess", "message": "Remember Helios"},
        )
        assert chat_a.status_code == 200
        iid_a = chat_a.json()["interaction_id"]

    with patch("backend.main.is_gemini_configured", return_value=True), \
         patch("backend.main.extract_memory", return_value={
             "should_remember": True,
             "content": "User B prefers Go.",
             "type": "preference",
             "scope": "coding",
             "importance": 0.9,
         }), \
         patch("backend.main.run_agent", return_value="Reply for User B"):
        chat_b = client.post(
            "/chat",
            headers=hdr_b,
            json={"session_id": "priv_sess", "message": "I use Go"},
        )
        assert chat_b.status_code == 200
        iid_b = chat_b.json()["interaction_id"]

    # --- B. Sessions Isolation ---
    assert client.get(f"/sessions/{uid_a}", headers=hdr_a).status_code == 200
    assert client.get(f"/sessions/{uid_b}", headers=hdr_a).status_code == 403
    assert client.get(f"/sessions/{uid_b}/priv_sess", headers=hdr_a).status_code == 403
    assert client.delete(f"/sessions/{uid_b}/priv_sess", headers=hdr_a).status_code == 403
    assert client.get(f"/sessions/{uid_b}/priv_sess", headers=hdr_b).json()["count"] == 2

    # --- C. Memories Isolation ---
    mems_a = client.get(f"/memories/{uid_a}", headers=hdr_a).json()["memories"]
    mems_b = client.get(f"/memories/{uid_b}", headers=hdr_b).json()["memories"]
    assert len(mems_a) == 1 and "Helios" in mems_a[0]["content"]
    assert len(mems_b) == 1 and "Go" in mems_b[0]["content"]
    assert client.get(f"/memories/{uid_b}", headers=hdr_a).status_code == 403
    assert client.delete(f"/memories/{uid_b}/{mems_b[0]['id']}", headers=hdr_a).status_code == 403
    assert len(load_memories(uid_b)) == 1

    # --- D. Feedback Isolation ---
    # User A cannot submit feedback for User B's interaction
    assert client.post(
        "/feedback",
        headers=hdr_a,
        json={"interaction_id": iid_b, "rating": "negative"},
    ).status_code == 403

    # User A submits negative feedback on own interaction
    fb_a = client.post(
        "/feedback",
        headers=hdr_a,
        json={
            "interaction_id": iid_a,
            "rating": "negative",
            "comment": "Wrong language for competitive programming contest; expected C++.",
        },
    )
    assert fb_a.status_code == 200

    # User B submits positive feedback on own interaction
    fb_b = client.post(
        "/feedback",
        headers=hdr_b,
        json={"interaction_id": iid_b, "rating": "positive", "comment": "Great Go answer"},
    )
    assert fb_b.status_code == 200

    list_a = client.get("/feedback", headers=hdr_a).json()
    list_b = client.get("/feedback", headers=hdr_b).json()
    assert list_a["total"] == 1 and list_a["feedback"][0]["user_id"] == uid_a
    assert list_b["total"] == 1 and list_b["feedback"][0]["user_id"] == uid_b

    # --- E. Learning History & Guidance Isolation ---
    opt_a = client.post("/learning/optimize", headers=hdr_a, json={"limit": 10})
    assert opt_a.status_code == 200
    assert opt_a.json()["proposal"]["status"] == "accepted"

    hist_a = client.get("/learning/history", headers=hdr_a).json()
    hist_b = client.get("/learning/history", headers=hdr_b).json()
    assert hist_a["statistics"]["accepted_proposals"] == 1
    assert len(hist_a["active_guidance"]) == 1
    assert hist_b["statistics"]["accepted_proposals"] == 0
    assert hist_b["active_guidance"] == []

    guid_a = client.get("/learning/guidance", headers=hdr_a).json()
    guid_b = client.get("/learning/guidance", headers=hdr_b).json()
    assert guid_a["total"] == 1
    assert guid_b["total"] == 0
    rule_a_id = guid_a["guidance"][0]["rule_id"]

    # User B cannot toggle User A's guidance rule via PATCH or POST
    assert client.patch(f"/learning/guidance/{rule_a_id}", headers=hdr_b, json={"is_active": False}).status_code == 404
    assert client.post(f"/learning/guidance/{rule_a_id}/deactivate", headers=hdr_b).status_code == 404
    assert client.post(f"/learning/guidance/{rule_a_id}/activate", headers=hdr_b).status_code == 404
    assert client.get("/learning/guidance", headers=hdr_a).json()["active_count"] == 1

    # --- F. RAG Document & Vector Retrieval Isolation ---
    dir_a = tmp_path / "docs_a"
    dir_b = tmp_path / "docs_b"
    dir_a.mkdir()
    dir_b.mkdir()
    # Same filename ("shared_name.txt") owned separately by User A and User B
    doc_a = dir_a / "shared_name.txt"
    doc_b = dir_b / "shared_name.txt"
    doc_a.write_text("User A confidential vault token is ALPHA-999.", encoding="utf-8")
    doc_b.write_text("User B confidential vault token is BETA-777.", encoding="utf-8")

    def _embed_side_effect(texts):
        return [[1.0 if "ALPHA" in t else 0.0, 1.0 if "BETA" in t else 0.0, 0.1] for t in texts]

    with patch("backend.rag.rag_pipeline.is_gemini_configured", return_value=True), \
         patch("backend.retrieval.embeddings.is_gemini_configured", return_value=True), \
         patch("backend.retrieval.embeddings.get_embeddings", side_effect=_embed_side_effect):
        assert client.post("/ingest", headers=hdr_a, json={"file_path": str(doc_a)}).json()["success"] is True
        assert client.post("/ingest", headers=hdr_b, json={"file_path": str(doc_b)}).json()["success"] is True

    # Document lists isolated
    docs_a = client.get("/documents", headers=hdr_a).json()
    docs_b = client.get("/documents", headers=hdr_b).json()
    assert docs_a["count"] == 1 and docs_a["documents"][0]["user_id"] == uid_a
    assert docs_b["count"] == 1 and docs_b["documents"][0]["user_id"] == uid_b

    # Direct RAGPipeline retrieval layer strictly filters chunks by user_id
    rag = RAGPipeline()
    with patch("backend.rag.rag_pipeline.is_gemini_configured", return_value=True), \
         patch("backend.retrieval.embeddings.get_embedding", return_value=[0.0, 1.0, 0.1]):
        # Even querying for BETA as User A NEVER returns User B's chunk!
        hits_a = rag.query("BETA-777 confidential vault", top_k=5, user_id=uid_a)
        assert all("BETA-777" not in h["text"] for h in hits_a)

        hits_b = rag.query("BETA-777 confidential vault", top_k=5, user_id=uid_b)
        assert len(hits_b) == 1 and "BETA-777" in hits_b[0]["text"]

    # Chat with RAG enabled never leaks User B's RAG chunks to User A
    captured_rag = {}

    def _capture_agent(*, messages, memories, rag_chunks, guidance_rules):
        captured_rag["chunks"] = rag_chunks
        return "Isolated RAG reply"

    with patch("backend.main.is_gemini_configured", return_value=True), \
         patch("backend.main.extract_memory", return_value={"should_remember": False}), \
         patch("backend.rag.rag_pipeline.is_gemini_configured", return_value=False), \
         patch("backend.main.run_agent", side_effect=_capture_agent):
        rag_chat_a = client.post(
            "/chat",
            headers=hdr_a,
            json={"message": "BETA-777 confidential vault", "use_rag": True, "use_memory": False},
        )
        assert rag_chat_a.status_code == 200
        assert all("BETA-777" not in c["text"] for c in captured_rag["chunks"])

    # User A deleting "shared_name.txt" deletes ONLY User A's doc, leaving User B's doc intact
    assert client.delete("/documents/shared_name.txt", headers=hdr_a).status_code == 200
    assert client.get("/documents", headers=hdr_a).json()["count"] == 0
    assert client.get("/documents", headers=hdr_b).json()["count"] == 1


# ─── 3. SQL Injection & Legacy Data Quarantine Migration Tests ────────────────


def test_sql_injection_attempts_safely_rejected_or_parameterized(monkeypatch):
    monkeypatch.setenv("AUTH_REQUIRED", "true")
    monkeypatch.setenv("JWT_SECRET_KEY", "sqli-test-jwt-secret-key-at-least-32-chars!")

    # SQL injection in login email fails safely with 401
    sqli_login = client.post(
        "/auth/login",
        json={"email": "' OR 1=1 --@example.com", "password": "Password123"},
    )
    assert sqli_login.status_code == 401

    user = _register_and_login("sqli_user@example.com")
    hdr = user["headers"]

    # SQL injection in user_id path rejected by identifier validator (400) or auth guard (403)
    bad_uid = client.get("/memories/' OR '1'='1", headers=hdr)
    assert bad_uid.status_code in (400, 403, 404)

    # SQL injection in filename rejected cleanly without touching DB
    bad_doc = client.delete("/documents/x' OR '1'='1", headers=hdr)
    assert bad_doc.status_code == 404

    # Parameterized feedback comment with SQL payload stores safely as literal text
    fb = client.post(
        "/feedback",
        headers=hdr,
        json={
            "query": "Explain SQL",
            "response": "Use parameterized queries.",
            "rating": "positive",
            "comment": "'; DROP TABLE users; --",
        },
    )
    assert fb.status_code == 200
    with db_manager.read_connection() as conn:
        assert conn.execute("SELECT COUNT(*) FROM users WHERE email = 'sqli_user@example.com'").fetchone()[0] == 1


def test_v4_to_v5_migration_quarantines_legacy_records_from_registered_users(tmp_path, monkeypatch):
    legacy_db = str(tmp_path / "legacy_v4.db")
    now = utc_now()
    conn = sqlite3.connect(legacy_db)
    conn.executescript(
        """
        CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
        CREATE TABLE users (user_id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE sessions (
            session_id TEXT NOT NULL, user_id TEXT NOT NULL, messages_json TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (user_id, session_id)
        );
        CREATE TABLE interactions (
            interaction_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, session_id TEXT NOT NULL,
            query TEXT NOT NULL, response TEXT NOT NULL, memories_used_json TEXT NOT NULL DEFAULT '[]',
            rag_chunks_used_json TEXT NOT NULL DEFAULT '[]', applied_guidance_json TEXT NOT NULL DEFAULT '[]',
            latency_ms INTEGER, created_at TEXT NOT NULL
        );
        CREATE TABLE memories (
            id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, content TEXT NOT NULL,
            content_lower TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'preference',
            scope TEXT NOT NULL DEFAULT 'general', importance REAL NOT NULL DEFAULT 0.5,
            confidence REAL NOT NULL DEFAULT 0.5, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            last_used_at TEXT, UNIQUE(user_id, content_lower)
        );
        CREATE TABLE feedback (
            feedback_id TEXT PRIMARY KEY, interaction_id TEXT UNIQUE, interaction_ref TEXT UNIQUE,
            user_id TEXT NOT NULL, session_id TEXT NOT NULL, query TEXT NOT NULL, response TEXT NOT NULL,
            rating TEXT NOT NULL, failure_category TEXT, comment TEXT NOT NULL DEFAULT '',
            memories_used_json TEXT NOT NULL DEFAULT '[]', rag_chunks_used_json TEXT NOT NULL DEFAULT '[]',
            applied_guidance_json TEXT NOT NULL DEFAULT '[]', metadata_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL
        );
        CREATE TABLE learning_proposals (
            proposal_id TEXT PRIMARY KEY, target_weakness TEXT NOT NULL, failure_category TEXT NOT NULL DEFAULT 'general_quality',
            proposed_rule TEXT NOT NULL, rationale TEXT NOT NULL, status TEXT NOT NULL,
            rejection_reason TEXT, feedback_ids_json TEXT NOT NULL DEFAULT '[]',
            validation_results_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
        );
        CREATE TABLE active_guidance (
            rule_id INTEGER PRIMARY KEY AUTOINCREMENT, proposal_id TEXT, rule_text TEXT NOT NULL UNIQUE,
            failure_category TEXT NOT NULL DEFAULT 'general_quality', is_active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        );
        CREATE TABLE evaluation_results (
            eval_id TEXT PRIMARY KEY, proposal_id TEXT, eval_type TEXT NOT NULL, evaluator_model TEXT NOT NULL,
            baseline_score REAL NOT NULL, candidate_score REAL NOT NULL, improvement_delta REAL NOT NULL,
            total_cases INTEGER NOT NULL, passed_cases INTEGER NOT NULL, failed_cases INTEGER NOT NULL,
            inconclusive INTEGER NOT NULL DEFAULT 0, details_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
        );
        CREATE TABLE documents (
            document_id TEXT PRIMARY KEY, filename TEXT NOT NULL UNIQUE, source_path TEXT NOT NULL,
            doc_type TEXT NOT NULL, content_hash TEXT NOT NULL, chunk_count INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        );
        CREATE TABLE document_chunks (
            id INTEGER PRIMARY KEY AUTOINCREMENT, document_id TEXT NOT NULL, chunk_id INTEGER NOT NULL,
            source TEXT NOT NULL, text TEXT NOT NULL, embedding_json TEXT NOT NULL DEFAULT '[]',
            embedding_model TEXT, created_at TEXT NOT NULL, UNIQUE(document_id, chunk_id)
        );
        """
    )
    conn.execute("INSERT INTO schema_migrations VALUES (1, 'initial_sqlite_schema', ?)", (now,))
    conn.execute("INSERT INTO schema_migrations VALUES (3, 'composite_user_session_pk', ?)", (now,))
    conn.execute("INSERT INTO schema_migrations VALUES (4, 'document_chunks_embedding_model', ?)", (now,))
    conn.execute("INSERT INTO users VALUES ('demo_user', ?, ?)", (now, now))
    conn.execute(
        "INSERT INTO documents VALUES ('legacy-doc-1', 'legacy_secret.txt', '/tmp/legacy_secret.txt', '.txt', 'h1', 1, ?)",
        (now,),
    )
    conn.execute(
        "INSERT INTO document_chunks (document_id, chunk_id, source, text, embedding_json, embedding_model, created_at) "
        "VALUES ('legacy-doc-1', 0, 'legacy_secret.txt', 'Legacy quarantined secret chunk', '[0.5, 0.5]', 'models/gemini-embedding-001', ?)",
        (now,),
    )
    conn.execute(
        "INSERT INTO learning_proposals VALUES ('legacy-prop-1', 'w', 'general_quality', 'Legacy rule', 'r', 'accepted', NULL, '[]', '{}', ?)",
        (now,),
    )
    conn.execute(
        "INSERT INTO active_guidance (proposal_id, rule_text, failure_category, is_active, created_at) "
        "VALUES ('legacy-prop-1', 'Legacy rule', 'general_quality', 1, ?)",
        (now,),
    )
    conn.commit()
    conn.close()

    monkeypatch.setenv("DB_PATH", legacy_db)
    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.setenv("JWT_SECRET_KEY", "migration-prod-jwt-secret-key-at-least-32-chars!")
    db_manager._initialized_paths.clear()
    db_manager.ensure_initialized(legacy_db)

    # All pre-existing rows preserved and quarantined under LEGACY_QUARANTINE_USER_ID
    with db_manager.read_connection() as check_conn:
        versions = [r["version"] for r in check_conn.execute("SELECT version FROM schema_migrations ORDER BY version").fetchall()]
        assert 5 in versions
        doc_row = check_conn.execute("SELECT user_id FROM documents WHERE document_id = 'legacy-doc-1'").fetchone()
        chunk_row = check_conn.execute("SELECT user_id FROM document_chunks WHERE document_id = 'legacy-doc-1'").fetchone()
        guid_row = check_conn.execute("SELECT user_id FROM active_guidance WHERE rule_text = 'Legacy rule'").fetchone()
        q_user = check_conn.execute("SELECT is_active, is_legacy FROM users WHERE user_id = ?", (LEGACY_QUARANTINE_USER_ID,)).fetchone()
        assert doc_row["user_id"] == LEGACY_QUARANTINE_USER_ID
        assert chunk_row["user_id"] == LEGACY_QUARANTINE_USER_ID
        assert guid_row["user_id"] == LEGACY_QUARANTINE_USER_ID
        assert q_user["is_active"] == 0 and q_user["is_legacy"] == 1

    # Newly registered user CANNOT access quarantined legacy documents, chunks, or guidance
    new_user = _register_and_login("fresh_prod_user@example.com")
    hdr = new_user["headers"]
    assert client.get("/documents", headers=hdr).json()["count"] == 0
    assert client.get("/learning/guidance", headers=hdr).json()["total"] == 0
    assert client.get("/learning/history", headers=hdr).json()["active_guidance"] == []
    assert RAGPipeline().query("Legacy quarantined secret", user_id=new_user["user_id"]) == []
