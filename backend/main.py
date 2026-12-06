import hmac
import logging
import os
import re
import threading
import time
import uuid
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from typing import Any, Deque, Dict, List, Optional

from fastapi import Body, Depends, FastAPI, Header, HTTPException, Path, Query, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, StrictBool, field_validator

from backend.agent.agent import run_agent
from backend.config import (
    API_AUTH_TOKEN,
    GeminiAPIError,
    GeminiConfigError,
    GeminiRateLimitError,
    GeminiTimeoutError,
    LOG_LEVEL,
    MAX_INPUT_CHARS,
    RATE_LIMIT_REQUESTS,
    RATE_LIMIT_WINDOW_SECONDS,
    get_allowed_origins,
    is_gemini_configured,
    sanitize_error_message,
)
from backend.db.database import db_manager
from backend.db.migrations import migrate_json_to_sqlite
from backend.learning.feedback_store import DuplicateFeedbackError, FeedbackStore, InteractionStore
from backend.learning.learning_history import LearningHistoryStore
from backend.learning.self_learning import SelfLearningOptimizer
from backend.memory.memory_extractor import extract_memory
from backend.memory.memory_store import (
    SessionStore,
    delete_memory,
    load_memories,
    mark_memory_used,
    save_memory,
)
from backend.rag.rag_pipeline import RAGPipeline, validate_ingest_path
from backend.retrieval.semantic_search import combined_rerank_search

# ─── Logging Setup ────────────────────────────────────────────────────────────

logging.basicConfig(
    level=getattr(logging, LOG_LEVEL, logging.INFO),
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("self_learning_agent.api")

_SAFE_ID_RE = re.compile(r"^[a-zA-Z0-9_.\-@]{1,64}$")


def _validate_identifier(val: str, field_name: str = "identifier") -> str:
    cleaned = (val or "").strip()
    if not cleaned:
        raise ValueError(f"{field_name} cannot be blank")
    if not _SAFE_ID_RE.match(cleaned):
        raise ValueError(
            f"{field_name} contains invalid characters or exceeds 64 characters "
            "(allowed: alphanumeric, _, ., -, @)"
        )
    return cleaned


# ─── Lifespan ─────────────────────────────────────────────────────────────────

@asynccontextmanager
async def lifespan(app: FastAPI):
    db_manager.ensure_initialized()
    # Migrate any legacy JSON files only if DB is not a temporary test DB
    if os.path.exists("data/memory.json") or os.path.exists("data/feedback_store.json"):
        try:
            migrate_json_to_sqlite(db_manager)
        except Exception as e:
            logger.warning(f"Legacy JSON migration warning: {sanitize_error_message(e)}")
    yield


# ─── FastAPI App ──────────────────────────────────────────────────────────────

app = FastAPI(
    title="Self-Learning Personal AI Agent",
    description=(
        "A hardened AI agent backend featuring SQLite persistence, memory extraction, "
        "contextual retrieval, RAG, feedback collection, before-vs-after response evaluation, "
        "and validated behavioral self-improvement."
    ),
    version="2.3.0",
    lifespan=lifespan,
)

# ─── CORS ─────────────────────────────────────────────────────────────────────

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:5175",
        "http://127.0.0.1:5175",
        "http://localhost:3000",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ─── Request ID, Security Headers & Structured Logging Middleware ─────────────

@app.middleware("http")
async def request_context_middleware(request: Request, call_next):
    request_id = request.headers.get("X-Request-ID") or str(uuid.uuid4())
    start = time.perf_counter()
    try:
        response = await call_next(request)
    except Exception as exc:
        logger.error(f"[{request_id}] Unhandled middleware error: {sanitize_error_message(exc)}")
        raise
    duration_ms = int((time.perf_counter() - start) * 1000)
    response.headers["X-Request-ID"] = request_id
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    logger.info(f"[{request_id}] {request.method} {request.url.path} -> {response.status_code} ({duration_ms}ms)")
    return response


# ─── Sliding-Window Rate Limiter ──────────────────────────────────────────────

class SlidingWindowRateLimiter:
    """Thread-safe in-memory per-client rate limiter for write/LLM endpoints."""

    def __init__(self):
        self._lock = threading.Lock()
        self._buckets: Dict[str, Deque[float]] = defaultdict(deque)

    def reset(self) -> None:
        with self._lock:
            self._buckets.clear()

    def check(self, key: str) -> None:
        max_req = int(os.getenv("RATE_LIMIT_REQUESTS", RATE_LIMIT_REQUESTS))
        window = int(os.getenv("RATE_LIMIT_WINDOW_SECONDS", RATE_LIMIT_WINDOW_SECONDS))
        if max_req <= 0 or window <= 0:
            return

        now = time.monotonic()
        cutoff = now - window
        with self._lock:
            dq = self._buckets[key]
            while dq and dq[0] <= cutoff:
                dq.popleft()
            if len(dq) >= max_req:
                retry_after = max(1, int(window - (now - dq[0])))
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Rate limit exceeded. Please retry later.",
                    headers={"Retry-After": str(retry_after)},
                )
            dq.append(now)


