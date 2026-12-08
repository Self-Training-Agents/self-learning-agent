import logging
import os
import random
import re
import threading
import time
from typing import Callable, List, Optional, TypeVar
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
