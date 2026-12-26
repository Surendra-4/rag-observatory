"""
Metrics of an answer that need no judge, and what an answer takes.

As in :mod:`src.evaluation.measures`, the last paragraph of each, "It does not say", is what the Evaluate room prints under its
card.
"""

from __future__ import annotations

import re
import string
import unicodedata
from collections import Counter
from typing import List, Optional

from src.evaluation.contracts import Case, Score

#: The stage of ``Case.ms`` in which the chat model writes the answer. All others are for finding.
WRITING = "writing"

NO_ANSWER = Score(None, "no answer")
NO_RIGHT_ANSWER = Score(None, "no right answer")
NO_TIME = Score(None, "no time was taken")

# "[1]", "[2, 3]", and the other ways models write them, as in frontend/src/lib/utils/citations.ts.
_NUMBERS = r"\d{1,3}(?:\s*,\s*\d{1,3})*"
_CITATION = re.compile(rf"\[{_NUMBERS}\]|【\s*{_NUMBERS}\s*(?:†[^】]*)?】|［\s*{_NUMBERS}\s*］")
_ARTICLE = re.compile(r"\b(?:a|an|the)\b")


def _none(case: Case) -> Optional[Score]:
    """Why the answer cannot be held against the right one; None: it can."""
    if case.answer is None:
        return NO_ANSWER
    return None if _words(case.question.answer or "") else NO_RIGHT_ANSWER


def _words(text: str) -> List[str]:
    """The words of an answer, tidied as SQuAD does it: small letters, no punctuation, no English article. The numbers of
    cited passages go first, or no answer that names its sources could match."""
    text = _CITATION.sub(" ", unicodedata.normalize("NFC", text)).lower()
    kept = "".join(c for c in text if c not in string.punctuation and not unicodedata.category(c).startswith("P"))
    return _ARTICLE.sub(" ", kept).split()


def similarity(case: Case, k: int) -> Score:
    """Says the same, in vectors (semantic similarity): the cosine of the vectors of the answer and of the right answer.
    1: they point the same way.

    It does not say whether the answer is right. "Is allowed" and "is not allowed" are close to each other. The scale
    depends on the model that makes the vectors, so compare only within one."""
    if case.answer is not None and case.question.answer and case.alike is None:
        return Score(None, "no vectors of the answers")
    return _none(case) or Score(case.alike)


def exact_match(case: Case, k: int) -> Score:
    """The same words (exact match): 1 if the answer and the right answer are equal, else 0. Capital letters, punctuation,
    the articles "a", "an" and "the" and the numbers of cited passages are not looked at.

    It does not say anything about an answer in whole sentences, which is never word for word the right one. It is for
    short facts: a name, a date, a number."""
    return _none(case) or Score(float(_words(case.answer or "") == _words(case.question.answer or "")))


def word_f1(case: Case, k: int) -> Score:
    """Shared words (word F1, as SQuAD has it): the words that the answer and the right answer share, as a share of each of
    the two, brought together as 2 x precision x recall, divided by precision + recall. Tidied as for the exact match.

    It does not say whether the answer is right: a "not" too many costs one word. A long answer loses, even if all it adds
    is true. In a script without spaces between words it is no better than the exact match."""
    said, right = _words(case.answer or ""), _words(case.question.answer or "")
    shared = sum((Counter(said) & Counter(right)).values())
    return _none(case) or Score(2 * shared / (len(said) + len(right)))


def citations_present(case: Case, k: int) -> Score:
    """Names a source (citations present): 1 if the answer cites at least one of the passages it was given by its number,
    else 0. An answer that says the files do not have it needs none, and has no value.

    It does not say whether the cited passage supports the answer. That takes a judge."""
    if case.answer is None:
        return NO_ANSWER
    if case.declined:
        return Score(None, "it says that the files do not have the answer")
    return Score(float(any(1 <= number <= len(case.sent) for number in case.cited)))


def declined_rightly(case: Case, k: int) -> Score:
    """Declines when it should (abstention): of a question that the files do not answer, 1 if the answer says so, else 0.
    Its average is the share of such questions that were declined.

    It does not say anything alone: a pipeline that always declines has 1 here. Read it beside "Declines when it should
    not"."""
    if not case.question.not_in_files:
        return Score(None, "the files have the answer")
    return _declined(case)


def declined_wrongly(case: Case, k: int) -> Score:
    """Declines when it should not (abstention): of a question that the files do answer, 1 if the answer says that they do
    not, else 0. Lower is better. Its average is the share of such questions that were declined.

    It does not say whether the search or the chat model was at fault: with the right passage missing, declining is what
    the chat model is asked to do."""
    if case.question.not_in_files:
        return Score(None, "the files do not have the answer")
    return _declined(case)


def _declined(case: Case) -> Score:
    return NO_ANSWER if case.answer is None or case.declined is None else Score(float(case.declined))


def time_to_find(case: Case, k: int) -> Score:
    """Time to find (latency of the search): the milliseconds of every stage before the answer is written, together.

    It does not say how long it takes on another machine or with more files, and one question tells little: look at the
    middle one and at the slowest."""
    return Score(sum(ms for stage, ms in case.ms.items() if stage != WRITING)) if case.ms else NO_TIME


def time_to_answer(case: Case, k: int) -> Score:
    """Time to the whole answer (latency): the milliseconds of all stages together, the writing included.

    It does not say when the first word was there, which is what a person waits for. Most of it is the chat model's, and
    changes with how busy its provider is."""
    if case.answer is None:
        return NO_ANSWER
    return Score(sum(case.ms.values())) if WRITING in case.ms else NO_TIME


def tokens(case: Case, k: int) -> Score:
    """Tokens: how many the chat model read and wrote for this question, as its provider counted them.

    It does not say what they cost: those that are written usually cost more than those that are read."""
    if case.answer is None:
        return NO_ANSWER
    return Score(float(case.read + case.wrote)) if case.read + case.wrote else Score(None, "the tokens were not counted")


def cost(case: Case, k: int) -> Score:
    """Cost: the tokens read and written, each times the list price of the model, in US dollars.

    It does not say what was paid. It is an estimate from list prices of a certain day, and a free plan costs nothing."""
    if case.answer is None:
        return NO_ANSWER
    return Score(None, "the price of the model is not known") if case.usd is None else Score(case.usd)