rate_limiter = SlidingWindowRateLimiter()


def enforce_rate_limit(request: Request) -> None:
    client_host = request.client.host if request.client else "unknown"
    rate_limiter.check(client_host)


# ─── Optional API Auth Dependency ─────────────────────────────────────────────

def verify_api_auth(
    authorization: Optional[str] = Header(default=None),
    x_api_key: Optional[str] = Header(default=None),
) -> None:
    """
    Enforce constant-time Bearer/X-API-Key authentication when API_AUTH_TOKEN is configured.
    When API_AUTH_TOKEN is unset, local demonstration mode remains accessible.
    """
    configured_token = os.getenv("API_AUTH_TOKEN", API_AUTH_TOKEN).strip()
    if not configured_token:
        return

    supplied = ""
    if x_api_key:
        supplied = x_api_key.strip()
    elif authorization and authorization.lower().startswith("bearer "):
        supplied = authorization[7:].strip()

    if not hmac.compare_digest(supplied.encode("utf-8"), configured_token.encode("utf-8")):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing authentication credentials.",
        )


# ─── Exception Handlers ───────────────────────────────────────────────────────

@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    logger.warning(f"Request validation error on {request.url.path}")
    errors = []
    for err in exc.errors():
        clean_err = dict(err)
        if "ctx" in clean_err and isinstance(clean_err["ctx"], dict):
            clean_err["ctx"] = {k: str(v) for k, v in clean_err["ctx"].items()}
        errors.append(clean_err)

    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        content={
            "error": "Validation Error",
            "detail": errors,
        },
    )


@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException):
    return JSONResponse(
        status_code=exc.status_code,
        headers=exc.headers,
        content={
            "error": "Request Error",
            "detail": sanitize_error_message(exc.detail),
        },
    )


@app.exception_handler(Exception)
async def general_exception_handler(request: Request, exc: Exception):
    logger.error(f"Unhandled exception on {request.url.path}: {sanitize_error_message(exc)}")
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={
            "error": "Internal Server Error",
            "detail": "An unexpected server error occurred. Please check server logs.",
        },
    )


# ─── Global Pipeline & Stores ─────────────────────────────────────────────────

rag = RAGPipeline()
session_store = SessionStore()
interaction_store = InteractionStore()
feedback_store = FeedbackStore()
learning_history_store = LearningHistoryStore()
optimizer = SelfLearningOptimizer(
    feedback_store=feedback_store,
    history_store=learning_history_store,
)
# Legacy attribute retained for test compatibility
sessions: Dict[str, List[Dict[str, str]]] = {}

# ─── Request / Response Models ───────────────────────────────────────────────


