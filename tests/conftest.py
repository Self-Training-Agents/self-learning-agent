import pytest


@pytest.fixture(autouse=True)
def isolated_storage(tmp_path, monkeypatch):
    """
    Isolate SQLite DB_PATH and legacy env paths to a per-test temporary directory
    so automated tests never touch or pollute real user data or evaluation datasets.
    """
    db_file = tmp_path / "test_agent.db"
    monkeypatch.setenv("DB_PATH", str(db_file))
    monkeypatch.setenv("MEMORY_FILE", str(tmp_path / "memory.json"))
    monkeypatch.setenv("RAG_STORAGE_FILE", str(tmp_path / "rag_store.json"))
    monkeypatch.setenv("FEEDBACK_STORAGE_FILE", str(tmp_path / "feedback_store.json"))
    monkeypatch.setenv("INTERACTIONS_STORAGE_FILE", str(tmp_path / "interactions_store.json"))
    monkeypatch.setenv("LEARNING_HISTORY_FILE", str(tmp_path / "learning_history.json"))
    monkeypatch.delenv("API_AUTH_TOKEN", raising=False)
    monkeypatch.delenv("INGEST_ALLOWED_DIR", raising=False)

    from backend.db.database import db_manager
    from backend.config import reset_client_cache
    from backend.main import rate_limiter, sessions

    db_manager._initialized_paths.clear()
    db_manager.ensure_initialized(str(db_file))
    reset_client_cache()
    rate_limiter.reset()
    sessions.clear()
