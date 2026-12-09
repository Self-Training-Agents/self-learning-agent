import ipaddress
import logging
import os
import random
import re
import secrets
import threading
import time
from typing import Callable, List, Optional, TypeVar, Union
from dotenv import load_dotenv

load_dotenv()

logger = logging.getLogger("self_learning_agent")

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
MODEL_NAME = (os.getenv("MODEL_NAME") or os.getenv("GEMINI_MODEL") or "gemini-2.5-flash").strip()
EMBEDDING_MODEL_NAME = (os.getenv("EMBEDDING_MODEL_NAME") or "models/gemini-embedding-001").strip()
_raw_embedding_dim = os.getenv("EMBEDDING_OUTPUT_DIMENSIONALITY", "768").strip()
EMBEDDING_OUTPUT_DIMENSIONALITY = int(_raw_embedding_dim) if _raw_embedding_dim else 768
JUDGE_MODEL_NAME = (os.getenv("JUDGE_MODEL_NAME") or MODEL_NAME).strip()

GEMINI_TIMEOUT_SECONDS = float(os.getenv("GEMINI_TIMEOUT_SECONDS", "30.0"))
GEMINI_MAX_RETRIES = int(os.getenv("GEMINI_MAX_RETRIES", "3"))
GEMINI_RETRY_BASE_DELAY = float(os.getenv("GEMINI_RETRY_BASE_DELAY", "0.5"))

API_AUTH_TOKEN = os.getenv("API_AUTH_TOKEN", "").strip()
MAX_INPUT_CHARS = int(os.getenv("MAX_INPUT_CHARS", "10000"))
MAX_INGEST_BYTES = int(os.getenv("MAX_INGEST_BYTES", str(10 * 1024 * 1024)))
INGEST_ALLOWED_DIR = os.getenv("INGEST_ALLOWED_DIR", "").strip()
MAX_MEMORIES_PER_USER = int(os.getenv("MAX_MEMORIES_PER_USER", "200"))
RATE_LIMIT_REQUESTS = int(os.getenv("RATE_LIMIT_REQUESTS", "120"))
RATE_LIMIT_WINDOW_SECONDS = int(os.getenv("RATE_LIMIT_WINDOW_SECONDS", "60"))
LOG_LEVEL = os.getenv("LOG_LEVEL", "INFO").strip().upper() or "INFO"
ENVIRONMENT = (os.getenv("ENVIRONMENT", "development").strip().lower() or "development")
TRUSTED_PROXIES = os.getenv("TRUSTED_PROXIES", "").strip()

JWT_SECRET_KEY = os.getenv("JWT_SECRET_KEY", "").strip()
JWT_ISSUER = os.getenv("JWT_ISSUER", "self-learning-agent").strip() or "self-learning-agent"
JWT_AUDIENCE = os.getenv("JWT_AUDIENCE", "self-learning-agent-api").strip() or "self-learning-agent-api"
JWT_ACCESS_TOKEN_TTL_SECONDS = int(os.getenv("JWT_ACCESS_TOKEN_TTL_SECONDS", "900"))
JWT_REFRESH_TOKEN_TTL_SECONDS = int(os.getenv("JWT_REFRESH_TOKEN_TTL_SECONDS", "604800"))
AUTH_REQUIRED = os.getenv("AUTH_REQUIRED", "").strip().lower() in {"1", "true", "yes", "on"}

_DEV_EPHEMERAL_JWT_SECRET: Optional[str] = None
_DEV_JWT_SECRET_LOCK = threading.Lock()

_PLACEHOLDER_AUTH_TOKENS = frozenset({
    "your_api_auth_token_here",
    "your_jwt_secret_key_here",
    "changeme",
    "change-me",
    "replace-me",
    "example-token",
    "secret",
})
_PRODUCTION_ENVIRONMENTS = frozenset({"production", "prod", "staging"})


def get_environment() -> str:
    """Return the normalized runtime environment name (e.g. development, staging, production)."""
    return (os.getenv("ENVIRONMENT", ENVIRONMENT) or "development").strip().lower() or "development"


def is_production_environment() -> bool:
    """Return True when running in a production-like environment where fail-closed security applies."""
    return get_environment() in _PRODUCTION_ENVIRONMENTS


def is_auth_required() -> bool:
    """Return True when unauthenticated requests must be rejected (production/staging or AUTH_REQUIRED=true)."""
    if is_production_environment():
        return True
    raw = os.getenv("AUTH_REQUIRED", "").strip().lower()
    if raw:
        return raw in {"1", "true", "yes", "on"}
    return AUTH_REQUIRED


def get_api_auth_token() -> str:
    """Return the configured legacy development API_AUTH_TOKEN from the environment."""
    return os.getenv("API_AUTH_TOKEN", API_AUTH_TOKEN).strip()


def is_valid_api_auth_token(token: Optional[str]) -> bool:
    """Return True if an API auth token is non-empty and not a known placeholder value."""
    cleaned = (token or "").strip()
    return bool(cleaned and cleaned.lower() not in _PLACEHOLDER_AUTH_TOKENS)