class Message(BaseModel):
    role: str
    content: str

    @field_validator("role")
    @classmethod
    def validate_role(cls, v: str) -> str:
        role = v.strip().lower()
        if role not in ("user", "assistant", "system", "model"):
            raise ValueError("Role must be one of 'user', 'assistant', 'model', or 'system'")
        return role

    @field_validator("content")
    @classmethod
    def validate_content(cls, v: str) -> str:
        if not v or not v.strip():
            raise ValueError("Message content cannot be empty")
        if len(v) > MAX_INPUT_CHARS:
            raise ValueError(f"Message content exceeds maximum length of {MAX_INPUT_CHARS} characters")
        return v.strip()


class EvaluationConfig(BaseModel):
    enabled: bool = False
    scenario_id: Optional[str] = None
    expected_behavior: Optional[str] = None
    experiment: Optional[str] = None


class ChatRequest(BaseModel):
    user_id: str = Field(default="demo_user", min_length=1, max_length=64)
    session_id: str = Field(default="default", min_length=1, max_length=64)
    messages: Optional[List[Message]] = Field(default=None, max_length=50)
    message: Optional[str] = Field(default=None, max_length=MAX_INPUT_CHARS)
    use_rag: Optional[bool] = True
    use_memory: Optional[bool] = True
    evaluation: Optional[EvaluationConfig] = None

    @field_validator("user_id", "session_id")
    @classmethod
    def clean_ids(cls, v: str) -> str:
        return _validate_identifier(v, "Identifier")


class ChatResponse(BaseModel):
    interaction_id: str
    response: str
    memories_used: List[str] = Field(default_factory=list)
    rag_chunks_used: List[str] = Field(default_factory=list)
    memory_extracted: Optional[Dict[str, Any]] = None
    applied_guidance: List[str] = Field(default_factory=list)
    latency_ms: Optional[int] = None


class IngestRequest(BaseModel):
    file_path: str = Field(min_length=1, max_length=1024)


class IngestResponse(BaseModel):
    success: bool
    message: str


