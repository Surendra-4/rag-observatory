"""
One ranking out of the lists of several searches.

A passage that a list does not hold gets nothing from it. Of equals the one that was seen first stays first, going
through the search by meaning and then the one by words, as :func:`src.rrf.rrf_with_ranks` does.
"""

from __future__ import annotations

from typing import Callable, Dict, List, Mapping, Sequence

from src.pipelines.contracts import MEANING, WORDS, Hit
from src.pipelines.spec import Searching

#: What each passage of a list gets for standing in it.
_Points = Callable[[Sequence[Hit]], Sequence[float]]


def by_place(lists: Mapping[str, List[Hit]], searching: Searching) -> List[Hit]:
    """By the places alone (RRF): the sum of 1 / (constant + place). At a weight of one half each list counts once,
    which is what the site does."""
    return _merged(lists, searching, lambda hits: [1.0 / (searching.constant + place) for place in range(1, len(hits) + 1)])


def by_score(lists: Mapping[str, List[Hit]], searching: Searching) -> List[Hit]:
    """By the scores, each list first brought to one scale: ``range`` puts its lowest at 0 and its highest at 1,
    ``spread`` puts 0 and 1 at three standard deviations below and above its mean."""
    scaled = _by_range if searching.scale == "range" else _by_spread
    merged = _merged(lists, searching, lambda hits: scaled([hit.score for hit in hits]))
    return [hit._replace(score=hit.score / len(lists)) for hit in merged]  # so that 1 is the most there is


def _merged(lists: Mapping[str, List[Hit]], searching: Searching, points: _Points) -> List[Hit]:
    scores: Dict[int, float] = {}
    ranks: Dict[int, Dict[str, int]] = {}
    counts = _counts(lists, searching)
    for name in sorted(lists, key=lambda name: (name != MEANING, name != WORDS)):
        for place, (hit, point) in enumerate(zip(lists[name], points(lists[name])), 1):
            scores[hit.row] = scores.get(hit.row, 0.0) + counts.get(name, 1.0) * point
            ranks.setdefault(hit.row, {})[name] = place
    return [Hit(row, scores[row], ranks[row]) for row in sorted(scores, key=lambda row: -scores[row])]


def _counts(lists: Mapping[str, List[Hit]], searching: Searching) -> Dict[str, float]:
    """How much each list counts, 1 on average. The weight is between the two searches: with one of them alone there is
    nothing to weigh."""
    if MEANING not in lists or WORDS not in lists:
        return {}
    return {MEANING: 2 * searching.meaning_weight, WORDS: 2 * (1 - searching.meaning_weight)}


def _by_range(scores: Sequence[float]) -> List[float]:
    return _between(min(scores), max(scores), scores) if scores else []


def _by_spread(scores: Sequence[float]) -> List[float]:
    if not scores:
        return []
    mean = sum(scores) / len(scores)
    deviation = (sum((score - mean) ** 2 for score in scores) / len(scores)) ** 0.5
    return _between(mean - 3 * deviation, mean + 3 * deviation, scores)


def _between(low: float, high: float, scores: Sequence[float]) -> List[float]:
    """``low`` as 0 and ``high`` as 1. Where all scores are the same, each is the best of its list."""
    if min(scores) == max(scores):
        return [1.0] * len(scores)
    return [(score - low) / (high - low) for score in scores]
