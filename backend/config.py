import os
import logging
from dotenv import load_dotenv

load_dotenv()

logger = logging.getLogger("self_learning_agent")

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
MODEL_NAME = (os.getenv("MODEL_NAME") or os.getenv("GEMINI_MODEL") or "gemini-2.5-flash").strip()
EMBEDDING_MODEL_NAME = os.getenv("EMBEDDING_MODEL_NAME", "models/text-embedding-004").strip()


def is_gemini_configured() -> bool:
    """Check if Gemini API key is configured with a non-placeholder value."""
    key = os.getenv("GEMINI_API_KEY", GEMINI_API_KEY).strip()
    return bool(key and key != "your_gemini_api_key_here")


def get_client():
    """
    Lazily initialize and return the Google GenAI client.
    Raises ValueError if GEMINI_API_KEY is not configured.
    """
    key = os.getenv("GEMINI_API_KEY", GEMINI_API_KEY).strip()
    if not key or key == "your_gemini_api_key_here":
        raise ValueError("GEMINI_API_KEY is not set or configured in the environment.")
    from google import genai
    return genai.Client(api_key=key)