class FeedbackRequest(BaseModel):
    interaction_id: Optional[str] = Field(default=None, max_length=128)
    query: Optional[str] = Field(default=None, max_length=MAX_INPUT_CHARS)
    response: Optional[str] = Field(default=None, max_length=MAX_INPUT_CHARS * 2)
    rating: str
    comment: Optional[str] = Field(default=None, max_length=2000)
    user_id: Optional[str] = Field(default="demo_user", max_length=64)
    session_id: Optional[str] = Field(default="default", max_length=64)

    @field_validator("user_id", "session_id")
    @classmethod
    def validate_opt_ids(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return _validate_identifier(v, "Identifier")


class FeedbackResponse(BaseModel):
    success: bool
    feedback_id: str
    interaction_id: str
    message: str


class OptimizationTriggerRequest(BaseModel):
    limit: Optional[int] = Field(default=10, ge=1, le=100)
    use_live_llm: Optional[bool] = None


class OptimizationTriggerResponse(BaseModel):
    success: bool
    proposal: Optional[Dict[str, Any]] = None
    message: str


class GuidanceRecord(BaseModel):
    rule_id: int
    proposal_id: Optional[str] = None
    rule_text: str
    failure_category: str
    is_active: bool
    created_at: str


class GuidanceListResponse(BaseModel):
    total: int
    active_count: int
    guidance: List[GuidanceRecord] = Field(default_factory=list)


class GuidanceStatusUpdateRequest(BaseModel):
    is_active: StrictBool


class GuidanceStatusUpdateResponse(BaseModel):
    success: bool
    rule: GuidanceRecord
    message: str


class HeldOutEvaluationRequest(BaseModel):
    use_live_llm: Optional[bool] = None
    use_llm_judge: Optional[bool] = None


class GuidanceToggleRequest(BaseModel):
    is_active: bool


# ─── Routes ──────────────────────────────────────────────────────────────────

@app.get("/")
def root():
    return {
        "status": "online",
        "service": "self-learning-agent",
        "version": "2.3.0",
        "gemini_configured": is_gemini_configured(),
        "storage": "sqlite",
    }


@app.get("/health")
def health():
    db_ok = True
    try:
        db_manager.ensure_initialized()
    except Exception:
        db_ok = False
    return {
        "status": "healthy" if db_ok else "degraded",
        "database": "connected" if db_ok else "error",
        "gemini_configured": is_gemini_configured(),
    }


@app.post("/chat", response_model=ChatResponse, dependencies=[Depends(verify_api_auth), Depends(enforce_rate_limit)])
def chat(request: ChatRequest):
    """
    Main chat endpoint backed by persistent SQLite sessions, memories, RAG,
    and validated behavioral guidance.
    """
    start_time = time.perf_counter()

    if request.message and request.message.strip():
        user_msg = request.message.strip()
        if len(user_msg) > MAX_INPUT_CHARS:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Message exceeds maximum length of {MAX_INPUT_CHARS} characters.",
            )
        messages = session_store.append_messages(
            request.user_id,
            request.session_id,
            [{"role": "user", "content": user_msg}],
        )
        latest_user_msg = user_msg

    elif request.messages and len(request.messages) > 0:
        messages = [{"role": m.role, "content": m.content} for m in request.messages]
        latest_user_msg = next(
            (m["content"] for m in reversed(messages) if m["role"] == "user"),
            "",
        )
        if not latest_user_msg:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Messages array must contain at least one user message.",
            )
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Provide either a non-empty 'message' string or 'messages' list.",
        )

    # 1. Extract & save long-term memory
    extracted = None
    if request.use_memory and latest_user_msg:
        try:
            extracted = extract_memory(latest_user_msg)
            if extracted and extracted.get("should_remember") and extracted.get("content"):
                save_memory(request.user_id, extracted)
                logger.info(f"Saved memory for user {request.user_id}")
        except Exception as e:
            logger.warning(f"Memory extraction failed gracefully: {sanitize_error_message(e)}")
            extracted = None

    # 2. Retrieve relevant memories (session-aware + conflict-resolved)
    memories = []
    memories_used = []
    if request.use_memory and latest_user_msg:
        try:
            ranked = combined_rerank_search(
                user_id=request.user_id,
                query=latest_user_msg,
                top_k=5,
                session_messages=messages,
            )
            memories = [r["memory"] for r in ranked if "memory" in r]
            memories_used = [m.get("content", "") for m in memories if m.get("content")]

            for content in memories_used:
                mark_memory_used(request.user_id, content)
        except Exception as e:
            logger.warning(f"Memory retrieval failed gracefully: {sanitize_error_message(e)}")
            memories = []
            memories_used = []

    # 3. Retrieve relevant RAG document chunks
    rag_chunks = []
    rag_chunks_used = []
    if request.use_rag and latest_user_msg:
        try:
            rag_results = rag.query(latest_user_msg, top_k=3)
            rag_chunks = rag_results
            rag_chunks_used = [
                r.get("text", "")[:120] + "..." if len(r.get("text", "")) > 120 else r.get("text", "")
                for r in rag_results
            ]
        except Exception as e:
            logger.warning(f"RAG retrieval failed gracefully: {sanitize_error_message(e)}")
            rag_chunks = []
            rag_chunks_used = []

    # 4. Check model configuration & run agent with active validated guidance
    if not is_gemini_configured():
        logger.error("Request rejected: GEMINI_API_KEY is not configured.")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Gemini API is not configured. Please set GEMINI_API_KEY in your environment.",
        )

    active_guidance = learning_history_store.get_active_guidance()

    try:
        response_text = run_agent(
            messages=messages,
            memories=memories,
            rag_chunks=rag_chunks,
            guidance_rules=active_guidance,
        )
    except GeminiConfigError as ce:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=sanitize_error_message(ce),
        )
    except GeminiRateLimitError:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Model rate limit exceeded. Please retry shortly.",
        )
    except GeminiTimeoutError:
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail="Model request timed out. Please retry.",
        )
    except ValueError as ve:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=sanitize_error_message(ve),
        )
    except (GeminiAPIError, Exception) as e:
        logger.error(f"Agent execution failed: {sanitize_error_message(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to generate response from model.",
        )

    # 5. Persist assistant turn & interaction metadata
    if request.message:
        session_store.append_messages(
            request.user_id,
            request.session_id,
            [{"role": "assistant", "content": response_text}],
        )

    latency_ms = int((time.perf_counter() - start_time) * 1000)
    interaction_id = str(uuid.uuid4())

    interaction_store.record_interaction(
        interaction_id=interaction_id,
        user_id=request.user_id,
        session_id=request.session_id,
        query=latest_user_msg,
        response=response_text,
        memories_used=memories_used,
        rag_chunks_used=rag_chunks_used,
        applied_guidance=active_guidance,
        latency_ms=latency_ms,
    )

    return ChatResponse(
        interaction_id=interaction_id,
        response=response_text,
        memories_used=memories_used,
        rag_chunks_used=rag_chunks_used,
        memory_extracted=extracted,
        applied_guidance=active_guidance,
        latency_ms=latency_ms,
    )


