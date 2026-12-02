import os
import pytest


@pytest.fixture(autouse=True)
def isolated_storage(tmp_path, monkeypatch):
    """
    Isolate all JSON storage paths to a per-test temporary directory so
    automated tests never touch or pollute real user data or evaluation files.
    """
    monkeypatch.setenv("MEMORY_FILE", str(tmp_path / "memory.json"))
    monkeypatch.setenv("RAG_STORAGE_FILE", str(tmp_path / "rag_store.json"))
    monkeypatch.setenv("FEEDBACK_STORAGE_FILE", str(tmp_path / "feedback_store.json"))
    monkeypatch.setenv("INTERACTIONS_STORAGE_FILE", str(tmp_path / "interactions_store.json"))
    monkeypatch.setenv("LEARNING_HISTORY_FILE", str(tmp_path / "learning_history.json"))

    # Reset RAG in-memory store for each test
    from backend.main import rag, sessions
    rag.store = []
    sessions.clear()
