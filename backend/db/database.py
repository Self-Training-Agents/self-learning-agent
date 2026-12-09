import logging
import os
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Iterator, Optional

logger = logging.getLogger("self_learning_agent.db")

DEFAULT_DB_PATH = "data/agent.db"
LEGACY_QUARANTINE_USER_ID = "__legacy_unowned__"

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
    user_id TEXT PRIMARY KEY,
    email TEXT,
    password_hash TEXT,
    is_legacy INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    role TEXT NOT NULL DEFAULT 'user',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
    token_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    family_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    replaced_by TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS revoked_tokens (
    jti TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS sessions (
    session_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    messages_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, session_id),
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS interactions (
    interaction_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    query TEXT NOT NULL,
    response TEXT NOT NULL,
    memories_used_json TEXT NOT NULL DEFAULT '[]',
    rag_chunks_used_json TEXT NOT NULL DEFAULT '[]',
    applied_guidance_json TEXT NOT NULL DEFAULT '[]',
    latency_ms INTEGER,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
    FOREIGN KEY (user_id, session_id) REFERENCES sessions(user_id, session_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS memories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    content TEXT NOT NULL,
    content_lower TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'preference',
    scope TEXT NOT NULL DEFAULT 'general',
    importance REAL NOT NULL DEFAULT 0.5,
    confidence REAL NOT NULL DEFAULT 0.5,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_used_at TEXT,
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
    UNIQUE(user_id, content_lower)
);

CREATE TABLE IF NOT EXISTS feedback (
    feedback_id TEXT PRIMARY KEY,
    interaction_id TEXT UNIQUE,
    interaction_ref TEXT UNIQUE,
    user_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    query TEXT NOT NULL,
    response TEXT NOT NULL,
    rating TEXT NOT NULL CHECK(rating IN ('positive', 'negative', 'neutral')),
    failure_category TEXT,
    comment TEXT NOT NULL DEFAULT '',
    memories_used_json TEXT NOT NULL DEFAULT '[]',
    rag_chunks_used_json TEXT NOT NULL DEFAULT '[]',
    applied_guidance_json TEXT NOT NULL DEFAULT '[]',
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    FOREIGN KEY (interaction_id) REFERENCES interactions(interaction_id) ON DELETE SET NULL,
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS learning_proposals (
    proposal_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL DEFAULT 'demo_user',
    target_weakness TEXT NOT NULL,
    failure_category TEXT NOT NULL DEFAULT 'general_quality',
    proposed_rule TEXT NOT NULL,
    rationale TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('accepted', 'rejected', 'inconclusive')),
    rejection_reason TEXT,
    feedback_ids_json TEXT NOT NULL DEFAULT '[]',
    validation_results_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS active_guidance (
    rule_id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL DEFAULT 'demo_user',
    proposal_id TEXT,
    rule_text TEXT NOT NULL,
    failure_category TEXT NOT NULL DEFAULT 'general_quality',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    FOREIGN KEY (proposal_id) REFERENCES learning_proposals(proposal_id) ON DELETE SET NULL,
    UNIQUE(user_id, rule_text)
);

CREATE TABLE IF NOT EXISTS evaluation_results (
    eval_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL DEFAULT 'demo_user',
    proposal_id TEXT,
    eval_type TEXT NOT NULL,
    evaluator_model TEXT NOT NULL,
    baseline_score REAL NOT NULL,
    candidate_score REAL NOT NULL,
    improvement_delta REAL NOT NULL,
    total_cases INTEGER NOT NULL,
    passed_cases INTEGER NOT NULL,
    failed_cases INTEGER NOT NULL,
    inconclusive INTEGER NOT NULL DEFAULT 0,
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    FOREIGN KEY (proposal_id) REFERENCES learning_proposals(proposal_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS documents (
    document_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL DEFAULT 'demo_user',
    filename TEXT NOT NULL,
    source_path TEXT NOT NULL,
    doc_type TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    chunk_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    UNIQUE(user_id, filename)
);

CREATE TABLE IF NOT EXISTS document_chunks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id TEXT NOT NULL,
    user_id TEXT NOT NULL DEFAULT 'demo_user',
    chunk_id INTEGER NOT NULL,
    source TEXT NOT NULL,
    text TEXT NOT NULL,
    embedding_json TEXT NOT NULL DEFAULT '[]',
    embedding_model TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (document_id) REFERENCES documents(document_id) ON DELETE CASCADE,
    UNIQUE(document_id, chunk_id)
);

CREATE INDEX IF NOT EXISTS idx_memories_user_id ON memories(user_id);
CREATE INDEX IF NOT EXISTS idx_memories_type_scope ON memories(user_id, type, scope);
CREATE INDEX IF NOT EXISTS idx_sessions_user_updated ON sessions(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_interactions_user_session ON interactions(user_id, session_id);
CREATE INDEX IF NOT EXISTS idx_feedback_rating ON feedback(rating);
CREATE INDEX IF NOT EXISTS idx_feedback_user_id ON feedback(user_id);
CREATE INDEX IF NOT EXISTS idx_proposals_status ON learning_proposals(status);
CREATE INDEX IF NOT EXISTS idx_eval_proposal ON evaluation_results(proposal_id);
CREATE INDEX IF NOT EXISTS idx_chunks_document ON document_chunks(document_id);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_hash ON refresh_tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_revoked_tokens_expires ON revoked_tokens(expires_at);
"""


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def resolve_db_path(explicit_path: Optional[str] = None) -> str:
    """Resolve SQLite path dynamically to support per-test isolation and configuration."""
    if explicit_path:
        return explicit_path
    env_db = os.getenv("DB_PATH")
    if env_db:
        return env_db
    db_url = os.getenv("DATABASE_URL", "")
    if db_url.startswith("sqlite:///"):
        return db_url.replace("sqlite:///", "", 1)
    return DEFAULT_DB_PATH


class DatabaseManager:
    """
    Thread-safe SQLite database manager with WAL mode, foreign keys,
    atomic transactions, and schema initialization.
    """

    def __init__(self, db_path: Optional[str] = None):
        self._explicit_path = db_path
        self._lock = threading.RLock()
        self._initialized_paths: set[str] = set()

    @property
    def db_path(self) -> str:
        return resolve_db_path(self._explicit_path)

    def _connect(self, path: str) -> sqlite3.Connection:
        dir_name = os.path.dirname(path)
        if dir_name:
            os.makedirs(dir_name, exist_ok=True)
        conn = sqlite3.connect(path, timeout=30.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.execute("PRAGMA busy_timeout = 30000;")
        return conn

    def ensure_initialized(self, path: Optional[str] = None) -> None:
        target = path or self.db_path
        with self._lock:
            if target in self._initialized_paths and os.path.exists(target):
                return
            conn = self._connect(target)
            try:
                conn.executescript(_SCHEMA_SQL)
                cur = conn.execute("SELECT COUNT(*) FROM schema_migrations WHERE version = 1")
                if cur.fetchone()[0] == 0:
                    conn.execute(
                        "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
                        (1, "initial_sqlite_schema", utc_now()),
                    )
                self._migrate_composite_session_pk_if_needed(conn)
                self._ensure_document_chunks_embedding_model_column(conn)
                self._migrate_multi_user_auth_v5(conn)
                conn.commit()
                self._initialized_paths.add(target)
            finally:
                conn.close()

    def _migrate_multi_user_auth_v5(self, conn: sqlite3.Connection) -> None:
        """
        Migration v5: Add genuine multi-user authentication columns, token tables,
        and per-user ownership isolation across documents, document_chunks,
        learning_proposals, active_guidance, and evaluation_results.
        Pre-existing unowned rows are quarantined under LEGACY_QUARANTINE_USER_ID.
        """
        now = utc_now()
        user_cols = {row["name"] for row in conn.execute("PRAGMA table_info(users)").fetchall()}
        if "email" not in user_cols:
            conn.execute("ALTER TABLE users ADD COLUMN email TEXT")
        if "password_hash" not in user_cols:
            conn.execute("ALTER TABLE users ADD COLUMN password_hash TEXT")
        if "is_legacy" not in user_cols:
            conn.execute("ALTER TABLE users ADD COLUMN is_legacy INTEGER NOT NULL DEFAULT 0")
            conn.execute("UPDATE users SET is_legacy = 1 WHERE password_hash IS NULL")
        if "is_active" not in user_cols:
            conn.execute("ALTER TABLE users ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1")
        if "role" not in user_cols:
            conn.execute("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'")
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique ON users(email) WHERE email IS NOT NULL"
        )

        # Ensure quarantined sentinel account exists and cannot log in
        conn.execute(
            """
            INSERT INTO users (user_id, email, password_hash, is_legacy, is_active, role, created_at, updated_at)
            VALUES (?, NULL, NULL, 1, 0, 'legacy', ?, ?)
            ON CONFLICT(user_id) DO NOTHING
            """,
            (LEGACY_QUARANTINE_USER_ID, now, now),
        )

        # Ensure token tables exist on upgraded DBs
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS refresh_tokens (
                token_id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                token_hash TEXT NOT NULL UNIQUE,
                family_id TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                revoked_at TEXT,
                replaced_by TEXT,
                created_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id);
            CREATE INDEX IF NOT EXISTS idx_refresh_tokens_hash ON refresh_tokens(token_hash);
            CREATE TABLE IF NOT EXISTS revoked_tokens (
                jti TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                revoked_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_revoked_tokens_expires ON revoked_tokens(expires_at);
            """
        )

        # Add user_id to learning_proposals & evaluation_results (quarantining pre-existing rows)
        prop_cols = {row["name"] for row in conn.execute("PRAGMA table_info(learning_proposals)").fetchall()}
        if "user_id" not in prop_cols:
            conn.execute(
                f"ALTER TABLE learning_proposals ADD COLUMN user_id TEXT NOT NULL DEFAULT '{LEGACY_QUARANTINE_USER_ID}'"
            )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_proposals_user_status ON learning_proposals(user_id, status)"
        )

        eval_cols = {row["name"] for row in conn.execute("PRAGMA table_info(evaluation_results)").fetchall()}
        if "user_id" not in eval_cols:
            conn.execute(
                f"ALTER TABLE evaluation_results ADD COLUMN user_id TEXT NOT NULL DEFAULT '{LEGACY_QUARANTINE_USER_ID}'"
            )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_eval_user ON evaluation_results(user_id)"
        )

        # Rebuild active_guidance if upgrading from global UNIQUE(rule_text) -> UNIQUE(user_id, rule_text)
        guid_cols = {row["name"] for row in conn.execute("PRAGMA table_info(active_guidance)").fetchall()}
        if "user_id" not in guid_cols:
            conn.execute("PRAGMA foreign_keys = OFF;")
            try:
                conn.execute(
                    f"""
                    CREATE TABLE active_guidance_v5 (
                        rule_id INTEGER PRIMARY KEY AUTOINCREMENT,
                        user_id TEXT NOT NULL DEFAULT '{LEGACY_QUARANTINE_USER_ID}',
                        proposal_id TEXT,
                        rule_text TEXT NOT NULL,
                        failure_category TEXT NOT NULL DEFAULT 'general_quality',
                        is_active INTEGER NOT NULL DEFAULT 1,
                        created_at TEXT NOT NULL,
                        FOREIGN KEY (proposal_id) REFERENCES learning_proposals(proposal_id) ON DELETE SET NULL,
                        UNIQUE(user_id, rule_text)
                    )
                    """
                )
                conn.execute(
                    """
                    INSERT INTO active_guidance_v5 (
                        rule_id, user_id, proposal_id, rule_text, failure_category, is_active, created_at
                    )
                    SELECT rule_id, ?, proposal_id, rule_text, failure_category, is_active, created_at
                    FROM active_guidance
                    """,
                    (LEGACY_QUARANTINE_USER_ID,),
                )
                conn.execute("DROP TABLE active_guidance")
                conn.execute("ALTER TABLE active_guidance_v5 RENAME TO active_guidance")
            finally:
                conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_guidance_user_active ON active_guidance(user_id, is_active)"
        )

        # Rebuild documents & document_chunks if upgrading from global UNIQUE(filename) -> UNIQUE(user_id, filename)
        doc_cols = {row["name"] for row in conn.execute("PRAGMA table_info(documents)").fetchall()}
        chunk_cols = {row["name"] for row in conn.execute("PRAGMA table_info(document_chunks)").fetchall()}
        if "user_id" not in doc_cols or "user_id" not in chunk_cols:
            conn.execute("PRAGMA foreign_keys = OFF;")
            try:
                if "user_id" not in doc_cols:
                    conn.execute(
                        f"""
                        CREATE TABLE documents_v5 (
                            document_id TEXT PRIMARY KEY,
                            user_id TEXT NOT NULL DEFAULT '{LEGACY_QUARANTINE_USER_ID}',
                            filename TEXT NOT NULL,
                            source_path TEXT NOT NULL,
                            doc_type TEXT NOT NULL,
                            content_hash TEXT NOT NULL,
                            chunk_count INTEGER NOT NULL DEFAULT 0,
                            created_at TEXT NOT NULL,
                            UNIQUE(user_id, filename)
                        )
                        """
                    )
                    conn.execute(
                        """
                        INSERT INTO documents_v5 (
                            document_id, user_id, filename, source_path, doc_type, content_hash, chunk_count, created_at
                        )
                        SELECT document_id, ?, filename, source_path, doc_type, content_hash, chunk_count, created_at
                        FROM documents
                        """,
                        (LEGACY_QUARANTINE_USER_ID,),
                    )
                    conn.execute("DROP TABLE documents")
                    conn.execute("ALTER TABLE documents_v5 RENAME TO documents")

                if "user_id" not in chunk_cols:
                    conn.execute(
                        f"""
                        CREATE TABLE document_chunks_v5 (
                            id INTEGER PRIMARY KEY AUTOINCREMENT,
                            document_id TEXT NOT NULL,
                            user_id TEXT NOT NULL DEFAULT '{LEGACY_QUARANTINE_USER_ID}',
                            chunk_id INTEGER NOT NULL,
                            source TEXT NOT NULL,
                            text TEXT NOT NULL,
                            embedding_json TEXT NOT NULL DEFAULT '[]',
                            embedding_model TEXT,
                            created_at TEXT NOT NULL,
                            FOREIGN KEY (document_id) REFERENCES documents(document_id) ON DELETE CASCADE,
                            UNIQUE(document_id, chunk_id)
                        )
                        """
                    )
                    conn.execute(
                        """
                        INSERT INTO document_chunks_v5 (
                            id, document_id, user_id, chunk_id, source, text, embedding_json, embedding_model, created_at
                        )
                        SELECT c.id, c.document_id, COALESCE(d.user_id, ?), c.chunk_id, c.source, c.text,
                               c.embedding_json, c.embedding_model, c.created_at
                        FROM document_chunks c
                        LEFT JOIN documents d ON d.document_id = c.document_id
                        """,
                        (LEGACY_QUARANTINE_USER_ID,),
                    )
                    conn.execute("DROP TABLE document_chunks")
                    conn.execute("ALTER TABLE document_chunks_v5 RENAME TO document_chunks")
            finally:
                conn.execute("PRAGMA foreign_keys = ON;")

        conn.execute("CREATE INDEX IF NOT EXISTS idx_documents_user ON documents(user_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_chunks_document ON document_chunks(document_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_chunks_user_doc ON document_chunks(user_id, document_id)")

        cur = conn.execute("SELECT COUNT(*) FROM schema_migrations WHERE version = 5")
        if cur.fetchone()[0] == 0:
            conn.execute(
                "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
                (5, "multi_user_auth_and_ownership", now),
            )

    def _ensure_document_chunks_embedding_model_column(self, conn: sqlite3.Connection) -> None:
        """Non-destructively add embedding_model column to document_chunks when missing."""
        cols = {row["name"] for row in conn.execute("PRAGMA table_info(document_chunks)").fetchall()}
        if "embedding_model" not in cols:
            conn.execute("ALTER TABLE document_chunks ADD COLUMN embedding_model TEXT")
        cur = conn.execute("SELECT COUNT(*) FROM schema_migrations WHERE version = 4")
        if cur.fetchone()[0] == 0:
            conn.execute(
                "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
                (4, "document_chunks_embedding_model", utc_now()),
            )

    def _migrate_composite_session_pk_if_needed(self, conn: sqlite3.Connection) -> None:
        """
        Upgrade legacy single-column `sessions(session_id PK)` tables cleanly to
        `sessions(PRIMARY KEY(user_id, session_id))` so two users using the same
        session_id (e.g., 'default') never collide, without losing any existing rows.
        """
        cols = conn.execute("PRAGMA table_info(sessions)").fetchall()
        pk_cols = {c["name"]: c["pk"] for c in cols}
        if pk_cols.get("user_id", 0) > 0:
            # Already composite PK
            cur = conn.execute("SELECT COUNT(*) FROM schema_migrations WHERE version = 3")
            if cur.fetchone()[0] == 0:
                conn.execute(
                    "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
                    (3, "composite_user_session_pk", utc_now()),
                )
            return

        # Temporarily disable FK checks during atomic table rebuild (preserves interactions/feedback FKs)
        conn.execute("PRAGMA foreign_keys = OFF;")
        try:
            conn.executescript(
                """
                CREATE TABLE sessions_v3 (
                    session_id TEXT NOT NULL,
                    user_id TEXT NOT NULL,
                    messages_json TEXT NOT NULL DEFAULT '[]',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (user_id, session_id),
                    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
                );
                INSERT OR IGNORE INTO sessions_v3 (session_id, user_id, messages_json, created_at, updated_at)
                SELECT session_id, user_id, messages_json, created_at, updated_at FROM sessions;
                DROP TABLE sessions;
                ALTER TABLE sessions_v3 RENAME TO sessions;
                CREATE INDEX IF NOT EXISTS idx_sessions_user_updated ON sessions(user_id, updated_at DESC);

                CREATE TABLE interactions_v3 (
                    interaction_id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    session_id TEXT NOT NULL,
                    query TEXT NOT NULL,
                    response TEXT NOT NULL,
                    memories_used_json TEXT NOT NULL DEFAULT '[]',
                    rag_chunks_used_json TEXT NOT NULL DEFAULT '[]',
                    applied_guidance_json TEXT NOT NULL DEFAULT '[]',
                    latency_ms INTEGER,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
                    FOREIGN KEY (user_id, session_id) REFERENCES sessions(user_id, session_id) ON DELETE CASCADE
                );
                INSERT OR IGNORE INTO interactions_v3 (
                    interaction_id, user_id, session_id, query, response,
                    memories_used_json, rag_chunks_used_json, applied_guidance_json,
                    latency_ms, created_at
                )
                SELECT interaction_id, user_id, session_id, query, response,
                       memories_used_json, rag_chunks_used_json, applied_guidance_json,
                       latency_ms, created_at FROM interactions;
                DROP TABLE interactions;
                ALTER TABLE interactions_v3 RENAME TO interactions;
                CREATE INDEX IF NOT EXISTS idx_interactions_user_session ON interactions(user_id, session_id);
                """
            )
            conn.execute(
                "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
                (3, "composite_user_session_pk", utc_now()),
            )
        finally:
            conn.execute("PRAGMA foreign_keys = ON;")

    @contextmanager
    def transaction(self, db_path: Optional[str] = None) -> Iterator[sqlite3.Connection]:
        """Yield a SQLite connection wrapped in an atomic transaction."""
        target = db_path or self.db_path
        self.ensure_initialized(target)
        with self._lock:
            conn = self._connect(target)
            try:
                conn.execute("BEGIN IMMEDIATE;")
                yield conn
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            finally:
                conn.close()

    @contextmanager
    def read_connection(self, db_path: Optional[str] = None) -> Iterator[sqlite3.Connection]:
        """Yield a read-only connection after ensuring schema exists."""
        target = db_path or self.db_path
        self.ensure_initialized(target)
        conn = self._connect(target)
        try:
            yield conn
        finally:
            conn.close()

    def ensure_user_and_session(
        self,
        conn: sqlite3.Connection,
        user_id: str,
        session_id: Optional[str] = None,
    ) -> None:
        now = utc_now()
        conn.execute(
            """
            INSERT INTO users (user_id, created_at, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET updated_at = excluded.updated_at
            """,
            (user_id, now, now),
        )
        if session_id:
            conn.execute(
                """
                INSERT INTO sessions (session_id, user_id, messages_json, created_at, updated_at)
                VALUES (?, ?, '[]', ?, ?)
                ON CONFLICT(user_id, session_id) DO UPDATE SET updated_at = excluded.updated_at
                """,
                (session_id, user_id, now, now),
            )

    def create_backup(self, backup_path: str, db_path: Optional[str] = None) -> str:
        """Create a consistent SQLite backup file using sqlite3.Connection.backup."""
        target = db_path or self.db_path
        self.ensure_initialized(target)
        dir_name = os.path.dirname(backup_path)
        if dir_name:
            os.makedirs(dir_name, exist_ok=True)
        with self._lock:
            src = self._connect(target)
            dst = sqlite3.connect(backup_path)
            try:
                src.backup(dst)
            finally:
                dst.close()
                src.close()
        return backup_path

    def verify_integrity(self, db_path: Optional[str] = None) -> bool:
        """Run SQLite PRAGMA integrity_check on the database and return True if 'ok'."""
        target = db_path or self.db_path
        if not os.path.exists(target):
            return False
        conn = sqlite3.connect(target, timeout=30.0)
        try:
            row = conn.execute("PRAGMA integrity_check;").fetchone()
            return bool(row and str(row[0]).lower() == "ok")
        except sqlite3.DatabaseError:
            return False
        finally:
            conn.close()

    def restore_from_backup(self, backup_path: str, db_path: Optional[str] = None) -> str:
        """Restore the SQLite database atomically from a verified backup file."""
        if not os.path.exists(backup_path):
            raise FileNotFoundError(f"Backup file not found: {backup_path}")
        if not self.verify_integrity(backup_path):
            raise ValueError(f"Backup file failed SQLite integrity check: {backup_path}")
        target = db_path or self.db_path
        dir_name = os.path.dirname(target)
        if dir_name:
            os.makedirs(dir_name, exist_ok=True)
        with self._lock:
            src = sqlite3.connect(backup_path)
            dst = sqlite3.connect(target)
            try:
                src.backup(dst)
            finally:
                dst.close()
                src.close()
            self._initialized_paths.discard(target)
        self.ensure_initialized(target)
        return target


# Global shared database manager (dynamically resolves DB_PATH)
db_manager = DatabaseManager()
