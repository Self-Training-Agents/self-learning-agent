import json
import os
import sqlite3
import zipfile
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from backend.config import get_trusted_proxies, validate_security_config
from backend.db.database import db_manager
from backend.main import app, rate_limiter
from backend.memory.memory_store import load_memories, save_memory

client = TestClient(app)


# ─── 1. P0: Protected GET Endpoints & Rate Limiting on /evaluation/retrieval ──


@pytest.mark.parametrize(
    "endpoint",
    [
        "/feedback",
        "/learning/history",
        "/learning/guidance",
        "/evaluation/retrieval",
    ],
)
def test_protected_get_endpoints_require_auth_when_token_configured(monkeypatch, endpoint):
    monkeypatch.setenv("API_AUTH_TOKEN", "strong-get-auth-token")

    # Missing credentials -> 401
    unauth = client.get(endpoint)
    assert unauth.status_code == 401
    assert "invalid" in unauth.json()["detail"].lower() or "missing" in unauth.json()["detail"].lower()

    # Wrong credentials -> 401
    wrong_bearer = client.get(endpoint, headers={"Authorization": "Bearer wrong-token"})
    assert wrong_bearer.status_code == 401

    wrong_key = client.get(endpoint, headers={"X-API-Key": "wrong-token"})
    assert wrong_key.status_code == 401

    # Valid Bearer -> 200
    ok_bearer = client.get(endpoint, headers={"Authorization": "Bearer strong-get-auth-token"})
    assert ok_bearer.status_code == 200

    # Valid X-API-Key -> 200
    ok_key = client.get(endpoint, headers={"X-API-Key": "strong-get-auth-token"})
    assert ok_key.status_code == 200


def test_evaluation_retrieval_rate_limiting_and_headers(monkeypatch):
    monkeypatch.setenv("API_AUTH_TOKEN", "rate-limit-token")
    monkeypatch.setenv("RATE_LIMIT_REQUESTS", "2")
    monkeypatch.setenv("RATE_LIMIT_WINDOW_SECONDS", "60")
    rate_limiter.reset()

    headers = {"Authorization": "Bearer rate-limit-token"}
    r1 = client.get("/evaluation/retrieval", headers=headers)
    assert r1.status_code == 200
    assert r1.headers.get("X-RateLimit-Limit") == "2"
    assert r1.headers.get("X-RateLimit-Remaining") == "1"
    assert int(r1.headers.get("X-RateLimit-Reset", "0")) >= 1

    r2 = client.get("/evaluation/retrieval", headers=headers)
    assert r2.status_code == 200
    assert r2.headers.get("X-RateLimit-Remaining") == "0"

    r3 = client.get("/evaluation/retrieval", headers=headers)
    assert r3.status_code == 429
    assert int(r3.headers.get("Retry-After", "0")) >= 1
    assert r3.headers.get("X-RateLimit-Limit") == "2"
    assert r3.headers.get("X-RateLimit-Remaining") == "0"
    rate_limiter.reset()


# ─── 2. P0: Production Fail-Closed Authentication ──────────────────────────────


