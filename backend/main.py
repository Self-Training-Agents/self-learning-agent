import hmac
import ipaddress
import logging
import math
import os
import re
import secrets
import threading
import time
import uuid
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any, Deque, Dict, List, Optional, Tuple

from fastapi import Body, Cookie, Depends, FastAPI, Header, HTTPException, Path, Query, Request, Response, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, StrictBool, field_validator

from backend.agent.agent import run_agent
from backend.auth import (
    AuthTokenError,
    DuplicateEmailError,
    auth_service,
)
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
    get_api_auth_token,
    get_jwt_refresh_ttl_seconds,
    get_trusted_proxies,
    is_auth_required,
    is_gemini_configured,
    is_production_environment,
    is_valid_api_auth_token,
    sanitize_error_message,
    validate_security_config,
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
    validate_security_config()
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

    def check(self, key: str) -> Optional[Tuple[int, int, int]]:
        max_req = int(os.getenv("RATE_LIMIT_REQUESTS", RATE_LIMIT_REQUESTS))
        window = int(os.getenv("RATE_LIMIT_WINDOW_SECONDS", RATE_LIMIT_WINDOW_SECONDS))
        if max_req <= 0 or window <= 0:
            return None

        now = time.monotonic()
        cutoff = now - window
        with self._lock:
            if len(self._buckets) > 1024:
                stale_keys = [
                    k for k, bucket in self._buckets.items()
                    if not bucket or bucket[-1] <= cutoff
                ]
                for k in stale_keys:
                    del self._buckets[k]

            dq = self._buckets[key]
            while dq and dq[0] <= cutoff:
                dq.popleft()
            if len(dq) >= max_req:
                retry_after = max(1, int(math.ceil(window - (now - dq[0]))))
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Rate limit exceeded. Please retry later.",
                    headers={
                        "Retry-After": str(retry_after),
                        "X-RateLimit-Limit": str(max_req),
                        "X-RateLimit-Remaining": "0",
                        "X-RateLimit-Reset": str(retry_after),
                    },
                )
            dq.append(now)
            remaining = max(0, max_req - len(dq))
            reset_after = max(1, int(math.ceil(window - (now - dq[0]))))
            return max_req, remaining, reset_after


rate_limiter = SlidingWindowRateLimiter()


def _is_trusted_proxy(ip_str: str) -> bool:
    """Return True if the direct peer IP belongs to configured TRUSTED_PROXIES."""
    if not ip_str:
        return False
    trusted = get_trusted_proxies()
    if not trusted:
        return False
    try:
        addr = ipaddress.ip_address(ip_str.strip())
    except ValueError:
        return False
    return any(addr in net for net in trusted)


def get_client_ip(request: Request) -> str:
    """
    Identify the client IP safely for rate limiting.
    Forwarded headers (X-Forwarded-For / X-Real-IP) are ONLY trusted when the
    direct TCP peer is listed in TRUSTED_PROXIES, preventing header spoofing.
    """
    peer_ip = request.client.host if request.client and request.client.host else "unknown"
    if not _is_trusted_proxy(peer_ip):
        return peer_ip

    xff = request.headers.get("X-Forwarded-For", "").strip()
    if xff:
        # Walk right-to-left through proxies, returning the first untrusted valid IP
        hops = [part.strip() for part in xff.split(",") if part.strip()]
        for hop in reversed(hops):
            try:
                ipaddress.ip_address(hop)
            except ValueError:
                continue
            if not _is_trusted_proxy(hop):
                return hop
        # If all hops were trusted proxies, use the left-most valid IP
        for hop in hops:
            try:
                ipaddress.ip_address(hop)
                return hop
            except ValueError:
                continue

    x_real_ip = request.headers.get("X-Real-IP", "").strip()
    if x_real_ip:
        try:
            ipaddress.ip_address(x_real_ip)
            return x_real_ip
        except ValueError:
            pass

    return peer_ip