# ─── Document Ingestion Endpoint ──────────────────────────────────────────────

@app.post("/ingest", response_model=IngestResponse, dependencies=[Depends(verify_api_auth), Depends(enforce_rate_limit)])
def ingest_document(request: IngestRequest):
    """Safely validate and ingest a document into the SQLite RAG vector store."""
    try:
        validate_ingest_path(request.file_path)
    except FileNotFoundError as fnf:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(fnf))
    except PermissionError as pe:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(pe))
    except ValueError as ve:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(ve))

    success = rag.ingest_document(request.file_path)
    if success:
        return IngestResponse(success=True, message="Document ingested successfully.")

    return IngestResponse(
        success=False,
        message="Failed to ingest document. Verify file content and model configuration.",
    )


@app.get("/documents", dependencies=[Depends(verify_api_auth)])
def list_documents():
    """List all ingested RAG documents and metadata."""
    docs = rag.list_documents()
    return {"count": len(docs), "documents": docs}


@app.delete("/documents/{filename}", dependencies=[Depends(verify_api_auth)])
def remove_document(filename: str):
    """Remove an ingested RAG document and its chunks by filename."""
    clean_name = (filename or "").strip()
    if not clean_name or "/" in clean_name or "\\" in clean_name or ".." in clean_name:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid filename.")
    deleted = rag.delete_document(clean_name)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found.")
    return {"success": True, "filename": clean_name}


# ─── Memory Endpoints ─────────────────────────────────────────────────────────

@app.get("/memories/{user_id}", dependencies=[Depends(verify_api_auth)])
def get_memories(
    user_id: str,
    limit: Optional[int] = Query(default=None, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
):
    """Returns stored memories for a given user with optional pagination."""
    try:
        clean_uid = _validate_identifier(user_id, "user_id")
    except ValueError as ve:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(ve))

    all_memories = load_memories(clean_uid)
    paginated = all_memories[offset : offset + limit] if limit is not None else all_memories[offset:]
    return {
        "user_id": clean_uid,
        "count": len(all_memories),
        "memories": paginated,
    }


@app.delete("/memories/{user_id}/{memory_id}", dependencies=[Depends(verify_api_auth)])
def remove_memory(user_id: str, memory_id: int):
    """Delete a specific memory item belonging to user_id."""
    try:
        clean_uid = _validate_identifier(user_id, "user_id")
    except ValueError as ve:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(ve))

    deleted = delete_memory(clean_uid, memory_id=memory_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Memory not found.")
    return {"success": True, "user_id": clean_uid, "deleted_id": memory_id}


# ─── Feedback & Self-Learning Endpoints ───────────────────────────────────────

@app.post("/feedback", response_model=FeedbackResponse, dependencies=[Depends(verify_api_auth)])
def submit_feedback(request: FeedbackRequest):
    """
    Submits explicit user feedback (positive, negative, or neutral) on an interaction.
    Resolves persistent interaction context by interaction_id when provided and
    prevents duplicate submissions for the same interaction.
    """
    interaction = interaction_store.get_interaction(request.interaction_id) if request.interaction_id else None
    interaction_data = interaction or {}

    query = request.query or interaction_data.get("query")
    response = request.response or interaction_data.get("response")

    if not query or not response:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Feedback must include a query and response, or reference a valid interaction_id.",
        )

    try:
        entry = feedback_store.record_feedback(
            query=query,
            response=response,
            rating=request.rating,
            user_id=request.user_id or interaction_data.get("user_id", "demo_user"),
            session_id=request.session_id or interaction_data.get("session_id", "default"),
            interaction_id=request.interaction_id,
            memories_used=interaction_data.get("memories_used", []),
            rag_chunks_used=interaction_data.get("rag_chunks_used", []),
            applied_guidance=interaction_data.get("applied_guidance", []),
            comment=request.comment,
        )
        return FeedbackResponse(
            success=True,
            feedback_id=entry["feedback_id"],
            interaction_id=entry["interaction_id"],
            message=f"Feedback recorded successfully with rating '{entry['rating']}'.",
        )
    except DuplicateFeedbackError as dfe:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(dfe))
    except ValueError as ve:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(ve))


