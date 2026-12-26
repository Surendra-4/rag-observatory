"""
A measurement as other tools read it.

:func:`as_ragas` gives a line of JSON for each question, with the names that RAGAS has for a ``SingleTurnSample``: ``user_input``,
``retrieved_contexts``, ``reference_contexts``, ``response`` and ``reference``. ``EvaluationDataset.from_jsonl`` reads such a file. The scores
of this site are not in it: RAGAS works out its own.

:func:`as_csv` gives a table with a row for each question, every score in a column of its own.

Both take what ``GET /evaluate/runs/{id}`` answers with, so nothing is in them that the person could not read there. A run holds
places and no words of a file. The words are looked up as it is read, and are missing once a file is gone.
"""

from __future__ import annotations

import csv
import io
import json
from typing import Any, Dict, Iterator, List, Tuple

from src.api.pipeline_schemas import FoundPassage, RunResponse
from src.evaluation.contracts import MarkedQuestion, Result, Stretch
from src.pipelines.contracts import Refused

#: What a spreadsheet takes for the beginning of a formula.
_BEGINS_A_FORMULA = ("=", "+", "-", "@", "\t", "\r")


def as_ragas(run: RunResponse) -> str:
    """A line for each question that was done. A field that has nothing to say is left out."""
    lines = []
    for question, result in _done(run):
        sample: Dict[str, Any] = {"user_input": question.question}
        contexts = [text for text in (_words_at(run, place).text for place in _sent(run, result)) if text is not None]
        quotes = [mark.quote for mark in question.marks]
        for name, value in (
            ("retrieved_contexts", contexts), ("reference_contexts", quotes), ("response", result.answer), ("reference", question.answer),
        ):
            if value:
                sample[name] = value
        lines.append(json.dumps(sample, ensure_ascii=False) + "\n")
    return "".join(lines)


def as_csv(run: RunResponse) -> str:
    """A table, with its columns named in the first row. It begins with the mark by which a spreadsheet knows UTF-8."""
    metrics = list(dict.fromkeys(metric for _, result in _done(run) for metric in result.scores))
    held = io.StringIO()
    table = csv.writer(held, lineterminator="\r\n")
    table.writerow([
        "question", "right_answer", "not_in_files", "marked_words", "answer", "sent_from", "tokens_read", "tokens_written", *metrics, "problem",
    ])
    for question, result in _done(run):
        table.writerow([_cell(value) for value in (
            question.question, question.answer, "yes" if question.not_in_files else "no", "\n".join(mark.quote for mark in question.marks),
            result.answer, "\n".join(_from(run, place) for place in _sent(run, result)), result.read, result.wrote,
            *(result.scores.get(metric) for metric in metrics), result.problem,
        )])
    return "\ufeff" + held.getvalue()


def _done(run: RunResponse) -> Iterator[Tuple[MarkedQuestion, Result]]:
    results = {result.question_id: result for result in run.results}
    for question in run.questions:
        if question.id in results:
            yield question, results[question.id]


def _sent(run: RunResponse, result: Result) -> List[Stretch]:
    """What the chat model read or, where only the search was measured, as much of what it found as was measured."""
    return result.sent or result.found[:run.entry.k]


def _words_at(run: RunResponse, place: Stretch) -> FoundPassage:
    """What stands at a place. Without words, if its file is gone. A long run is read without all of its words: a file that leaves some
    out and does not say so would be worth nothing to whoever measures with it."""
    found = run.texts.get(f"{place.doc_id}:{place.start}:{place.end}")
    if found is None:
        raise Refused(
            "The passages of this measurement are more text than one file can hold. Measure fewer questions at a time.",
            code="too_much_text", status=409,
        )
    return found


def _from(run: RunResponse, place: Stretch) -> str:
    name = _words_at(run, place).document_name or "a file that is gone"
    return f"{name}, page {place.page}" if place.page is not None else name


def _cell(value: Any) -> Any:
    """A text that a spreadsheet would work out as a formula gets a ' in front, which it shows as text."""
    if isinstance(value, str) and value.lstrip(" ").startswith(_BEGINS_A_FORMULA):
        return f"'{value}"
    return "" if value is None else value