def enforce_rate_limit(request: Request, response: Response) -> None:
    client_ip = get_client_ip(request)
    rate_info = rate_limiter.check(client_ip)
    if rate_info is not None:
        limit, remaining, reset_after = rate_info
        response.headers["X-RateLimit-Limit"] = str(limit)
        response.headers["X-RateLimit-Remaining"] = str(remaining)
        response.headers["X-RateLimit-Reset"] = str(reset_after)


# ─── API Authentication Dependency ────────────────────────────────────────────

REFRESH_COOKIE_NAME = "sla_refresh_token"
CSRF_COOKIE_NAME = "sla_csrf_token"


@dataclass(frozen=True)
class AuthContext:
    """Verified authentication context derived from server-validated credentials."""
    authenticated: bool
    auth_mode: str  # "jwt" | "legacy_dev_token" | "dev_open"
    user_id: Optional[str] = None
    email: Optional[str] = None
    role: str = "user"
    jti: Optional[str] = None


def verify_api_auth(
    authorization: Optional[str] = Header(default=None),
    x_api_key: Optional[str] = Header(default=None),
) -> AuthContext:
    """
    Authenticate requests via per-user JWT Bearer tokens.
    - Production/staging: strictly requires a valid non-revoked JWT access token.
      Shared API_AUTH_TOKEN is never accepted in production/staging.
    - Development: verifies JWT when supplied; supports legacy API_AUTH_TOKEN and
      open local demo mode ONLY when AUTH_REQUIRED is not enabled.
    """
    bearer_token = ""
    if authorization and authorization.lower().startswith("bearer "):
        bearer_token = authorization[7:].strip()

    if is_production_environment():
        if not bearer_token:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Authentication required.",
                headers={"WWW-Authenticate": "Bearer"},
            )
        try:
            claims = auth_service.decode_access_token(bearer_token)
        except AuthTokenError as exc:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=str(exc),
                headers={"WWW-Authenticate": "Bearer"},
            ) from exc
        return AuthContext(
            authenticated=True,
            auth_mode="jwt",
            user_id=claims["user_id"],
            email=claims["email"],
            role=claims["role"],
            jti=claims["jti"],
        )

    configured_legacy_token = get_api_auth_token()

    if bearer_token:
        if is_valid_api_auth_token(configured_legacy_token) and hmac.compare_digest(
            bearer_token.encode("utf-8"), configured_legacy_token.encode("utf-8")
        ):
            return AuthContext(authenticated=True, auth_mode="legacy_dev_token", user_id=None)

        try:
            claims = auth_service.decode_access_token(bearer_token)
        except AuthTokenError as exc:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=str(exc),
                headers={"WWW-Authenticate": "Bearer"},
            ) from exc
        return AuthContext(
            authenticated=True,
            auth_mode="jwt",
            user_id=claims["user_id"],
            email=claims["email"],
            role=claims["role"],
            jti=claims["jti"],
        )

    if x_api_key:
        if is_valid_api_auth_token(configured_legacy_token) and hmac.compare_digest(
            x_api_key.strip().encode("utf-8"), configured_legacy_token.encode("utf-8")
        ):
            return AuthContext(authenticated=True, auth_mode="legacy_dev_token", user_id=None)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing authentication credentials.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    if is_auth_required() or is_valid_api_auth_token(configured_legacy_token):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing authentication credentials.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    return AuthContext(authenticated=False, auth_mode="dev_open", user_id=None)


def _resolve_authorized_user(
    auth: AuthContext,
    requested_user_id: Optional[str] = None,
    default_dev_user: str = "demo_user",
) -> str:
    """
    Derive authoritative user_id from AuthContext in JWT mode and block any attempt
    to manipulate user_id to access another user's resources.
    """
    if auth.auth_mode == "jwt":
        if not auth.user_id:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid authentication subject.",
                headers={"WWW-Authenticate": "Bearer"},
            )
        if requested_user_id is not None and requested_user_id.strip() != auth.user_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Forbidden: cannot access or modify another user's resources.",
            )
        return auth.user_id

    return (requested_user_id or default_dev_user).strip()