@app.get("/feedback")
def list_feedback(
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
):
    """List recorded feedback entries with pagination and aggregate statistics."""
    stats = feedback_store.get_feedback_stats()
    all_feedbacks = feedback_store.load_feedback()
    sliced = all_feedbacks[offset : offset + limit]
    return {
        "total": stats["total_feedback"],
        "stats": stats,
        "feedback": sliced,
    }


@app.post("/learning/optimize", response_model=OptimizationTriggerResponse, dependencies=[Depends(verify_api_auth), Depends(enforce_rate_limit)])
def trigger_learning_optimization(request: OptimizationTriggerRequest = OptimizationTriggerRequest()):
    """
    Triggers the controlled feedback-driven self-learning optimization pipeline:
    1. Clusters negative feedback and identifies recurring weaknesses.
    2. Generates candidate behavioral guidance.
    3. Executes before-vs-after response evaluation across independent scenarios.
    4. Accepts, rejects, or marks inconclusive and persists full audit trail.
    """
    proposal = optimizer.generate_proposal_from_feedback(
        limit=request.limit or 10,
        use_live_llm=request.use_live_llm,
    )
    if not proposal:
        return OptimizationTriggerResponse(
            success=False,
            proposal=None,
            message="No negative feedback available or no proposal could be generated.",
        )

    status_str = proposal.get("status", "unknown")
    return OptimizationTriggerResponse(
        success=True,
        proposal=proposal,
        message=f"Improvement proposal generated and marked '{status_str}' via before-vs-after validation.",
    )


@app.get("/learning/history")
def get_learning_history(
    limit: Optional[int] = Query(default=None, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
):
    """
    Returns learning effectiveness metrics, active validated guidelines,
    rejected rules, and the full proposal validation audit log.
    """
    fb_stats = feedback_store.get_feedback_stats()
    total_interactions = interaction_store.count_interactions()
    stats = learning_history_store.get_statistics(
        feedback_stats=fb_stats,
        total_interactions=total_interactions,
    )
    guidance = learning_history_store.get_active_guidance()
    guidance_records = learning_history_store.list_guidance()
    rejected_rules = learning_history_store.get_rejected_rules()
    proposals = learning_history_store.get_proposals(limit=limit, offset=offset)

    return {
        "statistics": stats,
        "active_guidance": guidance,
        "guidance_records": guidance_records,
        "rejected_rules": rejected_rules,
        "proposals": proposals,
    }


<<<<<<< HEAD
@app.get("/learning/guidance", response_model=GuidanceListResponse)
def list_guidance_records(
    active_only: bool = Query(default=False),
):
    """List learned behavioral guidance rules stored in active_guidance with activation state."""
    records = learning_history_store.get_guidance_records(include_inactive=not active_only)
    active_count = sum(1 for r in records if r.get("is_active"))
    return GuidanceListResponse(
        total=len(records),
        active_count=active_count,
        guidance=records,
    )


@app.patch(
    "/learning/guidance/{rule_id}",
    response_model=GuidanceStatusUpdateResponse,
    dependencies=[Depends(verify_api_auth)],
)
def update_guidance_status(
    request: GuidanceStatusUpdateRequest,
    rule_id: int = Path(..., ge=1),
):
    """Activate or deactivate an existing behavioral guidance rule by rule_id."""
    try:
        updated = learning_history_store.set_guidance_active(rule_id, request.is_active)
    except ValueError as ve:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(ve))

    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Guidance rule {rule_id} not found.",
        )

    state_label = "activated" if updated["is_active"] else "deactivated"
    return GuidanceStatusUpdateResponse(
        success=True,
        rule=updated,
        message=f"Guidance rule {rule_id} {state_label}.",
    )
