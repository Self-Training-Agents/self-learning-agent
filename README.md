# Self-Learning Personal AI Agent

A modular, full-stack AI assistant platform built with **FastAPI**, **Google Gemini**, **React**, and **Tailwind CSS**, featuring persistent long-term memory, contextual retrieval, Retrieval-Augmented Generation (RAG), explicit user feedback collection, and a controlled feedback-driven behavioral self-improvement pipeline.

---

## Table of Contents

- [Project Overview](#project-overview)
- [Problem Statement](#problem-statement)
- [Main Objectives](#main-objectives)
- [Memory vs. Behavioral Self-Improvement](#memory-vs-behavioral-self-improvement)
- [Technology Stack](#technology-stack)
- [System Architecture](#system-architecture)
- [Memory Architecture](#memory-architecture)
- [RAG Architecture](#rag-architecture)
- [Feedback-Driven Learning & Validation Pipeline](#feedback-driven-learning--validation-pipeline)
- [Project Structure](#project-structure)
- [Backend Setup](#backend-setup)
- [Frontend Setup](#frontend-setup)
- [Environment Variables](#environment-variables)
- [API Documentation](#api-documentation)
- [Testing Instructions](#testing-instructions)
- [Evaluation Methodology](#evaluation-methodology)
- [Limitations and Future Improvements](#limitations-and-future-improvements)

---

## Project Overview

Standard conversational AI interfaces treat every conversation as stateless and cannot reliably adapt to evolving user preferences or recurring feedback. This project provides an integrated personal AI agent that:

1. Extracts durable user preferences, skills, goals, habits, and context into persistent storage.
2. Selects only contextually relevant memories (e.g., applying a specific competitive programming language preference without overriding general scripting preferences or leaking unrelated hobbies into factual explanations).
3. Retrieves relevant external document chunks via local RAG storage.
4. Collects explicit user feedback (`positive`, `negative`, `neutral`) tied to persistent interaction records.
5. Diagnoses recurring failure patterns from negative feedback, proposes bounded behavioral rules, validates those rules against independent scenarios to detect regressions, and injects **only accepted rules** into future inference-time prompts.

---

## Problem Statement

1. **Stateless Conversations**: Out-of-the-box LLMs forget user context across sessions.
2. **Naive Retrieval Pollution**: Simple keyword or semantic matching often injects irrelevant personal memories into unrelated technical queries or fails to resolve scoped conflicts (e.g., general Python preference vs. Java for competitive programming).
3. **Lack of Feedback Loops**: Negative user feedback rarely translates into measurable, regression-checked behavioral improvements.
4. **Unsafe Self-Modification**: Allowing unvalidated prompts or feedback to enter system instructions creates prompt-injection risks and behavioral regressions.

---

## Main Objectives

- Deliver a reliable, well-tested FastAPI backend powered by Google Gemini (`google-genai`).
- Maintain strict separation between user memory retrieval, document RAG, and behavioral guidance.
- Implement persistent feedback collection (`POST /feedback`, `GET /feedback`) and auditable learning history (`GET /learning/history`).
- Validate every candidate behavioral rule with **baseline vs. candidate comparison**, **regression detection**, **data-leakage prevention**, and **safety filtering** before activation.
- Provide a responsive React dashboard for chatting, submitting feedback, inspecting memories, exploring evaluation benchmarks, and auditing self-learning proposals.

---

## Memory vs. Behavioral Self-Improvement

This system clearly separates two complementary learning mechanisms:

| Dimension | User Memory Learning | Feedback-Driven Behavioral Improvement |
|---|---|---|
| **Purpose** | Learns *facts about the user* (preferences, goals, skills, habits). | Improves *how the agent behaves* across queries when mistakes recur. |
| **Trigger** | Automatic extraction from user chat messages (`extract_memory`). | Explicit negative feedback analyzed by `SelfLearningOptimizer`. |
| **Storage** | Per-user JSON store (`data/memory.json`). | Global learning history & active guidelines (`data/learning_history.json`). |
| **Validation** | Confidence, importance, deduplication, and scope-based updates. | Baseline vs. candidate evaluation across independent validation scenarios with regression checks. |
| **Prompt Injection** | Included as reference context under `Relevant user memories`. | Accepted rules only, sanitized and bounded under `Validated behavioral guidelines`. |

> **Important Clarification**: The agent improves behavioral guidance **at inference time** through validated system-instruction guidelines, persistent memory, and contextual reranking. It does **not** fine-tune or modify Gemini model weights.

---

## Technology Stack

- **Backend**: Python 3.10+ (tested on 3.13), FastAPI, Uvicorn, Pydantic v2
- **LLM & Embeddings**: Google GenAI SDK (`google-genai`), Gemini (`gemini-2.5-flash`, `models/text-embedding-004`)
- **Frontend**: React 19, Vite 8, Tailwind CSS 4, `react-markdown`, `remark-gfm`
- **Testing**: Pytest, FastAPI `TestClient` (HTTPX), ESLint, Vite production build
- **Persistence**: Crash-safe atomic JSON storage (`tempfile.mkstemp` + `os.replace`)

---

## System Architecture

```mermaid
flowchart TD
    User([User / Browser]) --> Frontend[React + Tailwind Frontend]
    Frontend -->|POST /chat| API[FastAPI Backend\nbackend/main.py]

    subgraph Execution Pipeline
        API --> Validate[Pydantic Validation & Session State]
        Validate --> Extractor[Memory Extractor\nGemini JSON]
        Extractor -->|should_remember| MemoryStore[(Memory Store\ndata/memory.json)]

        Validate --> Retrieval[Combined Semantic + Contextual Retrieval]
        MemoryStore --> Retrieval
        RAGStore[(RAG Vector Store\ndata/rag_store.json)] --> RAGQuery[RAG Query & Reranking]

        LearningStore[(Learning History\ndata/learning_history.json)] -->|Accepted Guidelines Only| PromptBuilder
        Retrieval --> PromptBuilder[System Instruction Builder\nbackend/agent/agent.py]
        RAGQuery --> PromptBuilder

        PromptBuilder --> Gemini[Google Gemini API]
        Gemini --> Response[Generated Response]
    end

    Response -->|interaction_id + response| Interactions[(Interaction Store\ndata/interactions_store.json)]
    Response --> Frontend

    subgraph Feedback & Self-Learning Loop
        Frontend -->|POST /feedback| FeedbackStore[(Feedback Store\ndata/feedback_store.json)]
        Interactions -->|Context lookup| FeedbackStore
        FeedbackStore -->|Negative feedback| Optimizer[Self-Learning Optimizer\nbackend/learning/self_learning.py]
        Optimizer -->|Propose rule| GeminiOrFallback[Gemini Proposal / Heuristic Fallback]
        GeminiOrFallback --> Validator[Rule Validator\nBaseline vs Candidate + Regression Check]
        ValData[(Independent Validation Set\nevaluations/validation_scenarios.json)] --> Validator
        Validator -->|Pass: Accept / Fail: Reject| LearningStore
    end
```

---

## Memory Architecture

- **Extraction (`backend/memory/memory_extractor.py`)**: Uses Gemini to classify durable user facts (`preference`, `interest`, `goal`, `skill`, `habit`, `personal_context`) with `scope` and `importance` (`0.0–1.0`), ignoring greetings and transient questions.
- **Atomic Storage (`backend/memory/memory_store.py`)**:
  - Atomic temporary-file writes protect against JSON corruption.
  - Exact content duplicates update timestamps and keep the highest importance/confidence.
  - Specific (non-`general`) `(type, scope)` matches replace outdated scoped preferences in place.
  - `mark_memory_used` records `last_used_at` timestamps whenever memories are recalled.
- **Contextual & Semantic Retrieval (`backend/retrieval/`)**:
  - `semantic_search.py` computes a weighted combination of vector cosine similarity (`0.5`), contextual scope/keyword matching (`0.3`), and importance (`0.2`).
  - Falls back cleanly to rule-based `contextual_retrieval.py` when embeddings are unavailable.

---

## RAG Architecture

Implemented in `backend/rag/`:
- **Document Loader (`document_loader.py`)**: Supports `.txt`, `.md`, `.docx` (built-in `zipfile` + XML parsing), and `.pdf` (optional `PyPDF2`).
- **Text Chunker (`chunker.py`)**: Deterministic sliding-window chunking with configurable `chunk_size` and `chunk_overlap`.
- **Pipeline (`rag_pipeline.py`)**: Deduplicates ingested filenames, embeds chunks with Gemini, stores vectors atomically in `data/rag_store.json`, reranks retrieved chunks contextually, and falls back to keyword overlap matching when offline.

---

## Feedback-Driven Learning & Validation Pipeline

Implemented in `backend/learning/`:

1. **Interaction & Feedback Persistence (`feedback_store.py`)**:
   - Every `/chat` call persists an `interaction_id` record in `data/interactions_store.json` so feedback remains valid across backend restarts.
   - `FeedbackStore` validates ratings (`positive`, `negative`, `neutral`), links queries, responses, memories, RAG chunks, and optional comments, and prevents duplicate feedback per `interaction_id` (`409 Conflict`).
2. **Proposal Generation (`self_learning.py`)**:
   - Aggregates negative feedback and uses Gemini (or a deterministic offline fallback when unconfigured) to diagnose the recurring weakness and propose a concise behavioral rule.
3. **Validation & Regression Detection (`validate_candidate_rule`)**:
   - **Safety & Structure Gate**: Rejects vague rules (< 5 words), overly long rules (> 50 words), prompt-injection attempts (e.g., `"ignore previous instructions"`), duplicates, and contradictions against active guidelines.
   - **Data-Leakage Prevention**: Excludes any validation scenario in `evaluations/validation_scenarios.json` whose query has high lexical overlap with the negative feedback queries used to generate the proposal.
   - **Baseline vs. Candidate Comparison**: Evaluates the active rule set **without** the candidate rule vs. **with** the candidate rule across 8 independent validation categories:
     - User preference adherence
     - Specific vs. general preferences
     - Contextual memory retrieval
     - Irrelevant memory suppression
     - Technical question handling
     - Response constraint adherence
     - Contradictory preferences
     - Feedback-derived behavioral corrections
   - **Acceptance Criteria**: Accepted **only** if regressions = 0, `candidate_score >= baseline_score`, and the candidate produces measurable improvement on unaddressed validation cases.
4. **Learning History (`learning_history.py`)**:
   - Stores accepted rules (`active_guidance`) strictly separate from `rejected_rules`.
   - Audits every proposal with `baseline_score`, `candidate_score`, `improvement`, `passed_cases`, `failed_cases`, `regressions`, `rejection_reason`, `feedback_ids`, and `timestamp`.

---

## Project Structure

```
self-learning-agent/
├── .env.example                           # Environment variable template
├── .gitignore                             # Ignored runtime, venv, and data files
├── pytest.ini                             # Pytest configuration
├── README.md                              # Project documentation
├── requirements.txt                       # Python dependencies
├── run.py                                 # Uvicorn launch entrypoint
├── backend/
│   ├── config.py                          # Env configuration & lazy Gemini client
│   ├── main.py                            # FastAPI routes, validation, error handling
│   ├── agent/
│   │   ├── agent.py                       # Prompt builder, safety sanitization, Gemini call
│   │   ├── orchestrator.py                # State workflow helper
│   │   └── state.py                       # AgentState TypedDict
│   ├── learning/
│   │   ├── __init__.py
│   │   ├── feedback_store.py              # FeedbackStore & persistent InteractionStore
│   │   ├── learning_history.py            # Auditable proposal & active guidance store
│   │   └── self_learning.py               # Optimizer, validator & regression detector
│   ├── memory/
│   │   ├── memory_extractor.py            # Gemini-powered long-term memory extraction
│   │   ├── memory_manager.py              # L1/L2 memory manager
│   │   ├── memory_scorer.py               # Recency, importance & conflict scoring
│   │   └── memory_store.py                # Atomic JSON memory persistence
│   ├── rag/
│   │   ├── chunker.py                     # Sliding-window text chunker
│   │   ├── document_loader.py             # Multi-format document loader
│   │   └── rag_pipeline.py                # Ingestion & reranked RAG retrieval
│   ├── retrieval/
│   │   ├── baseline_retrieval.py          # Keyword-overlap reference baseline
│   │   ├── contextual_retrieval.py        # Scope & context-aware memory retrieval
│   │   ├── embeddings.py                  # Gemini embedding helpers
│   │   └── semantic_search.py             # Hybrid semantic + contextual reranking
│   └── evaluation/
│       ├── baseline_runner.py             # Live /chat scenario runner
│       ├── baseline_vs_contextual.py      # Retrieval comparison benchmark
│       ├── evaluator.py                   # Benchmark & validation scenario loader
│       ├── metrics.py                     # Retrieval precision metrics
│       └── retrieval_runner.py            # Contextual retrieval runner
├── evaluations/
│   ├── baseline_results.json              # Historical baseline API run log
│   ├── baseline_vs_contextual_results.json# Retrieval benchmark comparison results
│   ├── retrieval_results.json             # Contextual retrieval output
│   ├── scenarios.json                     # 15 memory retrieval benchmark scenarios
│   └── validation_scenarios.json          # 10 independent rule validation scenarios
├── frontend/
│   ├── package.json
│   └── src/
│       ├── App.jsx                        # Responsive sidebar & page router
│       ├── Dashboard.jsx                  # Live backend health, feedback & learning stats
│       ├── Chat.jsx                       # Markdown chat UI + feedback submission
│       ├── Memory.jsx                     # Memory explorer & search
│       ├── LearningHistory.jsx            # Memory timeline + behavioral self-improvement
│       └── Evaluation.jsx                 # Retrieval benchmarks + live learning validation
└── tests/
    ├── conftest.py                        # Per-test isolated temporary storage fixtures
    ├── test_backend.py                    # API, memory, retrieval, RAG & safety tests
    └── test_learning.py                   # Feedback, learning, validation & E2E tests
```

---

## Backend Setup

1. Create and activate a Python virtual environment:
   ```bash
   python3 -m venv venv
   source venv/bin/activate  # On Windows: venv\Scripts\activate
   ```
2. Install dependencies:
   ```bash
   pip install -r requirements.txt
   ```
3. Configure environment variables:
   ```bash
   cp .env.example .env
   ```
   Edit `.env` and add your `GEMINI_API_KEY`.
4. Start the FastAPI server:
   ```bash
   python run.py
   # Or: uvicorn backend.main:app --host 0.0.0.0 --port 8000 --reload
   ```
   Swagger API docs are available at `http://127.0.0.1:8000/docs`.

---

## Frontend Setup

1. Install dependencies:
   ```bash
   cd frontend
   npm install
   ```
2. Start the Vite dev server:
   ```bash
   npm run dev
   ```
   Open `http://localhost:5173`.

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `GEMINI_API_KEY` | *(Required for live LLM calls)* | Google GenAI API key. |
| `MODEL_NAME` | `gemini-2.5-flash` | Gemini model for chat, extraction, and rule proposals (also reads `GEMINI_MODEL`). |
| `EMBEDDING_MODEL_NAME` | `models/text-embedding-004` | Gemini embedding model for semantic search & RAG. |
| `MEMORY_FILE` | `data/memory.json` | Persistent user memory store path. |
| `RAG_STORAGE_FILE` | `data/rag_store.json` | Persistent RAG vector store path. |
| `FEEDBACK_STORAGE_FILE` | `data/feedback_store.json` | Persistent feedback store path. |
| `INTERACTIONS_STORAGE_FILE` | `data/interactions_store.json` | Persistent interaction lookup store path. |
| `LEARNING_HISTORY_FILE` | `data/learning_history.json` | Persistent learning history & active guidelines path. |
| `HOST` | `0.0.0.0` | Server bind host. |
| `PORT` | `8000` | Server bind port. |

---

## API Documentation

- `GET /` — Service metadata and Gemini configuration status.
- `GET /health` — Health check (`{"status": "healthy", "gemini_configured": bool}`).
- `POST /chat` — Runs memory extraction, memory retrieval, RAG retrieval, and Gemini with active behavioral guidelines. Returns `interaction_id`, `response`, `memories_used`, `rag_chunks_used`, `memory_extracted`, `applied_guidance`, and `latency_ms`. Returns `503` if `GEMINI_API_KEY` is unconfigured.
- `GET /memories/{user_id}` — Returns all stored memories for `user_id`.
- `POST /ingest` — Ingests a local `.txt`, `.md`, `.docx`, or `.pdf` file into the RAG store (`404` if missing).
- `POST /feedback` — Records `positive`, `negative`, or `neutral` feedback linked via `interaction_id` (or explicit `query`/`response`) with optional `comment`. Returns `409 Conflict` for duplicate feedback on the same `interaction_id`.
- `GET /feedback` — Returns recorded feedback entries and aggregate counts.
- `POST /learning/optimize` — Triggers negative feedback analysis, candidate rule proposal, independent validation, and acceptance/rejection recording.
- `GET /learning/history` — Returns `statistics`, `active_guidance`, `rejected_rules`, and `proposals` with validation metrics.

---

## Testing Instructions

All backend tests run offline using mocked Gemini clients and isolated temporary storage (`tests/conftest.py`), so real `data/` and `evaluations/` files are never modified.

```bash
# Run complete backend test suite
python -m pytest -q

# Verbose output
python -m pytest -v

# Frontend lint and production build
cd frontend
npm run lint
npm run build
```

---

## Evaluation Methodology

- **Memory Retrieval Benchmark (`evaluations/scenarios.json`)**:
  Evaluates 15 scenarios comparing baseline word-overlap retrieval (`baseline_retrieval.py`) against contextual retrieval (`contextual_retrieval.py`).
  ```bash
  PYTHONPATH=. python backend/evaluation/baseline_vs_contextual.py
  PYTHONPATH=. python backend/evaluation/retrieval_runner.py
  ```
- **Candidate Rule Validation (`evaluations/validation_scenarios.json`)**:
  Runs automatically during `POST /learning/optimize` across 10 independent scenarios spanning user preference adherence, specific vs. general preferences, contextual retrieval, irrelevant memory suppression, technical questions, response constraints, contradictory preferences, and behavioral corrections—with data-leakage filtering and strict regression blocking.

---

## Limitations and Future Improvements

- **Inference-Time Adaptation Only**: Behavioral guidelines improve prompt instructions without fine-tuning model weights.
- **In-Memory Dialogue Threads**: Long-term memories, interactions, feedback, and learning history persist across restarts in JSON files, while active single-session `sessions` chat arrays remain in memory.
- **JSON Storage Concurrency**: Atomic writes prevent file corruption, but multi-worker production scaling should migrate storage to SQLite or PostgreSQL.
- **Live LLM Judge Evaluation**: Candidate validation deterministically tests retrieval, prompt assembly, constraint conflicts, and safety gates offline; adding an optional live LLM-as-a-judge pass for end-to-end generated text quality is a natural next step.