def _scope_user_for_shared_endpoint(auth: AuthContext) -> Optional[str]:
    """Return strict user_id in JWT mode, or None for local unauthenticated dev pool."""
    if auth.auth_mode == "jwt":
        if not auth.user_id:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid authentication subject.",
            )
        return auth.user_id
    return None


def _scope_user_for_rag(auth: AuthContext) -> str:
    """Return strict user_id in JWT mode, or 'demo_user' in local dev mode."""
    if auth.auth_mode == "jwt":
        if not auth.user_id:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid authentication subject.",
            )
        return auth.user_id
    return "demo_user"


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
    user_id: Optional[str] = Field(default=None, min_length=1, max_length=64)
    session_id: str = Field(default="default", min_length=1, max_length=64)
    messages: Optional[List[Message]] = Field(default=None, max_length=50)
    message: Optional[str] = Field(default=None, max_length=MAX_INPUT_CHARS)
    use_rag: Optional[bool] = True
    use_memory: Optional[bool] = True
    evaluation: Optional[EvaluationConfig] = None

    @field_validator("user_id")
    @classmethod
    def clean_uid(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return _validate_identifier(v, "Identifier")

    @field_validator("session_id")
    @classmethod
    def clean_sid(cls, v: str) -> str:
        return _validate_identifier(v, "Identifier")


class AuthCredentialsRequest(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=1, max_length=128)


class RefreshRequest(BaseModel):
    refresh_token: Optional[str] = Field(default=None, max_length=512)


class LogoutRequest(BaseModel):
    refresh_token: Optional[str] = Field(default=None, max_length=512)


class AuthUserProfile(BaseModel):
    user_id: str
    email: str
    role: str = "user"
    created_at: Optional[str] = None


class AuthSessionResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in: int
    user: AuthUserProfile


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
    user_id: Optional[str] = Field(default=None, max_length=64)
    session_id: Optional[str] = Field(default=None, max_length=64)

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
    count: int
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


# ─── Routes ──────────────────────────────────────────────────────────────────

def _set_auth_cookies(response: Response, refresh_token: str) -> str:
    """Attach HttpOnly refresh cookie and double-submit CSRF cookie."""
    secure_cookie = is_production_environment()
    max_age = get_jwt_refresh_ttl_seconds()
    csrf_token = secrets.token_urlsafe(32)
    response.set_cookie(
        key=REFRESH_COOKIE_NAME,
        value=refresh_token,
        httponly=True,
        secure=secure_cookie,
        samesite="lax",
        path="/auth",
        max_age=max_age,
    )
    response.set_cookie(
        key=CSRF_COOKIE_NAME,
        value=csrf_token,
        httponly=False,
        secure=secure_cookie,
        samesite="lax",
        path="/",
        max_age=max_age,
    )
    return csrf_token


def _clear_auth_cookies(response: Response) -> None:
    response.delete_cookie(key=REFRESH_COOKIE_NAME, path="/auth")
    response.delete_cookie(key=CSRF_COOKIE_NAME, path="/")


@app.get("/")
def root():
    return {
        "status": "online",
        "service": "self-learning-agent",
        "version": "2.4.0",
        "gemini_configured": is_gemini_configured(),
        "storage": "sqlite",
        "auth_required": is_auth_required(),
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
        "auth_required": is_auth_required(),
    }


# ─── Multi-User Authentication Endpoints ──────────────────────────────────────

@app.post("/auth/register", response_model=AuthSessionResponse, status_code=status.HTTP_201_CREATED, dependencies=[Depends(enforce_rate_limit)])
def register(request: AuthCredentialsRequest, response: Response):
    """Register a new user with Argon2 password hashing and issue session tokens."""
    try:
        user = auth_service.register_user(request.email, request.password)
    except DuplicateEmailError as dup:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(dup))
    except ValueError as ve:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(ve))

    session = auth_service.issue_session_tokens(user)
    _set_auth_cookies(response, session["refresh_token"])
    return AuthSessionResponse(
        access_token=session["access_token"],
        token_type=session["token_type"],
        expires_in=session["expires_in"],
        user=AuthUserProfile(**user),
    )