=======
@app.get("/learning/guidance")
def list_guidance_rules(active_only: bool = Query(default=False)):
    """List validated behavioral guidelines with activation status and rule IDs."""
    rules = learning_history_store.list_guidance(active_only=active_only)
    return {
        "count": len(rules),
        "guidance": rules,
    }


def _update_guidance_status(rule_id: int, is_active: bool) -> Dict[str, Any]:
    updated = learning_history_store.set_guidance_active(rule_id, is_active)
    if not updated:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Guidance rule not found.")
    return {"success": True, "rule": updated}


@app.patch("/learning/guidance/{rule_id}", dependencies=[Depends(verify_api_auth)])
def set_guidance_status(rule_id: int, request: GuidanceToggleRequest):
    """Activate or deactivate a validated behavioral guideline by rule_id."""
    return _update_guidance_status(rule_id, request.is_active)


@app.post("/learning/guidance/{rule_id}/activate", dependencies=[Depends(verify_api_auth)])
def activate_guidance_rule(rule_id: int):
    """Activate a validated behavioral guideline by rule_id."""
    return _update_guidance_status(rule_id, True)


@app.post("/learning/guidance/{rule_id}/deactivate", dependencies=[Depends(verify_api_auth)])
def deactivate_guidance_rule(rule_id: int):
    """Deactivate a validated behavioral guideline by rule_id without deleting audit history."""
    return _update_guidance_status(rule_id, False)
>>>>>>> 63854f8 (fix: complete backend integration and guidance management)


# ─── Session Persistence Endpoints ────────────────────────────────────────────

@app.get("/sessions/{user_id}", dependencies=[Depends(verify_api_auth)])
def list_user_sessions(
    user_id: str,
    limit: int = Query(default=20, ge=1, le=100),
):
    """List persisted conversation sessions for a user."""
    try:
        clean_uid = _validate_identifier(user_id, "user_id")
    except ValueError as ve:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(ve))

    sessions_list = session_store.list_sessions(clean_uid, limit=limit)
    return {
        "user_id": clean_uid,
        "count": len(sessions_list),
        "sessions": sessions_list,
    }


@app.get("/sessions/{user_id}/{session_id}", dependencies=[Depends(verify_api_auth)])
def get_session_messages(user_id: str, session_id: str):
    """Retrieve persisted conversation messages for a specific user session."""
    try:
        clean_uid = _validate_identifier(user_id, "user_id")
        clean_sid = _validate_identifier(session_id, "session_id")
    except ValueError as ve:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(ve))

    msgs = session_store.get_messages(clean_uid, clean_sid)
    return {
        "user_id": clean_uid,
        "session_id": clean_sid,
        "count": len(msgs),
        "messages": msgs,
    }


@app.delete("/sessions/{user_id}/{session_id}", dependencies=[Depends(verify_api_auth)])
def remove_session(user_id: str, session_id: str):
    """Delete a persisted conversation session."""
    try:
        clean_uid = _validate_identifier(user_id, "user_id")
        clean_sid = _validate_identifier(session_id, "session_id")
    except ValueError as ve:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(ve))

    deleted = session_store.delete_session(clean_uid, clean_sid)
    return {"success": deleted, "user_id": clean_uid, "session_id": clean_sid}


# ─── Live Evaluation Endpoints ────────────────────────────────────────────────

