import pytest


@pytest.fixture(autouse=True)
def isolated_storage(tmp_path, monkeypatch):
    """
    Isolate SQLite DB_PATH, legacy env paths, and Gemini API configuration to a
    per-test temporary environment so automated tests remain deterministic and offline
    even when a real GEMINI_API_KEY is configured in .env.
    """
    db_file = tmp_path / "test_agent.db"
    monkeypatch.setenv("DB_PATH", str(db_file))
    monkeypatch.setenv("MEMORY_FILE", str(tmp_path / "memory.json"))
    monkeypatch.setenv("RAG_STORAGE_FILE", str(tmp_path / "rag_store.json"))
    monkeypatch.setenv("FEEDBACK_STORAGE_FILE", str(tmp_path / "feedback_store.json"))
    monkeypatch.setenv("INTERACTIONS_STORAGE_FILE", str(tmp_path / "interactions_store.json"))
    monkeypatch.setenv("LEARNING_HISTORY_FILE", str(tmp_path / "learning_history.json"))
    monkeypatch.setenv("GEMINI_API_KEY", "")
    monkeypatch.delenv("API_AUTH_TOKEN", raising=False)
    monkeypatch.delenv("INGEST_ALLOWED_DIR", raising=False)
    monkeypatch.delenv("JWT_SECRET_KEY", raising=False)
    monkeypatch.delenv("AUTH_REQUIRED", raising=False)
    monkeypatch.delenv("ENVIRONMENT", raising=False)

    import backend.config as backend_config
    from backend.db.database import db_manager
    from backend.config import reset_client_cache
    from backend.main import rate_limiter, sessions

    monkeypatch.setattr(backend_config, "GEMINI_API_KEY", "")
    db_manager._initialized_paths.clear()
    db_manager.ensure_initialized(str(db_file))
    reset_client_cache()
    rate_limiter.reset()
    sessions.clear()
