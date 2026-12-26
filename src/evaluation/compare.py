"""
Two runs on the same test questions: how far they lie apart, and how sure that is.

Both runs answered the same questions, so they are compared question by question. For each metric the questions are
drawn again at random, as many as there are, 10,000 times: between ``low`` and ``high`` lies the difference of the
averages in the middle 95% of these draws. With 0 between the two there is no clear difference. The draws are the
same every time, so the same two runs always give the same interval. No value is called good or bad here.
"""

from __future__ import annotations

from functools import lru_cache
from typing import Any, Dict, Iterable, List, NamedTuple, Optional

import numpy as np

from src.evaluation.contracts import METRICS, Metric, Result, Run
from src.pipelines.contracts import Refused

DRAWS, SEED = 10_000, 20261224  # as in scripts/findings/harness.py
FEW = 30  # questions

FEW_QUESTIONS = "This finds large differences only."
OTHER_K = "The two runs looked at a different number of passages ({} and {}), so the metrics that depend on it are left out."
OTHER_JUDGE = "The answers were not all judged by the same model with the same prompt, so the judged metrics are left out."


class ComparedMetric(NamedTuple):
    """One metric, over the questions for which both runs have a value: the averages too, so that they differ by just
    ``difference``. How many those are is ``better + worse + same``."""

    id: str
    a: Optional[float]
    b: Optional[float]
    difference: Optional[float]  # b less a
    low: Optional[float]  # None: fewer than two questions, of which no draw says anything
    high: Optional[float]
    better: int  # questions that b did better
    worse: int
    same: int


class Comparison(NamedTuple):
    metrics: List[ComparedMetric]
    questions: int  # that both runs came to an end with
    warning: Optional[str]


def average(values: Iterable[Optional[float]]) -> Optional[float]:
    """The mean of those that are there. None if there is none: a metric that says nothing about any question."""
    there = [value for value in values if value is not None]
    return sum(there) / len(there) if there else None


def averages(run: Run) -> Dict[str, Optional[float]]:
    """Each metric of a run over its questions. A question that a metric says nothing about, or that could not be done,
    is in no average."""
    done = [result for result in run.results if result.problem is None]
    return {id_: average(result.scores.get(id_) for result in done) for id_ in run.metrics}


def compare(a: Run, b: Run) -> Comparison:
    """``b`` against ``a``. Refuses two runs that did not ask the same questions with the same right answers and marks."""
    if _asked(a) != _asked(b):
        raise Refused(
            "These two runs were not made with the same test questions, so they cannot be compared. Measure both pipelines on "
            "the test set as it is now.", code="other_questions", status=409,
        )
    of_a, of_b = ({result.question_id: result for result in run.results if result.problem is None} for run in (a, b))
    pairs = [(result, of_b[id_]) for id_, result in of_a.items() if id_ in of_b]
    metrics = [metric for metric in METRICS if metric.id in a.metrics and metric.id in b.metrics]
    warnings = [FEW_QUESTIONS] if len(pairs) < FEW else []
    if a.k != b.k and any(metric.at_k for metric in metrics):
        metrics = [metric for metric in metrics if not metric.at_k]
        warnings.append(OTHER_K.format(a.k, b.k))
    if len(_judges(pair for both in pairs for pair in both)) > 1 and any(metric.kind == "judged" for metric in metrics):
        metrics = [metric for metric in metrics if metric.kind != "judged"]
        warnings.append(OTHER_JUDGE)
    compared = [_compared(metric, [(x.scores.get(metric.id), y.scores.get(metric.id)) for x, y in pairs]) for metric in metrics]
    return Comparison(compared, len(pairs), " ".join(warnings) or None)


def _asked(run: Run) -> Dict[str, Any]:
    """What was asked, by the id of the question. Not where the marks stand: a file that was deleted since has no place
    for its marks, and those questions have no value in the later run."""
    return {
        question.id: (
            question.question, question.answer or None, question.not_in_files,
            sorted((mark.doc_id, mark.quote, mark.degree) for mark in question.marks),
        ) for question in run.test_set.questions
    }


def _judges(results: Iterable[Result]) -> set:
    return {(result.verdict.model, result.verdict.prompt) for result in results if result.verdict is not None}


def _compared(metric: Metric, scores: List[Any]) -> ComparedMetric:
    both = np.array([pair for pair in scores if None not in pair], dtype=float).reshape(-1, 2)
    n = len(both)
    if not n:
        return ComparedMetric(metric.id, None, None, None, None, None, 0, 0, 0)
    a, b = (float(mean) for mean in both.mean(axis=0))
    apart = both[:, 1] - both[:, 0]
    low, high = np.percentile(_draws(n) @ apart / n, [2.5, 97.5]).tolist() if n > 1 else (None, None)
    ahead = {True: apart, False: -apart, None: 0 * apart}[metric.more_is_better]
    better, worse = int((ahead > 1e-9).sum()), int((ahead < -1e-9).sum())  # less is only the last digits of a float
    return ComparedMetric(metric.id, a, b, b - a, low, high, better, worse, n - better - worse)


@lru_cache(maxsize=1)
def _draws(n: int) -> np.ndarray:
    """How often each question comes up in each of ``DRAWS`` draws of ``n``, with replacement. The next metric has mostly
    as many."""
    return np.random.default_rng(SEED).multinomial(n, np.full(n, 1 / n), size=DRAWS).astype(float)