@app.post("/auth/login", response_model=AuthSessionResponse, dependencies=[Depends(enforce_rate_limit)])
def login(request: AuthCredentialsRequest, response: Response):
    """Authenticate an existing user with constant-time Argon2 verification."""
    user = auth_service.authenticate_user(request.email, request.password)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    session = auth_service.issue_session_tokens(user)
    _set_auth_cookies(response, session["refresh_token"])
    return AuthSessionResponse(
        access_token=session["access_token"],
        token_type=session["token_type"],
        expires_in=session["expires_in"],
        user=AuthUserProfile(**user),
    )


@app.post("/auth/refresh", response_model=AuthSessionResponse, dependencies=[Depends(enforce_rate_limit)])
def refresh_auth_session(
    response: Response,
    body: Optional[RefreshRequest] = Body(default=None),
    sla_refresh_token: Optional[str] = Cookie(default=None),
    sla_csrf_token: Optional[str] = Cookie(default=None),
    x_csrf_token: Optional[str] = Header(default=None),
):
    """Rotate refresh token and issue a fresh short-lived JWT access token."""
    raw_token = (body.refresh_token if body and body.refresh_token else None)
    used_cookie = False
    if not raw_token and sla_refresh_token:
        raw_token = sla_refresh_token
        used_cookie = True

    if used_cookie:
        if (
            not sla_csrf_token
            or not x_csrf_token
            or not hmac.compare_digest(x_csrf_token.strip().encode("utf-8"), sla_csrf_token.strip().encode("utf-8"))
        ):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="CSRF verification failed.",
            )

    if not raw_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing refresh token.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    try:
        rotated = auth_service.rotate_refresh_token(raw_token)
    except AuthTokenError as exc:
        _clear_auth_cookies(response)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=str(exc),
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc

    _set_auth_cookies(response, rotated["refresh_token"])
    return AuthSessionResponse(
        access_token=rotated["access_token"],
        token_type=rotated["token_type"],
        expires_in=rotated["expires_in"],
        user=AuthUserProfile(**rotated["user"]),
    )


@app.post("/auth/logout")
def logout(
    response: Response,
    body: Optional[LogoutRequest] = Body(default=None),
    authorization: Optional[str] = Header(default=None),
    sla_refresh_token: Optional[str] = Cookie(default=None),
    sla_csrf_token: Optional[str] = Cookie(default=None),
    x_csrf_token: Optional[str] = Header(default=None),
):
    """Revoke active refresh token family and access token JTI, and clear auth cookies."""
    access_token = ""
    if authorization and authorization.lower().startswith("bearer "):
        access_token = authorization[7:].strip()

    raw_refresh = body.refresh_token if body and body.refresh_token else sla_refresh_token
    if sla_refresh_token and not (body and body.refresh_token) and not access_token:
        if (
            not sla_csrf_token
            or not x_csrf_token
            or not hmac.compare_digest(x_csrf_token.strip().encode("utf-8"), sla_csrf_token.strip().encode("utf-8"))
        ):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="CSRF verification failed.",
            )

    auth_service.revoke_credentials(
        raw_refresh_token=raw_refresh,
        access_token=access_token or None,
    )
    _clear_auth_cookies(response)
    return {"success": True, "message": "Logged out successfully."}


