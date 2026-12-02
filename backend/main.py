import time
import os
import uuid
import logging
from typing import List, Optional, Dict, Any

from fastapi import FastAPI, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, Field, field_validator

from backend.config import is_gemini_configured
from backend.agent.agent import run_agent
from backend.memory.memory_extractor import extract_memory
from backend.memory.memory_store import save_memory, load_memories, mark_memory_used
from backend.retrieval.semantic_search import combined_rerank_search
from backend.rag.rag_pipeline import RAGPipeline
from backend.learning.feedback_store import FeedbackStore, InteractionStore, DuplicateFeedbackError
from backend.learning.learning_history import LearningHistoryStore
from backend.learning.self_learning import SelfLearningOptimizer

# ─── Logging Setup ────────────────────────────────────────────────────────────

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s"
)
logger = logging.getLogger("self_learning_agent.api")

# ─── FastAPI App ──────────────────────────────────────────────────────────────

app = FastAPI(
    title="Self-Learning Personal AI Agent",
    description="An AI agent backend featuring memory extraction, contextual retrieval, RAG, feedback-driven learning, and validation.",
    version="2.2.0"
)

# ─── CORS ─────────────────────────────────────────────────────────────────────

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:3000",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ─── Exception Handlers ───────────────────────────────────────────────────────

@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    logger.warning(f"Request validation error on {request.url.path}: {exc}")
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
            "detail": errors
        }
    )


@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException):
    return JSONResponse(
        status_code=exc.status_code,
        content={
            "error": "Request Error",
            "detail": exc.detail
        }
    )


@app.exception_handler(Exception)
async def general_exception_handler(request: Request, exc: Exception):
    logger.error(f"Unhandled exception on {request.url.path}: {exc}", exc_info=True)
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={
            "error": "Internal Server Error",
            "detail": "An unexpected server error occurred. Please check server logs."
        }
    )

# ─── Global Pipeline & Stores ─────────────────────────────────────────────────

rag = RAGPipeline()
interaction_store = InteractionStore()
feedback_store = FeedbackStore()
learning_history_store = LearningHistoryStore()
optimizer = SelfLearningOptimizer(
    feedback_store=feedback_store,
    history_store=learning_history_store,
)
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
        return v.strip()


class EvaluationConfig(BaseModel):
    enabled: bool = False
    scenario_id: Optional[str] = None
    expected_behavior: Optional[str] = None
    experiment: Optional[str] = None


class ChatRequest(BaseModel):
    user_id: str = Field(default="demo_user", min_length=1)
    session_id: str = Field(default="default", min_length=1)
    messages: Optional[List[Message]] = None
    message: Optional[str] = None
    use_rag: Optional[bool] = True
    use_memory: Optional[bool] = True
    evaluation: Optional[EvaluationConfig] = None

    @field_validator("user_id", "session_id")
    @classmethod
    def clean_ids(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Identifier cannot be blank")
        return cleaned


class ChatResponse(BaseModel):
    interaction_id: str
    response: str
    memories_used: List[str] = Field(default_factory=list)
    rag_chunks_used: List[str] = Field(default_factory=list)
    memory_extracted: Optional[Dict[str, Any]] = None
    applied_guidance: List[str] = Field(default_factory=list)
    latency_ms: Optional[int] = None


class IngestRequest(BaseModel):
    file_path: str = Field(min_length=1)


class IngestResponse(BaseModel):
    success: bool
    message: str


class FeedbackRequest(BaseModel):
    interaction_id: Optional[str] = None
    query: Optional[str] = None
    response: Optional[str] = None
    rating: str
    comment: Optional[str] = None
    user_id: Optional[str] = "demo_user"
    session_id: Optional[str] = "default"


class FeedbackResponse(BaseModel):
    success: bool
    feedback_id: str
    interaction_id: str
    message: str


class OptimizationTriggerRequest(BaseModel):
    limit: Optional[int] = Field(default=10, ge=1, le=100)


class OptimizationTriggerResponse(BaseModel):
    success: bool
    proposal: Optional[Dict[str, Any]] = None
    message: str


# ─── Routes ──────────────────────────────────────────────────────────────────

@app.get("/")
def root():
    return {
        "status": "online",
        "service": "self-learning-agent",
        "version": "2.2.0",
        "gemini_configured": is_gemini_configured()
    }


@app.get("/health")
def health():
    return {
        "status": "healthy",
        "gemini_configured": is_gemini_configured()
    }


@app.post("/chat", response_model=ChatResponse)
def chat(request: ChatRequest):
    """
    Main chat endpoint.
    1. Validate input & manage session history
    2. Extract & store long-term memory
    3. Retrieve relevant memories & mark usage
    4. Retrieve relevant RAG document chunks
    5. Apply validated behavioral guidelines & run Gemini agent
    6. Persist interaction for feedback tracking
    """
    start_time = time.perf_counter()

    if request.message and request.message.strip():
        user_msg = request.message.strip()
        if request.session_id not in sessions:
            sessions[request.session_id] = []
        sessions[request.session_id].append({"role": "user", "content": user_msg})
        messages = sessions[request.session_id]
        latest_user_msg = user_msg

    elif request.messages and len(request.messages) > 0:
        messages = [{"role": m.role, "content": m.content} for m in request.messages]
        latest_user_msg = next(
            (m["content"] for m in reversed(messages) if m["role"] == "user"),
            ""
        )
        if not latest_user_msg:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Messages array must contain at least one user message."
            )
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Provide either a non-empty 'message' string or 'messages' list."
        )

    # 1. Extract and save long-term memory
    extracted = None
    if request.use_memory and latest_user_msg:
        try:
            extracted = extract_memory(latest_user_msg)
            if extracted and extracted.get("should_remember") and extracted.get("content"):
                save_memory(request.user_id, extracted)
                logger.info(f"Saved memory for user {request.user_id}: {extracted.get('content')}")
        except Exception as e:
            logger.warning(f"Memory extraction failed gracefully: {e}")
            extracted = None

    # 2. Retrieve relevant memories
    memories = []
    memories_used = []
    if request.use_memory and latest_user_msg:
        try:
            ranked = combined_rerank_search(
                user_id=request.user_id,
                query=latest_user_msg,
                top_k=5
            )
            memories = [r["memory"] for r in ranked if "memory" in r]
            memories_used = [m.get("content", "") for m in memories if m.get("content")]

            for content in memories_used:
                mark_memory_used(request.user_id, content)
        except Exception as e:
            logger.warning(f"Memory retrieval failed gracefully: {e}")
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
            logger.warning(f"RAG retrieval failed gracefully: {e}")
            rag_chunks = []
            rag_chunks_used = []

    # 4. Check model configuration & run agent with active accepted guidance
    if not is_gemini_configured():
        logger.error("Request rejected: GEMINI_API_KEY is not configured.")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Gemini API is not configured. Please set GEMINI_API_KEY in your environment."
        )

    active_guidance = learning_history_store.get_active_guidance()

    try:
        response_text = run_agent(
            messages=messages,
            memories=memories,
            rag_chunks=rag_chunks,
            guidance_rules=active_guidance,
        )
    except ValueError as ve:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(ve)
        )
    except Exception as e:
        logger.error(f"Agent execution failed: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to generate response from model."
        )

    # 5. Update session history & persist interaction metadata
    if request.message:
        sessions[request.session_id].append({"role": "assistant", "content": response_text})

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

