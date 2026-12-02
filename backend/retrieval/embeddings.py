import os
import sys
import logging
from typing import List

# Allow importing from backend when running this file directly
sys.path.append(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

from backend.config import (
    get_client,
    EMBEDDING_MODEL_NAME,
    is_gemini_configured,
    call_with_retry,
    GeminiConfigError,
)

logger = logging.getLogger("self_learning_agent.embeddings")


def get_embedding(text: str, model: str = EMBEDDING_MODEL_NAME) -> List[float]:
    """
    Generates an embedding vector for a single string using Google's Gemini API
    with retry/backoff and error classification.
    """
    if not text or not text.strip():
        raise ValueError("Cannot generate embedding for empty or whitespace-only text.")

    if not is_gemini_configured():
        raise GeminiConfigError("GEMINI_API_KEY is not configured.")

    client = get_client()

    def _call():
        return client.models.embed_content(model=model, contents=text)

    response = call_with_retry(_call, operation_name="gemini_embed_single")
    if not response or not response.embeddings:
        raise RuntimeError("No embedding returned from Gemini API.")
    return response.embeddings[0].values


def get_embeddings(texts: List[str], model: str = EMBEDDING_MODEL_NAME) -> List[List[float]]:
    """
    Generates embedding vectors for a list of strings in a batch request with sequential fallback.
    """
    if not texts:
        raise ValueError("Cannot generate embeddings for an empty list.")

    if not is_gemini_configured():
        raise GeminiConfigError("GEMINI_API_KEY is not configured.")

    client = get_client()

    def _batch_call():
        return client.models.embed_content(model=model, contents=texts)

    try:
        response = call_with_retry(_batch_call, operation_name="gemini_embed_batch")
        if response and response.embeddings and len(response.embeddings) == len(texts):
            return [e.values for e in response.embeddings]
    except Exception as e:
        logger.debug(f"Batch embedding failed ({e}); falling back to sequential embedding.")

    return [get_embedding(text, model) for text in texts]