@app.get("/auth/me", response_model=AuthUserProfile)
def get_authenticated_me(auth: AuthContext = Depends(verify_api_auth)):
    """Return ONLY the verified authenticated user's profile information."""
    if auth.auth_mode != "jwt" or not auth.user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User authentication required.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    profile = auth_service.get_user_profile(auth.user_id)
    if not profile:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authenticated user not found.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return AuthUserProfile(**profile)


@app.post("/chat", response_model=ChatResponse, dependencies=[Depends(enforce_rate_limit)])
def chat(request: ChatRequest, auth: AuthContext = Depends(verify_api_auth)):
    """
    Main chat endpoint backed by persistent SQLite sessions, memories, RAG,
    and validated behavioral guidance, scoped strictly to the authenticated user.
    """
    start_time = time.perf_counter()
    effective_user_id = _resolve_authorized_user(auth, request.user_id)
    rag_owner_id = _scope_user_for_rag(auth)
    guidance_scope_uid = _scope_user_for_shared_endpoint(auth)

    if request.message and request.message.strip():
        user_msg = request.message.strip()
        if len(user_msg) > MAX_INPUT_CHARS:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Message exceeds maximum length of {MAX_INPUT_CHARS} characters.",
            )
        messages = session_store.append_messages(
            effective_user_id,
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
                save_memory(effective_user_id, extracted)
                logger.info(f"Saved memory for user {effective_user_id}")
        except Exception as e:
            logger.warning(f"Memory extraction failed gracefully: {sanitize_error_message(e)}")
            extracted = None

    # 2. Retrieve relevant memories (session-aware + conflict-resolved)
    memories = []
    memories_used = []
    if request.use_memory and latest_user_msg:
        try:
            ranked = combined_rerank_search(
                user_id=effective_user_id,
                query=latest_user_msg,
                top_k=5,
                session_messages=messages,
            )
            memories = [r["memory"] for r in ranked if "memory" in r]
            memories_used = [m.get("content", "") for m in memories if m.get("content")]

            for content in memories_used:
                mark_memory_used(effective_user_id, content)
        except Exception as e:
            logger.warning(f"Memory retrieval failed gracefully: {sanitize_error_message(e)}")
            memories = []
            memories_used = []

    # 3. Retrieve relevant RAG document chunks (strictly owner-scoped)
    rag_chunks = []
    rag_chunks_used = []
    if request.use_rag and latest_user_msg:
        try:
            rag_results = rag.query(latest_user_msg, top_k=3, user_id=rag_owner_id)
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

    active_guidance = learning_history_store.get_active_guidance(user_id=guidance_scope_uid)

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
            effective_user_id,
            request.session_id,
            [{"role": "assistant", "content": response_text}],
        )

    latency_ms = int((time.perf_counter() - start_time) * 1000)
    interaction_id = str(uuid.uuid4())

    interaction_store.record_interaction(
        interaction_id=interaction_id,
        user_id=effective_user_id,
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

@app.post("/ingest", response_model=IngestResponse, dependencies=[Depends(enforce_rate_limit)])
def ingest_document(request: IngestRequest, auth: AuthContext = Depends(verify_api_auth)):
    """Safely validate and ingest a document into the authenticated user's SQLite RAG store."""
    rag_owner_id = _scope_user_for_rag(auth)
    try:
        validate_ingest_path(request.file_path)
    except FileNotFoundError as fnf:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(fnf))
    except PermissionError as pe:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(pe))
    except ValueError as ve:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(ve))

    success = rag.ingest_document(request.file_path, user_id=rag_owner_id)
    if success:
        return IngestResponse(success=True, message="Document ingested successfully.")

    return IngestResponse(
        success=False,
        message="Failed to ingest document. Verify file content and model configuration.",
    )


@app.get("/documents")
def list_documents(auth: AuthContext = Depends(verify_api_auth)):
    """List ingested RAG documents and metadata owned by the authenticated user."""
    rag_owner_id = _scope_user_for_rag(auth)
    docs = rag.list_documents(user_id=rag_owner_id)
    return {"count": len(docs), "documents": docs}