def is_valid_jwt_secret(secret: Optional[str]) -> bool:
    """Return True if a JWT signing secret is non-placeholder and at least 32 characters."""
    cleaned = (secret or "").strip()
    return bool(
        cleaned
        and len(cleaned) >= 32
        and cleaned.lower() not in _PLACEHOLDER_AUTH_TOKENS
    )


def get_jwt_secret_key() -> str:
    """
    Return the JWT HMAC signing secret.
    - Production/staging: strictly requires a configured >=32-char JWT_SECRET_KEY.
    - Development/testing: uses JWT_SECRET_KEY if configured, or a process-local
      cryptographically random secret (never hardcoded or persisted).
    """
    configured = os.getenv("JWT_SECRET_KEY", JWT_SECRET_KEY).strip()
    if configured:
        if is_production_environment() and not is_valid_jwt_secret(configured):
            raise RuntimeError(
                "Production fail-closed security check failed: JWT_SECRET_KEY must be at least "
                "32 characters and not a placeholder value."
            )
        return configured

    if is_production_environment():
        raise RuntimeError(
            "Production fail-closed security check failed: JWT_SECRET_KEY must be set "
            "when ENVIRONMENT is production or staging."
        )

    global _DEV_EPHEMERAL_JWT_SECRET
    with _DEV_JWT_SECRET_LOCK:
        if _DEV_EPHEMERAL_JWT_SECRET is None:
            _DEV_EPHEMERAL_JWT_SECRET = secrets.token_urlsafe(48)
        return _DEV_EPHEMERAL_JWT_SECRET


def get_jwt_issuer() -> str:
    return (os.getenv("JWT_ISSUER", JWT_ISSUER) or "self-learning-agent").strip()


def get_jwt_audience() -> str:
    return (os.getenv("JWT_AUDIENCE", JWT_AUDIENCE) or "self-learning-agent-api").strip()


def get_jwt_access_ttl_seconds() -> int:
    raw = os.getenv("JWT_ACCESS_TOKEN_TTL_SECONDS", str(JWT_ACCESS_TOKEN_TTL_SECONDS)).strip()
    return max(60, int(raw))


def get_jwt_refresh_ttl_seconds() -> int:
    raw = os.getenv("JWT_REFRESH_TOKEN_TTL_SECONDS", str(JWT_REFRESH_TOKEN_TTL_SECONDS)).strip()
    return max(300, int(raw))


def validate_security_config() -> None:
    """
    Validate mandatory security configuration at application startup.
    Fails closed in production/staging environments when JWT_SECRET_KEY is missing,
    short (<32 chars), or a placeholder value.
    """
    if is_production_environment():
        configured_jwt = os.getenv("JWT_SECRET_KEY", JWT_SECRET_KEY).strip()
        if not is_valid_jwt_secret(configured_jwt):
            raise RuntimeError(
                "Production fail-closed security check failed: JWT_SECRET_KEY must be set to a "
                "strong secret (>= 32 characters) when ENVIRONMENT is production or staging."
            )


def get_trusted_proxies() -> List[Union[ipaddress.IPv4Network, ipaddress.IPv6Network]]:
    """Parse configured TRUSTED_PROXIES (comma-separated IPs or CIDRs) safely."""
    raw = os.getenv("TRUSTED_PROXIES", TRUSTED_PROXIES).strip()
    if not raw:
        return []
    networks: List[Union[ipaddress.IPv4Network, ipaddress.IPv6Network]] = []
    for item in raw.split(","):
        candidate = item.strip()
        if not candidate:
            continue
        try:
            networks.append(ipaddress.ip_network(candidate, strict=False))
        except ValueError:
            logger.warning(f"Ignoring invalid TRUSTED_PROXIES entry: {candidate!r}")
    return networks

DEFAULT_ALLOWED_ORIGINS = (
    "http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000"
)


def get_allowed_origins() -> List[str]:
    """Return configured CORS origins from ALLOWED_ORIGINS or safe local defaults."""
    raw = os.getenv("ALLOWED_ORIGINS", DEFAULT_ALLOWED_ORIGINS)
    origins = [o.strip().rstrip("/") for o in raw.split(",") if o.strip()]
    return origins or [o.strip() for o in DEFAULT_ALLOWED_ORIGINS.split(",")]

T = TypeVar("T")

_client_lock = threading.Lock()
_cached_client = None
_cached_key: Optional[str] = None


class GeminiConfigError(ValueError):
    """Raised when Gemini API credentials are missing or invalid."""


class GeminiRateLimitError(RuntimeError):
    """Raised when Gemini API rejects requests due to quota or rate limits (429)."""


class GeminiTimeoutError(TimeoutError):
    """Raised when Gemini API calls exceed the configured timeout."""


class GeminiAPIError(RuntimeError):
    """Raised for non-transient or exhausted Gemini API failures."""


