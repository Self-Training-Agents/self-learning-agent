import math
import os
import sys
import logging
from typing import Any, List, Optional

# Allow importing from backend when running this file directly
sys.path.append(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

import backend.config as _config
from backend.config import (
    get_client,
    EMBEDDING_MODEL_NAME,
    is_gemini_configured,
    call_with_retry,
    GeminiConfigError,
    sanitize_error_message,
)

logger = logging.getLogger("self_learning_agent.embeddings")

MAX_EMBED_BATCH_SIZE = 100


def _build_embed_config(output_dimensionality: Optional[int] = None):
    """Build EmbedContentConfig when a positive output dimensionality is configured."""
    dim = (
        getattr(_config, "EMBEDDING_OUTPUT_DIMENSIONALITY", 768)
        if output_dimensionality is None
        else output_dimensionality
    )
    if dim and int(dim) > 0:
        from google.genai import types
        return types.EmbedContentConfig(output_dimensionality=int(dim))
    return None


def _validate_and_normalize_vector(values: Any) -> List[float]:
    """
    Validate that an embedding vector is a non-empty sequence of finite numbers
    and L2-normalize it for consistent cosine similarity across dimensions.
    """
    if not isinstance(values, (list, tuple)) or len(values) == 0:
        raise RuntimeError("Invalid or empty embedding vector returned from Gemini API.")

    vec: List[float] = []
    norm_sq = 0.0
    for val in values:
        if isinstance(val, bool) or not isinstance(val, (int, float)):
            raise RuntimeError("Embedding vector contains non-numeric values.")
        fval = float(val)
        if not math.isfinite(fval):
            raise RuntimeError("Embedding vector contains non-finite values.")
        vec.append(fval)
        norm_sq += fval * fval

    norm = math.sqrt(norm_sq)
    if norm == 0.0:
        raise RuntimeError("Embedding vector has zero magnitude.")

    return [v / norm for v in vec]


def get_embedding(
    text: str,
    model: Optional[str] = None,
    output_dimensionality: Optional[int] = None,
) -> List[float]:
    """
    Generates an embedding vector for a single string using Google's Gemini API
    with retry/backoff, vector validation, and L2 normalization.
    """
    if not isinstance(text, str) or not text.strip():
        raise ValueError("Cannot generate embedding for empty or whitespace-only text.")

    if not is_gemini_configured():
        raise GeminiConfigError("GEMINI_API_KEY is not configured.")

    resolved_model = (model or _config.EMBEDDING_MODEL_NAME or EMBEDDING_MODEL_NAME).strip()
    embed_config = _build_embed_config(output_dimensionality)
    client = get_client()

    def _call():
        kwargs = {"model": resolved_model, "contents": text}
        if embed_config is not None:
            kwargs["config"] = embed_config
        return client.models.embed_content(**kwargs)

    response = call_with_retry(_call, operation_name="gemini_embed_single")
    embeddings = getattr(response, "embeddings", None) if response else None
    if not embeddings:
        raise RuntimeError("No embedding returned from Gemini API.")
    return _validate_and_normalize_vector(getattr(embeddings[0], "values", None))


def get_embeddings(
    texts: List[str],
    model: Optional[str] = None,
    output_dimensionality: Optional[int] = None,
) -> List[List[float]]:
    """
    Generates embedding vectors for a list of strings in bounded batch requests
    with sequential fallback, vector validation, and consistent dimensionality checks.
    """
    if not isinstance(texts, list) or not texts:
        raise ValueError("Cannot generate embeddings for an empty list.")

    if any(not isinstance(t, str) or not t.strip() for t in texts):
        raise ValueError("Cannot generate embeddings for empty or whitespace-only text.")

    if not is_gemini_configured():
        raise GeminiConfigError("GEMINI_API_KEY is not configured.")

    resolved_model = (model or _config.EMBEDDING_MODEL_NAME or EMBEDDING_MODEL_NAME).strip()
    embed_config = _build_embed_config(output_dimensionality)
    client = get_client()

    all_vectors: List[List[float]] = []
    for start in range(0, len(texts), MAX_EMBED_BATCH_SIZE):
        batch_texts = texts[start : start + MAX_EMBED_BATCH_SIZE]

        def _batch_call():
            kwargs = {"model": resolved_model, "contents": batch_texts}
            if embed_config is not None:
                kwargs["config"] = embed_config
            return client.models.embed_content(**kwargs)

        try:
            response = call_with_retry(_batch_call, operation_name="gemini_embed_batch")
            embeddings = getattr(response, "embeddings", None) if response else None
            if embeddings and len(embeddings) == len(batch_texts):
                batch_vectors = [
                    _validate_and_normalize_vector(getattr(e, "values", None))
                    for e in embeddings
                ]
                expected_dim = len(batch_vectors[0])
                if all(len(v) == expected_dim for v in batch_vectors):
                    all_vectors.extend(batch_vectors)
                    continue
                raise RuntimeError("Inconsistent embedding dimensions in batch response.")
            raise RuntimeError("Batch embedding response count mismatch or empty embeddings.")
        except GeminiConfigError:
            raise
        except Exception as e:
            logger.debug(
                f"Batch embedding failed ({sanitize_error_message(e)}); falling back to sequential embedding."
            )
            all_vectors.extend(
                get_embedding(text, model=resolved_model, output_dimensionality=output_dimensionality)
                for text in batch_texts
            )

    if len(all_vectors) != len(texts):
        raise RuntimeError("Generated embedding count does not match input text count.")

    expected_dim = len(all_vectors[0])
    if any(len(v) != expected_dim for v in all_vectors):
        raise RuntimeError("Inconsistent embedding dimensions across generated embeddings.")

    return all_vectors