def test_production_startup_fails_closed_without_jwt_secret(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.delenv("JWT_SECRET_KEY", raising=False)

    with pytest.raises(RuntimeError, match="JWT_SECRET_KEY"):
        validate_security_config()

    # Placeholder or short JWT secrets must also fail closed in production
    monkeypatch.setenv("JWT_SECRET_KEY", "your_jwt_secret_key_here")
    with pytest.raises(RuntimeError, match="JWT_SECRET_KEY"):
        validate_security_config()

    monkeypatch.setenv("JWT_SECRET_KEY", "too-short")
    with pytest.raises(RuntimeError, match="JWT_SECRET_KEY"):
        validate_security_config()

    # TestClient context manager triggers FastAPI lifespan startup check
    monkeypatch.delenv("JWT_SECRET_KEY", raising=False)
    with pytest.raises(RuntimeError, match="JWT_SECRET_KEY"):
        with TestClient(app):
            pass

    # Unauthenticated requests fail closed (401) in production
    res = client.get("/learning/history")
    assert res.status_code == 401


def test_staging_requires_jwt_secret_and_development_remains_accessible(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "staging")
    monkeypatch.delenv("JWT_SECRET_KEY", raising=False)
    with pytest.raises(RuntimeError, match="JWT_SECRET_KEY"):
        validate_security_config()

    # With a strong JWT secret, production startup & JWT-authenticated requests succeed
    jwt_secret = "production-jwt-signing-secret-at-least-32-chars!"
    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.setenv("JWT_SECRET_KEY", jwt_secret)
    monkeypatch.setenv("API_AUTH_TOKEN", "legacy-shared-token-must-not-work-in-prod")
    validate_security_config()

    with TestClient(app) as prod_client:
        unauth = prod_client.get("/feedback")
        assert unauth.status_code == 401

        # Shared API_AUTH_TOKEN must NOT be accepted in production
        legacy_attempt = prod_client.get(
            "/feedback",
            headers={"Authorization": "Bearer legacy-shared-token-must-not-work-in-prod"},
        )
        assert legacy_attempt.status_code == 401

        reg = prod_client.post(
            "/auth/register",
            json={"email": "prod_user@example.com", "password": "ProdPassword123"},
        )
        assert reg.status_code == 201
        token = reg.json()["access_token"]
        assert jwt_secret not in reg.text

        ok = prod_client.get("/feedback", headers={"Authorization": f"Bearer {token}"})
        assert ok.status_code == 200

    # Development retains local open demo behavior when AUTH_REQUIRED/API_AUTH_TOKEN are unset
    monkeypatch.setenv("ENVIRONMENT", "development")
    monkeypatch.delenv("API_AUTH_TOKEN", raising=False)
    monkeypatch.delenv("JWT_SECRET_KEY", raising=False)
    validate_security_config()
    assert client.get("/learning/guidance").status_code == 200


# ─── 3. P0: Per-User Isolation & Interaction Ownership Guard ───────────────────


def test_feedback_interaction_ownership_prevents_cross_user_tampering():
    with patch("backend.main.is_gemini_configured", return_value=True), \
         patch("backend.main.extract_memory", return_value={"should_remember": False}), \
         patch("backend.main.run_agent", return_value="Alice-only answer"):
        chat_res = client.post("/chat", json={
            "user_id": "alice_owner",
            "session_id": "alice_sess",
            "message": "Private Alice question",
        })
    assert chat_res.status_code == 200
    alice_iid = chat_res.json()["interaction_id"]

    # Bob cannot submit feedback claiming Alice's interaction_id under Bob's user_id
    spoof_user = client.post("/feedback", json={
        "interaction_id": alice_iid,
        "user_id": "bob_attacker",
        "rating": "negative",
    })
    assert spoof_user.status_code == 403

    # Bob cannot submit feedback under a mismatched session_id either
    spoof_sess = client.post("/feedback", json={
        "interaction_id": alice_iid,
        "session_id": "other_session",
        "rating": "negative",
    })
    assert spoof_sess.status_code == 403

    # Omitting user_id/session_id derives ownership from the persisted interaction
    valid_fb = client.post("/feedback", json={
        "interaction_id": alice_iid,
        "rating": "positive",
    })
    assert valid_fb.status_code == 200
    all_fb = client.get("/feedback").json()["feedback"]
    assert len(all_fb) == 1
    assert all_fb[0]["user_id"] == "alice_owner"
    assert all_fb[0]["session_id"] == "alice_sess"


def test_cross_user_memory_and_session_isolation():
    save_memory("user_alpha", {
        "content": "Alpha secret token design note",
        "type": "preference",
        "scope": "general",
        "importance": 0.9,
    })
    save_memory("user_beta", {
        "content": "Beta unrelated note",
        "type": "preference",
        "scope": "general",
        "importance": 0.9,
    })

    alpha_mems = client.get("/memories/user_alpha").json()["memories"]
    beta_mems = client.get("/memories/user_beta").json()["memories"]
    assert len(alpha_mems) == 1
    assert len(beta_mems) == 1
    assert alpha_mems[0]["content"] != beta_mems[0]["content"]

    # Deleting alpha's memory ID using beta's user_id must not delete alpha's memory
    alpha_id = alpha_mems[0]["id"]
    cross_del = client.delete(f"/memories/user_beta/{alpha_id}")
    assert cross_del.status_code == 404
    assert len(load_memories("user_alpha")) == 1


# ─── 4. P1: Document Ingestion Security ───────────────────────────────────────


def test_ingest_requires_allowed_dir_in_production_and_blocks_symlinks_and_traversal(tmp_path, monkeypatch):
    allowed_dir = tmp_path / "allowed_docs"
    allowed_dir.mkdir()
    outside_dir = tmp_path / "outside"
    outside_dir.mkdir()
    outside_file = outside_dir / "secret.txt"
    outside_file.write_text("Sensitive host file", encoding="utf-8")

    # 1. Production mode without INGEST_ALLOWED_DIR fails closed (403)
    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.setenv("JWT_SECRET_KEY", "ingest-prod-jwt-secret-key-32-chars-minimum!")
    monkeypatch.delenv("INGEST_ALLOWED_DIR", raising=False)
    reg = client.post(
        "/auth/register",
        json={"email": "ingest_prod@example.com", "password": "IngestPassword123"},
    )
    assert reg.status_code == 201
    headers = {"Authorization": f"Bearer {reg.json()['access_token']}"}

    valid_inside = allowed_dir / "policy.txt"
    valid_inside.write_text("Safe RAG policy text.", encoding="utf-8")

    no_dir_res = client.post("/ingest", headers=headers, json={"file_path": str(valid_inside)})
    assert no_dir_res.status_code == 403

    # 2. Configure INGEST_ALLOWED_DIR -> traversal & symlinks escaping dir are rejected
    monkeypatch.setenv("INGEST_ALLOWED_DIR", str(allowed_dir))

    traversal_res = client.post(
        "/ingest",
        headers=headers,
        json={"file_path": str(allowed_dir / ".." / "outside" / "secret.txt")},
    )
    assert traversal_res.status_code == 403

    symlink_path = allowed_dir / "escape.txt"
    os.symlink(outside_file, symlink_path)
    symlink_res = client.post("/ingest", headers=headers, json={"file_path": str(symlink_path)})
    assert symlink_res.status_code == 403

    # Null byte rejected
    null_res = client.post("/ingest", headers=headers, json={"file_path": f"{valid_inside}\x00.txt"})
    assert null_res.status_code == 400

    # Oversized file rejected
    monkeypatch.setattr("backend.rag.rag_pipeline.MAX_INGEST_BYTES", 10)
    oversized = allowed_dir / "large.txt"
    oversized.write_text("This content exceeds ten bytes.", encoding="utf-8")
    size_res = client.post("/ingest", headers=headers, json={"file_path": str(oversized)})
    assert size_res.status_code == 400
    monkeypatch.setattr("backend.rag.rag_pipeline.MAX_INGEST_BYTES", 10 * 1024 * 1024)

    # Valid .txt and .docx inside allowed_dir succeed without overwriting filesystem files
    docx_file = allowed_dir / "guide.docx"
    with zipfile.ZipFile(docx_file, "w") as zf:
        zf.writestr(
            "word/document.xml",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            "<w:body><w:p><w:r><w:t>Allowed directory DOCX content.</w:t></w:r></w:p></w:body>"
            "</w:document>",
        )

    with patch("backend.rag.rag_pipeline.is_gemini_configured", return_value=True), \
         patch("backend.retrieval.embeddings.is_gemini_configured", return_value=True), \
         patch("backend.retrieval.embeddings.get_embeddings", side_effect=lambda texts: [[0.5, 0.5, 0.0] for _ in texts]):
        ok_txt = client.post("/ingest", headers=headers, json={"file_path": str(valid_inside)})
        ok_docx = client.post("/ingest", headers=headers, json={"file_path": str(docx_file)})
    assert ok_txt.status_code == 200 and ok_txt.json()["success"] is True
    assert ok_docx.status_code == 200 and ok_docx.json()["success"] is True
    assert valid_inside.read_text(encoding="utf-8") == "Safe RAG policy text."


# ─── 5. P1: Rate Limiter Proxy Spoofing Protection ────────────────────────────


def test_rate_limiter_ignores_spoofed_xff_unless_peer_is_trusted_proxy(monkeypatch):
    monkeypatch.setenv("RATE_LIMIT_REQUESTS", "2")
    monkeypatch.setenv("RATE_LIMIT_WINDOW_SECONDS", "60")
    monkeypatch.delenv("TRUSTED_PROXIES", raising=False)
    rate_limiter.reset()

    # TestClient peer host is "testclient" (not in TRUSTED_PROXIES).
    # Varying X-Forwarded-For must NOT bypass rate limiting.
    for fake_ip in ("198.51.100.1", "198.51.100.2"):
        r = client.get("/evaluation/retrieval", headers={"X-Forwarded-For": fake_ip})
        assert r.status_code == 200

    blocked = client.get("/evaluation/retrieval", headers={"X-Forwarded-For": "198.51.100.3"})
    assert blocked.status_code == 429
    assert "Retry-After" in blocked.headers
    rate_limiter.reset()

    # Now configure a trusted proxy CIDR and simulate peer IP = 10.0.0.5
    monkeypatch.setenv("TRUSTED_PROXIES", "10.0.0.0/8, invalid_cidr")
    proxies = get_trusted_proxies()
    assert len(proxies) == 1

    with patch("backend.main.get_client_ip", wraps=None) as _:
        pass

    from starlette.requests import Request as StarletteRequest
    from backend.main import get_client_ip

    scope = {
        "type": "http",
        "method": "GET",
        "path": "/evaluation/retrieval",
        "client": ("10.0.0.5", 12345),
        "headers": [
            (b"x-forwarded-for", b"203.0.113.9, 10.0.0.2"),
        ],
    }
    req = StarletteRequest(scope)
    assert get_client_ip(req) == "203.0.113.9"

    # Untrusted direct peer cannot spoof XFF
    untrusted_scope = {
        "type": "http",
        "method": "GET",
        "path": "/evaluation/retrieval",
        "client": ("192.0.2.50", 12345),
        "headers": [
            (b"x-forwarded-for", b"203.0.113.99"),
        ],
    }
    assert get_client_ip(StarletteRequest(untrusted_scope)) == "192.0.2.50"
    rate_limiter.reset()


# ─── 6. P1: Database Backup Integrity Verification ────────────────────────────


def test_restore_from_backup_rejects_corrupt_backup(tmp_path):
    save_memory("db_safe_user", {
        "content": "Preserve intact data",
        "type": "preference",
        "scope": "general",
        "importance": 0.9,
    })
    assert db_manager.verify_integrity() is True

    corrupt_backup = tmp_path / "corrupt_backup.db"
    corrupt_backup.write_bytes(b"corrupted-not-sqlite-data")

    with pytest.raises(ValueError, match="integrity check"):
        db_manager.restore_from_backup(str(corrupt_backup))

    # Original data remains intact
    mems = load_memories("db_safe_user")
    assert len(mems) == 1
    assert mems[0]["content"] == "Preserve intact data"