def _current_api_key() -> str:
    return os.getenv("GEMINI_API_KEY", GEMINI_API_KEY).strip()


def is_gemini_configured() -> bool:
    """Check if Gemini API key is configured with a non-placeholder value."""
    key = _current_api_key()
    return bool(key and key != "your_gemini_api_key_here")


def sanitize_error_message(message: object) -> str:
    """Redact API keys, auth tokens, or credential patterns before logging or returning errors."""
    text = str(message or "")
    key = _current_api_key()
    if key and len(key) > 6:
        text = text.replace(key, "[REDACTED_API_KEY]")
    auth_token = os.getenv("API_AUTH_TOKEN", API_AUTH_TOKEN).strip()
    if auth_token and len(auth_token) > 4:
        text = text.replace(auth_token, "[REDACTED_TOKEN]")
    text = re.sub(r"AIza[0-9A-Za-z_\-]{10,}", "[REDACTED_API_KEY]", text)
    text = re.sub(r"(?i)(bearer\s+)[A-Za-z0-9\-._~+/]+=*", r"\1[REDACTED_TOKEN]", text)
    return text


def get_client():
    """
    Thread-safe lazy initialization for the Google GenAI client.
    Raises GeminiConfigError if GEMINI_API_KEY is not configured.
    """
    global _cached_client, _cached_key
    key = _current_api_key()
    if not key or key == "your_gemini_api_key_here":
        raise GeminiConfigError("GEMINI_API_KEY is not set or configured in the environment.")

    with _client_lock:
        if _cached_client is not None and _cached_key == key:
            return _cached_client
        from google import genai
        _cached_client = genai.Client(api_key=key)
        _cached_key = key
        return _cached_client


def reset_client_cache() -> None:
    """Clear cached GenAI client (primarily for test isolation)."""
    global _cached_client, _cached_key
    with _client_lock:
        _cached_client = None
        _cached_key = None


def _classify_error(exc: Exception) -> tuple[str, bool]:
    """
    Classify an exception into (category, is_transient).
    """
    if isinstance(exc, (GeminiConfigError, ValueError)):
        return "config", False

    msg = str(exc).lower()
    if isinstance(exc, TimeoutError) or "timeout" in msg or "timed out" in msg or "deadline" in msg:
        return "timeout", True
    if "429" in msg or "rate limit" in msg or "resource_exhausted" in msg or "quota" in msg:
        return "rate_limit", True
    if any(code in msg for code in ("500", "502", "503", "504", "unavailable", "connection reset", "temporarily")):
        return "transient", True
    if any(code in msg for code in ("401", "403", "api_key_invalid", "invalid api key", "permission denied")):
        return "auth", False
    return "api_error", False


def call_with_retry(
    func: Callable[[], T],
    operation_name: str = "gemini_call",
    max_retries: Optional[int] = None,
    base_delay: Optional[float] = None,
    timeout_seconds: Optional[float] = None,
) -> T:
    """
    Execute a Gemini API callable with exponential backoff + jitter for transient failures
    (rate limits, timeouts, 5xx) and immediate classification for non-transient errors.
    """
    retries = GEMINI_MAX_RETRIES if max_retries is None else max(1, max_retries)
    delay = GEMINI_RETRY_BASE_DELAY if base_delay is None else max(0.0, base_delay)
    timeout = GEMINI_TIMEOUT_SECONDS if timeout_seconds is None else timeout_seconds

    last_exc: Optional[Exception] = None
    start_all = time.perf_counter()

    for attempt in range(1, retries + 1):
        elapsed = time.perf_counter() - start_all
        if elapsed > timeout and attempt > 1:
            raise GeminiTimeoutError(f"{operation_name} exceeded timeout of {timeout}s")

        try:
            return func()
        except Exception as exc:
            last_exc = exc
            category, transient = _classify_error(exc)
            safe_msg = sanitize_error_message(exc)

            if category == "auth":
                logger.error(f"{operation_name} authentication failure: {safe_msg}")
                raise GeminiConfigError("Gemini API authentication failed. Verify GEMINI_API_KEY.") from exc

            if not transient or attempt == retries:
                logger.error(f"{operation_name} failed ({category}, attempt {attempt}/{retries}): {safe_msg}")
                if category == "rate_limit":
                    raise GeminiRateLimitError(f"Gemini API rate limit exceeded: {safe_msg}") from exc
                if category == "timeout":
                    raise GeminiTimeoutError(f"Gemini API request timed out: {safe_msg}") from exc
                raise GeminiAPIError(f"Gemini API error: {safe_msg}") from exc

            sleep_for = delay * (2 ** (attempt - 1)) + random.uniform(0.0, delay * 0.25)
            logger.warning(
                f"{operation_name} transient {category} error on attempt {attempt}/{retries}; "
                f"retrying in {sleep_for:.2f}s"
            )
            time.sleep(sleep_for)

    raise GeminiAPIError(sanitize_error_message(last_exc))
