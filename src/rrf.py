"""
Reciprocal Rank Fusion (Cormack et al., CIKM 2009).

Given multiple ranked lists of items, RRF combines them into a single
ranking using a rank-based score:

    RRF(d) = Σ_i  1 / (k_rrf + rank_i(d))

where ``rank_i(d)`` is the 1-indexed position of item ``d`` in modality
``i``. Items missing from a modality contribute nothing for that modality.

Why rank-based fusion (vs. linear score combination):

* Scale-invariant: works across heterogeneous retrievers (BM25 / cosine /
  cross-encoder) without per-modality score normalization.
* Hyperparameter-light: only ``k_rrf`` (default 60 from the original paper);
  results are robust over a wide range.
* Empirically strong: TREC studies show RRF beats hand-tuned linear
  fusion on most datasets without per-dataset tuning.

This module is deliberately decoupled from any retriever — it operates on
plain item identifiers so it can be unit-tested in isolation and reused
for arbitrary fusion problems.
"""

from __future__ import annotations

from typing import Any, Dict, Hashable, List, Mapping, Sequence


def rrf_with_ranks(
    ranked_lists: Mapping[str, Sequence[Hashable]],
    k: int = 60,
) -> List[Dict[str, Any]]:
    """
    RRF variant that also reports each item's per-modality rank.

    Useful for retrieval transparency — the caller can see whether a
    candidate was a vector hit, a BM25 hit, or both.

    Args:
        ranked_lists: A mapping of modality name → ranked list. Each ranked
            list is in descending relevance order (first item is rank 1).
        k: RRF dampening constant.

    Returns:
        A list of dicts ``{"item", "score", "ranks"}`` where ``ranks`` is a
        ``{modality_name: rank}`` mapping with rank 1-indexed (only modalities
        in which the item appeared are included).

        Sorted by score descending; deterministic on ties.
    """
    if k <= 0:
        raise ValueError(f"RRF k must be > 0, got {k}")

    scores: Dict[Hashable, float] = {}
    ranks: Dict[Hashable, Dict[str, int]] = {}
    first_seen: Dict[Hashable, int] = {}

    counter = 0
    for modality, ranked in ranked_lists.items():
        for rank_zero_based, item in enumerate(ranked):
            rank = rank_zero_based + 1
            scores[item] = scores.get(item, 0.0) + 1.0 / (k + rank)
            ranks.setdefault(item, {})[modality] = rank
            if item not in first_seen:
                first_seen[item] = counter
                counter += 1

    fused: List[Dict[str, Any]] = [
        {"item": item, "score": scores[item], "ranks": ranks[item]}
        for item in scores
    ]
    fused.sort(key=lambda r: (-r["score"], first_seen[r["item"]]))
    return fused