@app.post("/ingest", response_model=IngestResponse)
def ingest_document(request: IngestRequest):
    """Ingest a document into the RAG vector store."""
    if not os.path.exists(request.file_path):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"File not found: {request.file_path}"
        )

    success = rag.ingest_document(request.file_path)
    if success:
        return IngestResponse(
            success=True,
            message="Document ingested successfully."
        )

    return IngestResponse(
        success=False,
        message="Failed to ingest document. Verify file content and model configuration."
    )


# ─── Memory Endpoints ─────────────────────────────────────────────────────────

@app.get("/memories/{user_id}")
def get_memories(user_id: str):
    """Returns all stored memories for a given user."""
    clean_uid = user_id.strip()
    if not clean_uid:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="User ID cannot be blank."
        )

    memories = load_memories(clean_uid)
    return {
        "user_id": clean_uid,
        "count": len(memories),
        "memories": memories
    }


# ─── Feedback & Self-Learning Endpoints ───────────────────────────────────────

@app.post("/feedback", response_model=FeedbackResponse)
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
            detail="Feedback must include a query and response, or reference a valid interaction_id."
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
            message=f"Feedback recorded successfully with rating '{entry['rating']}'."
        )
    except DuplicateFeedbackError as dfe:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(dfe)
        )
    except ValueError as ve:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(ve)
        )


@app.get("/feedback")
def list_feedback(limit: int = 50):
    """List recent feedback entries and aggregate counts."""
    feedbacks = feedback_store.load_feedback()
    stats = feedback_store.get_feedback_stats()
    return {
        "total": len(feedbacks),
        "stats": stats,
        "feedback": feedbacks[-limit:]
    }


@app.post("/learning/optimize", response_model=OptimizationTriggerResponse)
def trigger_learning_optimization(request: OptimizationTriggerRequest = OptimizationTriggerRequest()):
    """
    Triggers the feedback-driven self-learning optimization pipeline:
    1. Analyzes negative feedback.
    2. Generates candidate behavioral guidance.
    3. Validates candidate against independent evaluation scenarios (baseline vs candidate).
    4. Accepts only if regression-free and measurably validated; records full audit log.
    """
    proposal = optimizer.generate_proposal_from_feedback(limit=request.limit or 10)
    if not proposal:
        return OptimizationTriggerResponse(
            success=False,
            proposal=None,
            message="No negative feedback available or no proposal could be generated."
        )

    status_str = proposal.get("status", "unknown")
    return OptimizationTriggerResponse(
        success=True,
        proposal=proposal,
        message=f"Improvement proposal generated and {status_str} via benchmark validation."
    )


@app.get("/learning/history")
def get_learning_history():
    """
    Returns comprehensive learning statistics, active validated guidelines,
    rejected rules, and the full proposal validation audit log.
    """
    fb_stats = feedback_store.get_feedback_stats()
    total_interactions = interaction_store.count_interactions()
    stats = learning_history_store.get_statistics(
        feedback_stats=fb_stats,
        total_interactions=total_interactions,
    )
    guidance = learning_history_store.get_active_guidance()
    rejected_rules = learning_history_store.get_rejected_rules()
    proposals = learning_history_store.get_proposals()

    return {
        "statistics": stats,
        "active_guidance": guidance,
        "rejected_rules": rejected_rules,
        "proposals": proposals,
    }
