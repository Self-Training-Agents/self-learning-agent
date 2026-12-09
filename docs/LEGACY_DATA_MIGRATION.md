# Legacy Data Migration & Quarantine Strategy (Migration v5)

Prior to schema migration **v5 (`multi_user_auth_and_ownership`)**, the application used global tables for `documents`, `document_chunks`, `learning_proposals`, `active_guidance`, and `evaluation_results`, and unauthenticated demo profiles (`users` rows without `email` or `password_hash`).

## Core Guarantee

**Existing demo or pre-v5 records MUST NEVER become accessible to newly registered users.**

## Migration v5 Behavior (`backend/db/database.py`)

When `DatabaseManager.ensure_initialized()` upgrades a v1–v4 SQLite database to v5:

1. **Non-Destructive `users` Upgrade**:
   - Adds `email`, `password_hash`, `is_legacy`, `is_active`, and `role` columns.
   - Existing pre-v5 user rows without a `password_hash` are marked `is_legacy = 1`.
   - `AuthService.authenticate_user()` and `AuthService.decode_access_token()` reject any account with `is_legacy = 1`, `is_active = 0`, or `password_hash IS NULL`, so legacy demo profiles can never be logged into directly.
   - New registrations create fresh UUID-based `user_id` values (`usr_<uuid_hex>`), eliminating any collision with legacy `user_id` strings (`demo_user`, etc.).

2. **Quarantined Sentinel Owner (`__legacy_unowned__`)**:
   - Migration v5 creates a disabled sentinel user `user_id = '__legacy_unowned__'` (`is_legacy = 1, is_active = 0, password_hash = NULL`).
   - All pre-existing rows in `learning_proposals`, `evaluation_results`, `active_guidance`, `documents`, and `document_chunks` without an authoritative owner are assigned `user_id = '__legacy_unowned__'`.
   - `documents` is rebuilt atomically from `UNIQUE(filename)` to `UNIQUE(user_id, filename)`, and `active_guidance` is rebuilt atomically from `UNIQUE(rule_text)` to `UNIQUE(user_id, rule_text)`, preserving every existing row while preventing cross-user filename/rule collisions.

3. **Legacy JSON Import (`backend/db/migrations.py`)**:
   - In `production` / `staging`, `migrate_json_to_sqlite()` assigns legacy `learning_history.json` and `rag_store.json` imports to `'__legacy_unowned__'`.
   - In `development`, local JSON imports retain `'demo_user'` ownership for local demonstration compatibility, completely isolated from all registered JWT UUID accounts.

## Accessing or Cleaning Up Quarantined Records

- Quarantined records remain preserved on disk for auditing or manual administrative inspection via SQLite (`WHERE user_id = '__legacy_unowned__'`).
- To purge quarantined legacy documents or guidance permanently in production after verifying no data is needed:
  ```sql
  DELETE FROM documents WHERE user_id = '__legacy_unowned__';
  DELETE FROM active_guidance WHERE user_id = '__legacy_unowned__';
  DELETE FROM learning_proposals WHERE user_id = '__legacy_unowned__';
  ```
