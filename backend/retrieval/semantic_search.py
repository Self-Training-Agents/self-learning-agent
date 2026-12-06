import math
import logging
from typing import List, Dict, Any, Optional

from backend.memory.memory_store import load_memories
from backend.memory.memory_scorer import recency_score, resolve_memory_conflicts
from backend.retrieval.contextual_retrieval import (
    search_memories_contextually,
    detect_context,
    meaningful_words,
    CONTEXT_MAP,
    keyword_matches,
)

logger = logging.getLogger("self_learning_agent.retrieval")

SEMANTIC_WEIGHT = 0.45
CONTEXT_WEIGHT = 0.30
IMPORTANCE_WEIGHT = 0.15
RECENCY_WEIGHT = 0.10


def cosine_similarity(vec1: List[float], vec2: List[float]) -> float:
    """Calculates cosine similarity between two vectors."""
    if not vec1 or not vec2 or len(vec1) != len(vec2):
        return 0.0
    dot_product = sum(a * b for a, b in zip(vec1, vec2))
    norm1 = math.sqrt(sum(a * a for a in vec1))
    norm2 = math.sqrt(sum(b * b for b in vec2))

    if norm1 == 0 or norm2 == 0:
        return 0.0

    return dot_product / (norm1 * norm2)


def semantic_search(user_id: str, query: str, top_k: int = 5) -> List[Dict[str, Any]]:
    """
    Performs semantic retrieval by comparing vector embeddings
    of the query against the user's memories.
    Falls back gracefully to empty list if embeddings fail or API is unconfigured.
    """
    if not query or not query.strip():
        return []

    memories = load_memories(user_id)
    if not memories:
        return []

    try:
        from backend.retrieval.embeddings import get_embedding, get_embeddings
        query_vector = get_embedding(query)
        memory_texts = [mem.get("content", "") for mem in memories]
        memory_vectors = get_embeddings(memory_texts)

        scored_memories = []
        for i, memory in enumerate(memories):
            score = cosine_similarity(query_vector, memory_vectors[i])
            scored_memory = memory.copy()
            scored_memory["semantic_similarity"] = score
            scored_memories.append(scored_memory)

        scored_memories.sort(key=lambda x: x["semantic_similarity"], reverse=True)
        return scored_memories[:top_k]
    except Exception as e:
        logger.warning(f"Semantic search failed ({e}); caller will fall back to contextual retrieval.")
        return []


def combined_rerank_search(
    user_id: str,
    query: str,
    top_k: int = 5,
    top_n_candidates: int = 20,
    session_messages: Optional[List[Dict[str, str]]] = None,
) -> List[Dict[str, Any]]:
    """
    Combined Semantic + Contextual + Recency + Conflict-Resolved Reranking Pipeline.
    Supports optional session_messages for session-aware retrieval context.
    """
    if not query or not query.strip():
        return []

    memories = load_memories(user_id)
    if not memories:
        return []

    # Enrich context detection with recent user messages from session if provided
    effective_context_query = query
    if session_messages:
        recent_user_turns = [
            m.get("content", "")
            for m in session_messages[-4:]
            if m.get("role") == "user" and m.get("content")
        ]
        if recent_user_turns:
            effective_context_query = " ".join(recent_user_turns[-2:] + [query])

    semantic_results = semantic_search(user_id, query, top_k=top_n_candidates)

    if not semantic_results:
        contextual_memories = search_memories_contextually(user_id, effective_context_query)
        resolved = resolve_memory_conflicts(contextual_memories)
        return [
            {
                "memory": mem,
                "semantic_score": 0.0,
                "context_score": 1.0,
                "importance_score": float(mem.get("importance", 0.0)),
                "recency_score": recency_score(mem),
                "final_score": 0.7 + 0.2 * float(mem.get("importance", 0.0)) + 0.1 * recency_score(mem),
            }
            for mem in resolved[:top_k]
        ]

    detected_contexts = detect_context(effective_context_query)
    query_words = meaningful_words(effective_context_query)

    raw_candidates = []
    for res in semantic_results:
        semantic_score = res.get("semantic_similarity", 0.0)
        content = res.get("content", "").lower()
        scope = res.get("scope", "").lower()
        importance_score = float(res.get("importance", 0.0))
        rec_score = recency_score(res)

        content_words = meaningful_words(content)
        scope_words = meaningful_words(scope)

        raw_context = 0.0
        raw_context += len(query_words & content_words) * 2.0
        raw_context += len(query_words & scope_words) * 3.0

        for context in detected_contexts:
            context_keywords = CONTEXT_MAP.get(context, [])
            content_match = any(keyword_matches(content, k) for k in context_keywords)
            scope_match = any(keyword_matches(scope, k) for k in context_keywords)

            if content_match:
                raw_context += 10.0
            if scope_match:
                raw_context += 15.0

        raw_candidates.append({
            "memory": res,
            "semantic_score": semantic_score,
            "raw_context": raw_context,
            "importance_score": importance_score,
            "recency_score": rec_score,
        })

    max_context = max([c["raw_context"] for c in raw_candidates]) if raw_candidates else 0.0

    # Filter irrelevant candidates when semantic similarity is low and context overlap is zero
    final_results = []
    for c in raw_candidates:
        context_score = (c["raw_context"] / max_context) if max_context > 0 else 0.0

        if c["raw_context"] == 0.0 and c["semantic_score"] < 0.35:
            continue

        final_score = (
            (SEMANTIC_WEIGHT * c["semantic_score"])
            + (CONTEXT_WEIGHT * context_score)
            + (IMPORTANCE_WEIGHT * c["importance_score"])
            + (RECENCY_WEIGHT * c["recency_score"])
        )

        final_results.append({
            "memory": {k: v for k, v in c["memory"].items() if k != "semantic_similarity"},
            "semantic_score": c["semantic_score"],
            "context_score": context_score,
            "importance_score": c["importance_score"],
            "recency_score": c["recency_score"],
            "final_score": final_score,
        })

    final_results.sort(key=lambda x: x["final_score"], reverse=True)

    # Deduplicate/resolve conflicting memories sharing the same (type, scope), keeping highest final_score
    deduped_results = []
    seen_scope_keys = set()
    for item in final_results:
        mem = item["memory"]
        key = (str(mem.get("type", "")).strip().lower(), str(mem.get("scope", "")).strip().lower())
        if key in seen_scope_keys:
            continue
        seen_scope_keys.add(key)
        deduped_results.append(item)

    return deduped_results[:top_k]