@app.delete("/documents/{filename}")
def remove_document(filename: str, auth: AuthContext = Depends(verify_api_auth)):
    """Remove an ingested RAG document and its chunks owned by the authenticated user."""
    rag_owner_id = _scope_user_for_rag(auth)
    clean_name = (filename or "").strip()
    if not clean_name or "/" in clean_name or "\\" in clean_name or ".." in clean_name:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid filename.")
    deleted = rag.delete_document(clean_name, user_id=rag_owner_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found.")
    return {"success": True, "filename": clean_name}


# ─── Memory Endpoints ─────────────────────────────────────────────────────────

@app.get("/memories/{user_id}")
def get_memories(
    user_id: str,
    limit: Optional[int] = Query(default=None, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    auth: AuthContext = Depends(verify_api_auth),
):
    """Returns stored memories for the authorized user with optional pagination."""
    try:
        clean_uid = _validate_identifier(user_id, "user_id")
    except ValueError as ve:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(ve))

    clean_uid = _resolve_authorized_user(auth, clean_uid)
    all_memories = load_memories(clean_uid)
    paginated = all_memories[offset : offset + limit] if limit is not None else all_memories[offset:]
    return {
        "user_id": clean_uid,
        "count": len(all_memories),
        "memories": paginated,
    }


@app.delete("/memories/{user_id}/{memory_id}")
def remove_memory(user_id: str, memory_id: int, auth: AuthContext = Depends(verify_api_auth)):
    """Delete a specific memory item belonging to the authorized user."""
    try:
        clean_uid = _validate_identifier(user_id, "user_id")
    except ValueError as ve:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(ve))

    clean_uid = _resolve_authorized_user(auth, clean_uid)
    deleted = delete_memory(clean_uid, memory_id=memory_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Memory not found.")
    return {"success": True, "user_id": clean_uid, "deleted_id": memory_id}


# ─── Feedback & Self-Learning Endpoints ───────────────────────────────────────

@app.post("/feedback", response_model=FeedbackResponse)
def submit_feedback(request: FeedbackRequest, auth: AuthContext = Depends(verify_api_auth)):
    """
    Submits explicit user feedback (positive, negative, or neutral) on an interaction.
    Derives user identity from verified authentication in JWT mode and validates
    interaction ownership before recording.
    """
    if auth.auth_mode == "jwt":
        _resolve_authorized_user(auth, request.user_id)

    interaction = interaction_store.get_interaction(request.interaction_id) if request.interaction_id else None
    interaction_data = interaction or {}

    if interaction:
        owner_uid = interaction_data.get("user_id")
        owner_sid = interaction_data.get("session_id")
        if auth.auth_mode == "jwt" and owner_uid and owner_uid != auth.user_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Forbidden: cannot submit feedback for another user's interaction.",
            )
        if request.user_id is not None and owner_uid and request.user_id != owner_uid:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Feedback user_id does not match the referenced interaction owner.",
            )
        if request.session_id is not None and owner_sid and request.session_id != owner_sid:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Feedback session_id does not match the referenced interaction session.",
            )
        effective_user_id = _resolve_authorized_user(auth, owner_uid)
        effective_session_id = owner_sid or "default"
    else:
        effective_user_id = _resolve_authorized_user(auth, request.user_id)
        effective_session_id = request.session_id or "default"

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
            user_id=effective_user_id,
            session_id=effective_session_id,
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
    auth: AuthContext = Depends(verify_api_auth),
):
    """List recorded feedback entries scoped to the authenticated user."""
    scope_uid = _scope_user_for_shared_endpoint(auth)
    stats = feedback_store.get_feedback_stats(user_id=scope_uid)
    all_feedbacks = feedback_store.load_feedback(user_id=scope_uid)
    sliced = all_feedbacks[offset : offset + limit]
    return {
        "total": stats["total_feedback"],
        "stats": stats,
        "feedback": sliced,
    }


