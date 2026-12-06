# Self-Learning Personal AI Agent

A production-hardened, modular AI assistant platform built with **FastAPI**, **SQLite (WAL)**, **Google Gemini**, **React**, and **Tailwind CSS**, featuring persistent multi-turn sessions, long-term memory management, contextual & semantic retrieval, Retrieval-Augmented Generation (RAG), explicit feedback clustering, **before-vs-after response evaluation**, and a controlled inference-time self-improvement pipeline.

---

## Table of Contents

- [Project Overview](#project-overview)
- [Memory vs. Behavioral Self-Improvement](#memory-vs-behavioral-self-improvement)
- [Architecture](#architecture)
- [Database Schema (SQLite)](#database-schema-sqlite)
- [Backend Modules](#backend-modules)
- [Lifecycles: Memory, RAG, Feedback & Self-Learning](#lifecycles-memory-rag-feedback--self-learning)
- [Candidate Validation & Evaluation Methodology](#candidate-validation--evaluation-methodology)
- [Security & Reliability](#security--reliability)
- [API Contracts](#api-contracts)
- [Environment Variables](#environment-variables)
- [Installation & Startup](#installation--startup)
- [Testing & Performance](#testing--performance)
- [Known Limitations](#known-limitations)

---

## Project Overview

Standard LLM applications treat sessions as isolated and cannot reliably improve from recurring mistakes. This project implements an end-to-end backend and dashboard that:

1. Persists multi-turn sessions, user memories, interactions, feedback, proposals, active guidelines, evaluation runs, and RAG document chunks in a transactional **SQLite** database (`data/agent.db`).
2. Extracts and updates scoped user preferences, goals, skills, and context with deduplication, conflict detection, and deletion support.
3. Retrieves relevant context via hybrid semantic + contextual + recency scoring while suppressing unrelated memories.
4. Captures explicit user feedback (`positive`, `negative`, `neutral`) tied to persistent `interaction_id` records with duplicate prevention.
5. Clusters negative feedback by failure category, generates candidate behavioral rules, and runs **before-vs-after response evaluation** (blinded LLM-as-a-Judge when Gemini is available, deterministic rubric fallback when offline) before accepting or rejecting any rule.

---

## Memory vs. Behavioral Self-Improvement

| Mechanism | Purpose | Storage | Trigger & Validation |
|---|---|---|---|
| **User Memory Learning** | Stores durable *facts about the user* (`preference`, `goal`, `skill`, `habit`). | `memories` table | Automatic extraction on `/chat` with deduplication and scope conflict resolution. |
| **Feedback-Driven Behavioral Learning** | Improves *how the agent behaves* at inference time. | `learning_proposals` & `active_guidance` tables | Negative feedback clustering $\rightarrow$ rule proposal $\rightarrow$ before-vs-after response evaluation & regression check. |
| **Model Training** | Weight updates / fine-tuning. | **Not performed** | **Inference-time adaptation only**; Gemini model weights are never modified. |

---

## Architecture

```mermaid
flowchart TD
    Client([Client / React UI]) --> API[FastAPI App\nbackend/main.py]
    API --> Auth[Optional API Auth & Request-ID Middleware]
    Auth --> DB[(SQLite WAL Database\ndata/agent.db)]

    subgraph Inference Pipeline
        API --> Sessions[SessionStore]
        API --> MemExt[Memory Extractor\nGemini + Retry]
        API --> Retrieval[Semantic + Contextual + Recency Reranker]
        API --> RAG[RAG Pipeline\nChunking + Embeddings / Fallback]
        API --> Prompt[Prompt Builder\nPrivilege Separation & Injection Guard]
        Prompt --> Gemini[Google Gemini API\nTimeout + Exponential Backoff]
    end

    subgraph Self-Learning & Validation Loop
        Client -->|POST /feedback| FB[FeedbackStore\nFailure Categorizer]
        FB -->|Cluster Negative Feedback| Opt[SelfLearningOptimizer]
        Opt -->|Propose Rule| RespEval[Before-vs-After ResponseEvaluator\nBlinded Judge / Rubric]
        ValSet[(Independent Validation Set\nevaluations/validation_scenarios.json)] --> RespEval
        RespEval -->|Accept / Reject / Inconclusive| Hist[LearningHistoryStore & ActiveGuidance]
    end

    Hist -->|Accepted Guidelines Only| Prompt
```

---

## Database Schema (SQLite)

Managed by `backend/db/database.py` (WAL mode, `PRAGMA foreign_keys = ON`, `busy_timeout = 30000ms`, automatic legacy JSON migration in `backend/db/migrations.py`):

- **`schema_migrations`**: Tracks applied schema & legacy JSON import versions.
- **`users`**: `user_id` (PK), `created_at`, `updated_at`.
- **`sessions`**: `session_id` (PK), `user_id` (FK), `messages_json`, `created_at`, `updated_at`.
- **`interactions`**: `interaction_id` (PK), `user_id` (FK), `session_id` (FK), `query`, `response`, `memories_used_json`, `rag_chunks_used_json`, `applied_guidance_json`, `latency_ms`, `created_at`.
- **`memories`**: `id` (PK), `user_id` (FK), `content`, `content_lower`, `type`, `scope`, `importance`, `confidence`, `created_at`, `updated_at`, `last_used_at`, `UNIQUE(user_id, content_lower)`.
- **`feedback`**: `feedback_id` (PK), `interaction_id` (FK `ON DELETE SET NULL`), `interaction_ref` (UNIQUE), `user_id` (FK), `session_id`, `query`, `response`, `rating`, `failure_category`, `comment`, metadata JSON columns, `created_at`.
- **`learning_proposals`**: `proposal_id` (PK), `target_weakness`, `failure_category`, `proposed_rule`, `rationale`, `status` (`accepted` | `rejected` | `inconclusive`), `rejection_reason`, `feedback_ids_json`, `validation_results_json`, `created_at`.
- **`active_guidance`**: `rule_id` (PK), `proposal_id` (FK), `rule_text` (UNIQUE), `failure_category`, `is_active`, `created_at`.
- **`evaluation_results`**: `eval_id` (PK), `proposal_id` (FK), `eval_type`, `evaluator_model`, `baseline_score`, `candidate_score`, `improvement_delta`, `total_cases`, `passed_cases`, `failed_cases`, `inconclusive`, `details_json`, `created_at`.
- **`documents`** & **`document_chunks`**: Stores ingested document hashes/metadata and deduplicated chunk vectors (`ON DELETE CASCADE`).

---

## Backend Modules

- **`backend/config.py`**: Centralized env configuration, thread-safe lazy `get_client()`, `call_with_retry()` exponential backoff + jitter, error classification (`GeminiConfigError`, `GeminiRateLimitError`, `GeminiTimeoutError`, `GeminiAPIError`), and `sanitize_error_message()` key redaction.
- **`backend/db/`**: `database.py` (`DatabaseManager`, transactions, backups) and `migrations.py` (`migrate_json_to_sqlite` with non-destructive backups).
- **`backend/agent/agent.py`**: `build_system_instruction` with safety precedence, prompt-injection pattern blocking (`is_rule_safe`), and hardened `run_agent`.
- **`backend/memory/`**: `memory_store.py` (SQLite CRUD, deduplication, conflict detection, deletion, `SessionStore`), `memory_extractor.py`, `memory_scorer.py` (recency & conflict resolution), `memory_manager.py`.
- **`backend/retrieval/`**: `embeddings.py`, `contextual_retrieval.py`, `semantic_search.py` (hybrid semantic + contextual + recency + session-aware retrieval), `baseline_retrieval.py`.
- **`backend/rag/`**: `document_loader.py`, `chunker.py`, `rag_pipeline.py` (path validation, SHA-256 deduplication, SQLite chunk storage, offline fallback).
- **`backend/learning/`**: `feedback_store.py` (`FeedbackStore`, `InteractionStore`, failure clustering), `learning_history.py` (proposal audit log & 13 learning effectiveness metrics), `self_learning.py` (`SelfLearningOptimizer`).
- **`backend/evaluation/`**: `response_evaluator.py` (before-vs-after generator + blinded LLM-as-a-Judge / deterministic rubric), `metrics.py` (`Precision@K`, `Recall@K`, `MRR`, `Hit Rate`), `evaluator.py`, `baseline_vs_contextual.py`, `retrieval_runner.py`.

---

## Lifecycles: Memory, RAG, Feedback & Self-Learning

1. **Memory Lifecycle**: Extract from user utterance $\rightarrow$ check conflicts/deduplicate $\rightarrow$ store in `memories` $\rightarrow$ retrieve via semantic + contextual + recency scoring $\rightarrow$ mark `last_used_at` $\rightarrow$ optionally delete via `DELETE /memories/{user_id}/{memory_id}`.
2. **RAG Lifecycle**: Validate path/extension/size $\rightarrow$ load & chunk text $\rightarrow$ deduplicate by filename/SHA-256 $\rightarrow$ batch embed via Gemini $\rightarrow$ store in `documents` + `document_chunks` $\rightarrow$ query with contextual reranking or offline text-overlap fallback.
3. **Feedback Lifecycle**: `/chat` persists `interaction_id` $\rightarrow$ client submits rating + optional comment to `POST /feedback` $\rightarrow$ duplicate `interaction_id` blocked (`409 Conflict`) $\rightarrow$ failure category assigned (`preference_conflict`, `irrelevant_memory_leakage`, `constraint_violation`, etc.).
4. **Self-Learning Lifecycle**: Cluster negative feedback $\rightarrow$ diagnose top weakness $\rightarrow$ propose concise rule (Gemini or heuristic fallback) $\rightarrow$ run safety/duplicate/contradiction gates $\rightarrow$ filter data leakage $\rightarrow$ run **before-vs-after response evaluation** $\rightarrow$ accept, reject, or mark inconclusive $\rightarrow$ only accepted rules enter `active_guidance`.

---

## Candidate Validation & Evaluation Methodology

`ResponseEvaluator` (`backend/evaluation/response_evaluator.py`) evaluates every candidate rule on identical independent scenarios (`evaluations/validation_scenarios.json`) without leaking expected answers into generation prompts, and `POST /evaluation/held-out` evaluates active learned guidance against **`evaluations/held_out_scenarios.json`** (**60 scenarios across 10 categories**: `technical_questions`, `general_knowledge`, `user_preferences`, `memory_dependent_questions`, `multi_turn_conversations`, `constraint_following_tasks`, `rag_dependent_questions`, `irrelevant_memory_rejection`, `contradictory_instructions`, and `safety_related_instructions`):

- **8 Scored Criteria (0–100%)**: `query_relevance`, `instruction_adherence`, `user_preference_adherence`, `memory_utilization`, `contextual_correctness`, `response_completeness`, `conciseness`, `consistency`.
- **Blinded Judge / Deterministic Rubric**: Uses blinded randomized A/B LLM-as-a-Judge when Gemini is configured, or deterministic rubric scoring offline.
- **Regression Tracking (`regression_rate`)**:
  - Rejects (`rejected`) if any scenario or criterion regresses beyond `max_criterion_regression` or `candidate_score < baseline_score`.
  - Marks `inconclusive` (not accepted!) if `total_cases < min_cases_evaluated` or `improvement < min_improvement`.
  - Accepts (`accepted`) only on regression-free measurable improvement.
- **Retrieval IR Metrics (`backend/evaluation/metrics.py` & `GET /evaluation/retrieval`)**: Computes `Precision@K`, `Recall@K`, `MRR`, and `Hit Rate@K`.

---

## Security & Reliability

- **Prompt Injection Defense**: `is_rule_safe()` and untrusted feedback sanitization block instruction-override attempts in memories, feedback, and proposed rules.
- **Path Traversal & Ingestion Bounds**: `validate_ingest_path()` resolves canonical paths, restricts extensions (`.txt`, `.md`, `.docx`, `.pdf`), caps file size (`MAX_INGEST_BYTES`), and enforces optional `INGEST_ALLOWED_DIR`.
- **API Key Redaction**: `sanitize_error_message()` strips Gemini API keys from logs and HTTP errors.
- **Concurrency & Crash Safety**: SQLite WAL mode + `threading.RLock()` + `BEGIN IMMEDIATE` atomic transactions.
- **Optional Auth & Input Limits**: `API_AUTH_TOKEN` enables `Bearer` / `X-API-Key` auth; `MAX_INPUT_CHARS`, safe ID regex, pagination, and `X-Request-ID` tracing protect endpoints.

---

## API Contracts

- `GET /` — Service metadata (`version`, `gemini_configured`, `storage`).
- `GET /health` — Health & DB connectivity check.
- `POST /chat` — Request: `{user_id, session_id, message | messages, use_rag, use_memory}`. Response: `{interaction_id, response, memories_used, rag_chunks_used, memory_extracted, applied_guidance, latency_ms}`. Maps missing key $\rightarrow$ `503`, rate limit $\rightarrow$ `429`, timeout $\rightarrow$ `504`.
- `GET /memories/{user_id}?limit=&offset=` — Paginated user memories.
- `DELETE /memories/{user_id}/{memory_id}` — Deletes a specific user memory (`404` if missing).
- `POST /ingest` — Ingests local document (`400`/`403`/`404` on invalid/disallowed/missing paths).
- `GET /documents` & `DELETE /documents/{filename}` — Lists or removes ingested RAG documents and chunks.
- `POST /feedback` — Records rating (`positive`, `negative`, `neutral`) and optional `comment` (`409` on duplicate `interaction_id`).
- `GET /feedback?limit=50&offset=0` — Paginated feedback list + aggregate stats.
- `POST /learning/optimize` — Runs clustering, proposal generation, and before-vs-after validation.
- `GET /learning/history?limit=&offset=` — Returns full learning effectiveness metrics, `active_guidance`, `guidance_records`, `rejected_rules`, and `proposals`.
- `GET /learning/guidance?active_only=` — Lists validated behavioral guidelines with IDs and activation flags.
- `PATCH /learning/guidance/{rule_id}` (`{is_active}`) & `POST /learning/guidance/{rule_id}/activate` | `deactivate` — Toggles guidance activation without losing audit history.
- `GET /sessions/{user_id}?limit=` — Lists persisted SQLite conversation sessions for a user.
- `GET /sessions/{user_id}/{session_id}` — Retrieves persisted conversation messages for a user session.
- `DELETE /sessions/{user_id}/{session_id}` — Deletes a persisted conversation session.
- `GET /evaluation/retrieval` — Runs live baseline vs. contextual retrieval evaluation and returns accuracy + IR metrics (`Precision@3`, `Recall@3`, `MRR`, `Hit Rate`).
- `POST /evaluation/held-out` — Runs before-vs-after evaluation across all 60 scenarios in `evaluations/held_out_scenarios.json` (`use_llm_judge`: optional boolean).

---

## Environment Variables

See [`.env.example`](.env.example) for all supported variables:
`GEMINI_API_KEY`, `MODEL_NAME`, `EMBEDDING_MODEL_NAME`, `JUDGE_MODEL_NAME`, `GEMINI_TIMEOUT_SECONDS`, `GEMINI_MAX_RETRIES`, `GEMINI_RETRY_BASE_DELAY`, `DB_PATH`, `API_AUTH_TOKEN`, `ALLOWED_ORIGINS`, `MAX_INPUT_CHARS`, `MAX_INGEST_BYTES`, `INGEST_ALLOWED_DIR`, `MAX_MEMORIES_PER_USER`, `RATE_LIMIT_REQUESTS`, `RATE_LIMIT_WINDOW_SECONDS`, `HOST`, `PORT`, `ENVIRONMENT`, `LOG_LEVEL`.

---

## Installation & Startup

```bash
# Backend (Development)
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
uvicorn backend.main:app --reload

# Backend (Production Container)
docker build -t self-learning-agent-backend .
docker run -p 8000:8000 -v $(pwd)/data:/app/data --env-file .env self-learning-agent-backend

# Frontend
cd frontend
npm install
npm run dev
```

---

## Testing & Performance

```bash
# Run complete automated backend test suite (offline, isolated temp SQLite DBs)
python -m pytest -q

# Reproducible E2E Self-Learning Demonstration (isolated temp DB)
python scripts/demo_self_learning.py          # deterministic offline mode
python scripts/demo_self_learning.py --live   # live Gemini API + LLM-as-a-Judge

# Frontend checks
cd frontend && npm run lint && npm run build
```

**Verified Test Suite**: `55 passed` covering unit, integration, API, mocked Gemini, retry/rate-limit, sliding-window endpoint rate limiting, constant-time API auth & security headers, composite `(user_id, session_id)` isolation, bounded memory eviction, memory deletion, guidance activation/deactivation, session persistence endpoints, RAG document management (`.txt`, `.md`, `.docx`, zip-bomb guard, `.pdf` graceful fallback without `pypdf`/`PyPDF2`), semantic conflict resolution, feedback idempotency, prompt-injection poisoning guard, long conversation history bounding, live `uvicorn` `SIGTERM` graceful shutdown & restart persistence, live retrieval & 60-scenario held-out evaluation endpoints (query params + JSON bodies), IR metrics, legacy JSON $\rightarrow$ SQLite migration, concurrency, and backup/recovery.

**Measured Offline Performance & Learning Impact** (isolated local `uvicorn` + deterministic offline rubric):
- `GET /health`: `0.92 ms` | `GET /memories/demo_user`: `1.01 ms` | `GET /sessions/demo_user`: `1.06 ms` | `GET /feedback`: `1.37 ms` | `GET /learning/history`: `4.08 ms`
- `GET /evaluation/retrieval`: `24.92 ms` (`53.33%` baseline / `MRR 0.5333` $\rightarrow$ `100.0%` contextual / `MRR 1.0`, `P@3 1.0`, `R@3 1.0`)
- `POST /evaluation/held-out` (60 scenarios): `28.38 ms` — `75.43%` baseline $\rightarrow$ `90.93%` post-learning (`+15.5 pp`, `0.0%` regression rate) after 3 validated feedback cycles (`constraint_violation`, `irrelevant_memory_leakage`, `preference_conflict`) via `scripts/demo_self_learning.py`. Live Gemini latency depends on network and external API response time once `GEMINI_API_KEY` is configured.

---

## Known Limitations

- **Inference-Time Adaptation Only**: No model weight fine-tuning is performed.
- **SQLite Single-Writer Ceiling**: WAL mode handles moderate concurrent load well, while distributed multi-instance deployments should swap `DatabaseManager` to PostgreSQL.
- **Offline Evaluation Scope**: Deterministic rubric validation verifies prompt behavior offline; live LLM-as-a-Judge quality scoring requires a configured `GEMINI_API_KEY`.
- **Optional PDF Parser**: `.txt`, `.md`, and `.docx` ingestion work out of the box; `.pdf` ingestion requires installing optional `pypdf` or `PyPDF2`.