@app.get("/evaluation/retrieval")
def run_live_retrieval_evaluation():
    """
    Execute live baseline vs. contextual memory retrieval evaluation over
    evaluations/scenarios.json in an isolated temporary store and return
    accuracy plus Precision@3, Recall@3, MRR, and Hit Rate.
    """
    import json
    import tempfile
    from backend.evaluation.metrics import evaluate_retrieval

    scenarios = optimizer.evaluator.load_scenarios()
    if not scenarios:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Evaluation scenarios file not found.")

    tmp_fd, tmp_mem = tempfile.mkstemp(prefix="live_ret_", suffix=".json")
    os.close(tmp_fd)
    results = []
    try:
        for sc in scenarios:
            uid_b = f"live_b_{sc['id']}"
            uid_c = f"live_c_{sc['id']}"
            for mem in sc.get("memories", []):
                save_memory(uid_b, mem, file_path=tmp_mem)
                save_memory(uid_c, mem, file_path=tmp_mem)

            with open(tmp_mem, "r", encoding="utf-8") as f:
                mem_data = json.load(f)

            # Isolated baseline search
            q_words_raw = set(sc["query"].lower().split())
            b_scored = []
            for m in mem_data.get(uid_b, []):
                overlap = len(q_words_raw & set(m.get("content", "").lower().split()))
                if overlap > 0:
                    b_scored.append((overlap, m))
            b_scored.sort(key=lambda x: x[0], reverse=True)
            baseline_res = [m for _, m in b_scored[:5]]

            # Isolated contextual search
            contextual_res = optimizer.response_evaluator._retrieve_isolated(uid_c, sc["query"], tmp_mem)

            results.append({
                "id": sc["id"],
                "description": sc.get("description", ""),
                "query": sc["query"],
                "expected_memory": sc.get("expected_memory"),
                "baseline": baseline_res,
                "contextual": contextual_res,
            })
    finally:
        if os.path.exists(tmp_mem):
            try:
                os.remove(tmp_mem)
            except OSError:
                pass

    metrics = evaluate_retrieval(results)
    return {
        "metrics": metrics,
        "results": results,
    }


@app.post("/evaluation/held-out", dependencies=[Depends(verify_api_auth)])
def run_held_out_evaluation(
<<<<<<< HEAD
=======
    use_live_llm: Optional[bool] = None,
    use_llm_judge: Optional[bool] = None,
>>>>>>> 63854f8 (fix: complete backend integration and guidance management)
    request: Optional[HeldOutEvaluationRequest] = Body(default=None),
    use_live_llm: Optional[bool] = Query(default=None),
    use_llm_judge: Optional[bool] = Query(default=None),
):
    """
    Evaluate current active learned guidelines against baseline (no guidance)
    on the independent held-out scenario suite (evaluations/held_out_scenarios.json).
    """
    import json
    held_out_path = "evaluations/held_out_scenarios.json"
    if not os.path.exists(held_out_path):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Held-out scenarios dataset not found.")

    with open(held_out_path, "r", encoding="utf-8") as f:
        scenarios = json.load(f)

<<<<<<< HEAD
    effective_use_live_llm: Optional[bool] = None
=======
    effective_llm = use_live_llm if use_live_llm is not None else use_llm_judge
>>>>>>> 63854f8 (fix: complete backend integration and guidance management)
    if request is not None:
        if request.use_live_llm is not None:
            effective_use_live_llm = request.use_live_llm
        elif request.use_llm_judge is not None:
            effective_use_live_llm = request.use_llm_judge
    if effective_use_live_llm is None:
        effective_use_live_llm = use_live_llm if use_live_llm is not None else use_llm_judge

    active_rules = learning_history_store.get_active_guidance()
    report = optimizer.response_evaluator.evaluate_held_out_suite(
        scenarios=scenarios,
        active_rules=active_rules,
        use_live_llm=effective_use_live_llm,
    )
    report["active_guidance_count"] = len(active_rules)
    report["active_guidance"] = active_rules
    return report