@app.post("/learning/optimize", response_model=OptimizationTriggerResponse, dependencies=[Depends(enforce_rate_limit)])
def trigger_learning_optimization(
    request: OptimizationTriggerRequest = OptimizationTriggerRequest(),
    auth: AuthContext = Depends(verify_api_auth),
):
    """
    Triggers the controlled feedback-driven self-learning optimization pipeline
    scoped strictly to the authenticated user.
    """
    scope_uid = _scope_user_for_shared_endpoint(auth)
    proposal = optimizer.generate_proposal_from_feedback(
        limit=request.limit or 10,
        use_live_llm=request.use_live_llm,
        user_id=scope_uid,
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
    auth: AuthContext = Depends(verify_api_auth),
):
    """
    Returns learning effectiveness metrics, active validated guidelines,
    rejected rules, and proposals scoped strictly to the authenticated user.
    """
    scope_uid = _scope_user_for_shared_endpoint(auth)
    fb_stats = feedback_store.get_feedback_stats(user_id=scope_uid)
    total_interactions = interaction_store.count_interactions(user_id=scope_uid)
    stats = learning_history_store.get_statistics(
        feedback_stats=fb_stats,
        total_interactions=total_interactions,
        user_id=scope_uid,
    )
    guidance = learning_history_store.get_active_guidance(user_id=scope_uid)
    guidance_records = learning_history_store.get_guidance_records(include_inactive=True, user_id=scope_uid)
    rejected_rules = learning_history_store.get_rejected_rules(user_id=scope_uid)
    proposals = learning_history_store.get_proposals(limit=limit, offset=offset, user_id=scope_uid)

    return {
        "statistics": stats,
        "active_guidance": guidance,
        "guidance_records": guidance_records,
        "rejected_rules": rejected_rules,
        "proposals": proposals,
    }


@app.get("/learning/guidance", response_model=GuidanceListResponse)
def list_guidance_records(
    active_only: bool = Query(default=False),
    auth: AuthContext = Depends(verify_api_auth),
):
    """List learned behavioral guidance rules scoped strictly to the authenticated user."""
    scope_uid = _scope_user_for_shared_endpoint(auth)
    records = learning_history_store.get_guidance_records(
        include_inactive=not active_only,
        user_id=scope_uid,
    )
    active_count = sum(1 for r in records if r.get("is_active"))
    return GuidanceListResponse(
        total=len(records),
        count=len(records),
        active_count=active_count,
        guidance=records,
    )


def _set_guidance_status_response(
    rule_id: int,
    is_active: bool,
    user_id: Optional[str] = None,
) -> GuidanceStatusUpdateResponse:
    try:
        updated = learning_history_store.set_guidance_active(rule_id, is_active, user_id=user_id)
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


@app.patch(
    "/learning/guidance/{rule_id}",
    response_model=GuidanceStatusUpdateResponse,
)
def update_guidance_status(
    request: GuidanceStatusUpdateRequest,
    rule_id: int = Path(..., ge=1),
    auth: AuthContext = Depends(verify_api_auth),
):
    """Activate or deactivate an existing behavioral guidance rule owned by the authenticated user."""
    return _set_guidance_status_response(
        rule_id,
        request.is_active,
        user_id=_scope_user_for_shared_endpoint(auth),
    )


@app.post(
    "/learning/guidance/{rule_id}/activate",
    response_model=GuidanceStatusUpdateResponse,
)
def activate_guidance_rule(
    rule_id: int = Path(..., ge=1),
    auth: AuthContext = Depends(verify_api_auth),
):
    """Activate an existing behavioral guidance rule owned by the authenticated user."""
    return _set_guidance_status_response(
        rule_id,
        True,
        user_id=_scope_user_for_shared_endpoint(auth),
    )


