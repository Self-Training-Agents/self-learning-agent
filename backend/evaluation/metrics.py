from typing import Any, Dict, List, Optional, Sequence, Set


def precision_at_k(retrieved: Sequence[str], relevant: Set[str], k: int) -> float:
    """Compute Precision@K for a ranked list of retrieved item identifiers/contents."""
    if k <= 0:
        return 0.0
    top_k = list(retrieved[:k])
    if not top_k:
        return 0.0
    hits = sum(1 for item in top_k if item in relevant)
    return hits / len(top_k)


def recall_at_k(retrieved: Sequence[str], relevant: Set[str], k: int) -> float:
    """Compute Recall@K for a ranked list of retrieved item identifiers/contents."""
    if not relevant:
        return 1.0 if not retrieved[:k] else 0.0
    top_k = list(retrieved[:k])
    hits = sum(1 for item in top_k if item in relevant)
    return hits / len(relevant)


def reciprocal_rank(retrieved: Sequence[str], relevant: Set[str]) -> float:
    """Compute Reciprocal Rank (1/rank of first relevant result, 0 if none)."""
    if not relevant:
        return 1.0 if not retrieved else 0.0
    for idx, item in enumerate(retrieved, start=1):
        if item in relevant:
            return 1.0 / idx
    return 0.0


def mean_reciprocal_rank(query_results: List[Dict[str, Any]]) -> float:
    """
    Compute Mean Reciprocal Rank (MRR) across queries.
    Each item in query_results expects 'retrieved' (list[str]) and 'relevant' (set[str] or list[str]).
    """
    if not query_results:
        return 0.0
    total_rr = 0.0
    for qr in query_results:
        relevant = set(qr.get("relevant") or [])
        retrieved = list(qr.get("retrieved") or [])
        total_rr += reciprocal_rank(retrieved, relevant)
    return round(total_rr / len(query_results), 4)


def hit_rate_at_k(query_results: List[Dict[str, Any]], k: int = 3) -> float:
    """Compute Hit Rate@K across queries (fraction of queries with at least one relevant hit or correct empty suppression)."""
    if not query_results:
        return 0.0
    hits = 0
    for qr in query_results:
        relevant = set(qr.get("relevant") or [])
        retrieved = list(qr.get("retrieved") or [])[:k]
        if not relevant:
            if not retrieved:
                hits += 1
        elif any(item in relevant for item in retrieved):
            hits += 1
    return round(hits / len(query_results), 4)


def evaluate_retrieval_ir(
    results: List[Dict[str, Any]],
    k: int = 3,
    mode_key: str = "contextual",
) -> Dict[str, Any]:
    """
    Evaluate retrieval results using standard IR metrics:
    Precision@K, Recall@K, Mean Reciprocal Rank (MRR), and Hit Rate@K.
    """
    if not results:
        return {
            "k": k,
            "total_queries": 0,
            "precision_at_k": 0.0,
            "recall_at_k": 0.0,
            "mrr": 0.0,
            "hit_rate": 0.0,
        }

    ir_inputs = []
    precisions = []
    recalls = []

    for res in results:
        expected = res.get("expected_memory")
        relevant = {expected} if expected is not None else set()
        raw_retrieved = res.get(mode_key, res.get("retrieved", [])) or []
        retrieved_contents = [
            m.get("content", m.get("text", "")) if isinstance(m, dict) else str(m)
            for m in raw_retrieved
        ]

        ir_inputs.append({"retrieved": retrieved_contents, "relevant": relevant})
        if relevant:
            precisions.append(precision_at_k(retrieved_contents, relevant, k))
            recalls.append(recall_at_k(retrieved_contents, relevant, k))
        else:
            # For negative/suppression queries, empty retrieval = 1.0 precision & recall
            score = 1.0 if len(retrieved_contents) == 0 else 0.0
            precisions.append(score)
            recalls.append(score)

    return {
        "k": k,
        "total_queries": len(results),
        "precision_at_k": round(sum(precisions) / len(precisions), 4),
        "recall_at_k": round(sum(recalls) / len(recalls), 4),
        "mrr": mean_reciprocal_rank(ir_inputs),
        "hit_rate": hit_rate_at_k(ir_inputs, k=k),
    }


def evaluate_retrieval(results):
    """Legacy retrieval comparison metric preserving compatibility with baseline_vs_contextual.py."""
    total = len(results)
    baseline_correct = 0
    contextual_correct = 0

    for result in results:
        expected = result.get("expected_memory")
        baseline = result.get("baseline", [])
        contextual = result.get("contextual", [])

        baseline_contents = {memory.get("content") for memory in baseline}
        contextual_contents = {memory.get("content") for memory in contextual}

        if expected is None:
            if not baseline:
                baseline_correct += 1
            if not contextual:
                contextual_correct += 1
        else:
            if expected in baseline_contents:
                baseline_correct += 1
            if expected in contextual_contents:
                contextual_correct += 1

    baseline_rate = baseline_correct / total * 100 if total > 0 else 0
    contextual_rate = contextual_correct / total * 100 if total > 0 else 0

    baseline_ir = evaluate_retrieval_ir(results, k=3, mode_key="baseline")
    contextual_ir = evaluate_retrieval_ir(results, k=3, mode_key="contextual")

    return {
        "total_scenarios": total,
        "baseline_correct": baseline_correct,
        "contextual_correct": contextual_correct,
        "baseline_success_rate": round(baseline_rate, 2),
        "contextual_success_rate": round(contextual_rate, 2),
        "baseline_ir": baseline_ir,
        "contextual_ir": contextual_ir,
    }
