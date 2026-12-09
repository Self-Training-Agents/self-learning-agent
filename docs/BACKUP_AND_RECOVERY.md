# SQLite Backup & Recovery Procedure

The Self-Learning Personal AI Agent persists sessions, user memories, interactions, feedback, learning proposals, active guidance, evaluation runs, and RAG document chunks in SQLite (`DB_PATH`, defaulting to `data/agent.db`) using **WAL (Write-Ahead Logging)** mode (`PRAGMA journal_mode = WAL;`), `PRAGMA foreign_keys = ON;`, and `BEGIN IMMEDIATE` transactions.

> [!IMPORTANT]
> Never copy a live WAL-mode SQLite file using plain `cp` while the server is running, as uncommitted WAL frames (`-wal` / `-shm`) may be missed or leave the copy inconsistent. Always use SQLite's online backup API via `DatabaseManager.create_backup()`.

## 1. Creating an Online Consistent Backup

Run from the repository root (safe while the FastAPI backend is running):

```bash
python -c "
from backend.db.database import db_manager
path = db_manager.create_backup('data/backups/agent_backup.db')
assert db_manager.verify_integrity(path), 'Backup integrity check failed!'
print('Verified backup created at:', path)
"
```

What this does:
1. Ensures schema migrations (`v1`–`v4`) are initialized.
2. Acquires `DatabaseManager._lock` and uses `sqlite3.Connection.backup()` to snapshot committed state including WAL frames atomically.
3. Runs `PRAGMA integrity_check;` on the backup artifact.

## 2. Verifying an Existing Backup

```bash
python -c "
from backend.db.database import db_manager
ok = db_manager.verify_integrity('data/backups/agent_backup.db')
print('Integrity OK:', ok)
raise SystemExit(0 if ok else 1)
"
```

## 3. Restoring from Backup

1. **Stop the application server** gracefully (`SIGTERM`) so no active writes occur during restoration.
2. **Preserve a pre-restore copy** of the current database (if readable) before overwriting.
3. **Run `restore_from_backup()`**, which verifies `PRAGMA integrity_check` on the backup file *before* touching the target database:

```bash
python -c "
from backend.db.database import db_manager
restored = db_manager.restore_from_backup('data/backups/agent_backup.db')
assert db_manager.verify_integrity(restored), 'Restored DB integrity check failed!'
print('Database restored and verified at:', restored)
"
```

4. **Restart the application server** and verify `GET /health` reports `{"status": "healthy", "database": "connected"}`.

## 4. Re-Embedding Stale RAG Vectors After Upgrade

If restoring a pre-v4 backup or upgrading from `models/text-embedding-004` to `models/gemini-embedding-001`, run the non-destructive re-embedding helper once `GEMINI_API_KEY` is configured:

```bash
python -c "
from backend.rag.rag_pipeline import RAGPipeline
summary = RAGPipeline().reembed_stale_documents()
print(summary)
"
```

Incompatible legacy chunks are never mixed into cosine similarity scoring with active model vectors, and `reembed_stale_documents()` only updates SQLite inside a single atomic transaction after all new embeddings succeed.