@app.post(
    "/learning/guidance/{rule_id}/deactivate",
    response_model=GuidanceStatusUpdateResponse,
)
def deactivate_guidance_rule(
    rule_id: int = Path(..., ge=1),
    auth: AuthContext = Depends(verify_api_auth),
):
    """Deactivate an existing behavioral guidance rule owned by the authenticated user."""
    return _set_guidance_status_response(
        rule_id,
        False,
        user_id=_scope_user_for_shared_endpoint(auth),
    )


# ─── Session Persistence Endpoints ────────────────────────────────────────────

@app.get("/sessions/{user_id}")
def list_user_sessions(
    user_id: str,
    limit: int = Query(default=20, ge=1, le=100),
    auth: AuthContext = Depends(verify_api_auth),
):
    """List persisted conversation sessions strictly for the authorized user."""
    try:
        clean_uid = _validate_identifier(user_id, "user_id")
    except ValueError as ve:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(ve))

    clean_uid = _resolve_authorized_user(auth, clean_uid)
    sessions_list = session_store.list_sessions(clean_uid, limit=limit)
    return {
        "user_id": clean_uid,
        "count": len(sessions_list),
        "sessions": sessions_list,
    }


@app.get("/sessions/{user_id}/{session_id}")
def get_session_messages(
    user_id: str,
    session_id: str,
    auth: AuthContext = Depends(verify_api_auth),
):
    """Retrieve persisted conversation messages for the authorized user's session."""
    try:
        clean_uid = _validate_identifier(user_id, "user_id")
        clean_sid = _validate_identifier(session_id, "session_id")
    except ValueError as ve:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(ve))

    clean_uid = _resolve_authorized_user(auth, clean_uid)
    msgs = session_store.get_messages(clean_uid, clean_sid)
    return {
        "user_id": clean_uid,
        "session_id": clean_sid,
        "count": len(msgs),
        "messages": msgs,
    }


@app.delete("/sessions/{user_id}/{session_id}")
def remove_session(
    user_id: str,
    session_id: str,
    auth: AuthContext = Depends(verify_api_auth),
):
    """Delete a persisted conversation session belonging to the authorized user."""
    try:
        clean_uid = _validate_identifier(user_id, "user_id")
        clean_sid = _validate_identifier(session_id, "session_id")
    except ValueError as ve:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(ve))

    clean_uid = _resolve_authorized_user(auth, clean_uid)
    deleted = session_store.delete_session(clean_uid, clean_sid)
    return {"success": deleted, "user_id": clean_uid, "session_id": clean_sid}


# ─── Live Evaluation Endpoints ────────────────────────────────────────────────

@app.get("/evaluation/retrieval", dependencies=[Depends(verify_api_auth), Depends(enforce_rate_limit)])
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


@app.post("/evaluation/held-out", dependencies=[Depends(enforce_rate_limit)])
def run_held_out_evaluation(
    request: Optional[HeldOutEvaluationRequest] = Body(default=None),
    use_live_llm: Optional[bool] = Query(default=None),
    use_llm_judge: Optional[bool] = Query(default=None),
    auth: AuthContext = Depends(verify_api_auth),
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

    effective_use_live_llm: Optional[bool] = None
    if request is not None:
        if request.use_live_llm is not None:
            effective_use_live_llm = request.use_live_llm
        elif request.use_llm_judge is not None:
            effective_use_live_llm = request.use_llm_judge
    if effective_use_live_llm is None:
        effective_use_live_llm = use_live_llm if use_live_llm is not None else use_llm_judge

    active_rules = learning_history_store.get_active_guidance(
        user_id=_scope_user_for_shared_endpoint(auth)
    )
    report = optimizer.response_evaluator.evaluate_held_out_suite(
        scenarios=scenarios,
        active_rules=active_rules,
        use_live_llm=effective_use_live_llm,
    )
    report["active_guidance_count"] = len(active_rules)
    report["active_guidance"] = active_rules
    return report
