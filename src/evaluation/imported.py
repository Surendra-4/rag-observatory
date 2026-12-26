"""
Test questions from a file: CSV as a spreadsheet writes it, or JSON Lines.

A line is one question with, if it has them, the right answer, a file and the words of it that hold the answer. Lines with the
same question are one question with several marks, so the same file taken in twice adds nothing. A line that does not
fit is named with its number and the reason, and leaves nothing behind; the others are taken.

Every cell is text and nothing else: one that begins with ``=``, ``+``, ``-`` or ``@`` is kept as it was written, and
given out like that. A file for a spreadsheet, should one ever be written from test questions, has to take care of
them itself.
"""

from __future__ import annotations

import csv
import json
import uuid
from io import StringIO
from typing import Any, Dict, Iterator, List, Mapping, NamedTuple, Optional, Sequence, Tuple, Union

from src.characters import whole_characters
from src.evaluation.contracts import ANSWER_CHARS, MARKS, QUESTION_CHARS, QUOTE_CHARS, Mark, MarkedQuestion
from src.evaluation.sets import Files, each_once
from src.loaders.csv_loader import how_it_is_written

#: How many lines are read, and of how many that do not fit the reason is given one by one.
LINES, NAMED = 5_000, 100

#: The names a column or a field can have. ``user_input`` and ``reference`` are those of RAGAS.
_NAMES: Dict[str, Tuple[str, ...]] = {
    "question": ("question", "user input"),
    "answer": ("answer", "right answer", "reference"),
    "file": ("file", "document", "doc id"),
    "quote": ("quote", "quoted words"),
    "degree": ("degree",),
    "start": ("start",),  # which of several places is meant, as the site stores it
    "not_in_files": ("not in files",),
    "marks": ("marks",),
}
#: Of a table without names over its columns.
_ORDER = ("question", "answer", "file", "quote")
_YES = ("yes", "true", "1", "x")

NOT_CSV, NOT_JSON = "This line cannot be read as CSV.", "This line is not JSON."
NO_OBJECT = "This line is no object with a question in it."
NO_QUESTION = "There is no question in this line."
NO_WORDS, NO_FILE = "It names a file and quotes no words of it.", "It quotes words and does not say from which file."
DEGREES = "The degree is 3 (it answers the question), 2 (it helps) or 1 (it touches it)."
CONTRADICTION = "It says that the files do not have the answer, and quotes them."
OTHER_ANSWER = "This question is there already, with another right answer."


class Problem(NamedTuple):
    line: int  # from 1
    message: str


class Taken(NamedTuple):
    questions: List[MarkedQuestion]  # those that were there and the new ones
    added: int  # how many are new
    problems: List[Problem]


class _DoesNotFit(Exception):
    """Why a line is not taken, for the person who sent it."""


#: The fields of a line by the names of ``_NAMES``, or why it has none.
_Line = Tuple[int, Union[Mapping[str, Any], _DoesNotFit]]


def take(form: str, text: str, files: Files, have: Sequence[MarkedQuestion], most: int) -> Taken:
    """``have`` with the questions in ``text``, up to ``most`` in all. It is read line by line, and no further than there is
    room."""
    questions, problems = list(have), []
    at: Dict[str, int] = {}  # where a question stands in ``questions``; of two with the same words the first
    for n, question in enumerate(questions):
        at.setdefault(question.question.strip(), n)
    left_out: Optional[Problem] = None
    text = text.replace("\x00", "").lstrip("\ufeff")
    for number, (line, fields) in enumerate((_csv if form == "csv" else _json_lines)(text), 1):
        if number > LINES:
            left_out = Problem(line, f"An import reads up to {LINES:,} lines. This one and those after it were left out.")
            break
        try:
            if isinstance(fields, _DoesNotFit):
                raise fields
            asked = _text(fields, "question", QUESTION_CHARS)
            if not asked:
                raise _DoesNotFit(NO_QUESTION)
            if asked in at:
                questions[at[asked]] = _with_line(asked, questions[at[asked]], fields, files)
            elif len(questions) >= most:
                left_out = Problem(line, f"A test set holds up to {most} questions. This line and those after it were left out.")
                break
            else:
                questions.append(_with_line(asked, None, fields, files))
                at[asked] = len(questions) - 1
        except _DoesNotFit as why:
            problems.append(Problem(line, str(why)))
    if len(problems) > NAMED + 1:
        others = f"{len(problems) - NAMED} more lines do not fit, from this one on."
        problems[NAMED:] = [Problem(problems[NAMED].line, others)]
    return Taken(questions, len(questions) - len(have), problems + ([left_out] if left_out else []))


# --------------------------------------------------------------------------- #
# Lines
# --------------------------------------------------------------------------- #


def _csv(text: str) -> Iterator[_Line]:
    # newline="": a line may end in any way, and a cell may hold lines of its own.
    rows = csv.reader(StringIO(text, newline=""), **how_it_is_written(text))
    names: Optional[List[Optional[str]]] = None
    while True:
        line = rows.line_num + 1  # where the row begins
        try:
            row = next(rows)
        except StopIteration:
            return
        except csv.Error:
            yield line, _DoesNotFit(NOT_CSV)
            continue
        if not any(cell.strip() for cell in row):
            continue
        if names is None:
            names = [_name_of(cell) for cell in row]
            if "question" in names:
                continue
            names = list(_ORDER)
        yield line, {name: cell for name, cell in zip(names, row) if name}


def _json_lines(text: str) -> Iterator[_Line]:
    for line, written in enumerate(StringIO(text), 1):  # at "\n" alone: JSON may hold the other line ends as they are
        if not written.strip():
            continue
        try:
            fields = json.loads(written)
        except (ValueError, RecursionError):
            yield line, _DoesNotFit(NOT_JSON)
            continue
        yield line, _named(fields) if isinstance(fields, dict) else _DoesNotFit(NO_OBJECT)


def _name_of(cell: str) -> Optional[str]:
    plain = " ".join(cell.replace("_", " ").casefold().split())
    return next((name for name, known in _NAMES.items() if plain in known), None)


def _named(fields: Mapping[str, Any]) -> Dict[str, Any]:
    return {name: value for key, value in fields.items() if (name := _name_of(key))}


# --------------------------------------------------------------------------- #
# From a line to a question
# --------------------------------------------------------------------------- #


def _with_line(asked: str, before: Optional[MarkedQuestion], fields: Mapping[str, Any], files: Files) -> MarkedQuestion:
    """The question of a line, or ``before`` with what the line adds to it."""
    answer = _text(fields, "answer", ANSWER_CHARS) or None
    marks = _marks_in(fields, files)
    absent = str(fields.get("not_in_files") or "").strip().casefold() in _YES
    if before is None:
        before = MarkedQuestion(id=uuid.uuid4().hex, question=asked, answer=answer, not_in_files=absent)
    elif answer and before.answer and answer != before.answer:
        raise _DoesNotFit(OTHER_ANSWER)
    marks = each_once([*before.marks, *marks])
    if len(marks) > MARKS:
        raise _DoesNotFit(f"A question can have up to {MARKS} quotes, and this one has them already.")
    if marks and (absent or before.not_in_files):
        raise _DoesNotFit(CONTRADICTION)
    return before.model_copy(update={"answer": before.answer or answer, "not_in_files": absent or before.not_in_files, "marks": marks})


def _marks_in(fields: Mapping[str, Any], files: Files) -> List[Mark]:
    """The words that a line quotes: in fields of its own, or in a list as the site stores them."""
    several = fields.get("marks") or []
    if not isinstance(several, list) or not all(isinstance(one, dict) for one in several):
        raise _DoesNotFit("“marks” is no list of quotes.")
    marks = []
    for one in (fields, *map(_named, several)):
        name, quote = _text(one, "file", None), _text(one, "quote", QUOTE_CHARS)
        if name and not quote:
            raise _DoesNotFit(NO_WORDS)
        if quote and not name:
            raise _DoesNotFit(NO_FILE)
        if quote:
            start = one.get("start")
            near = start if isinstance(start, int) and start >= 0 else None
            marks.append(_mark(name, quote, _degree(one.get("degree")), near, files))
    return marks


def _mark(name: str, quote: str, degree: int, near: Optional[int], files: Files) -> Mark:
    """The words ``quote`` in the file called ``name``: in the newest that holds them, if there are several."""
    named = files.named(name)
    shown = name if len(name) <= 100 else f"{name[:99]}…"
    if not named:
        raise _DoesNotFit(f"You have no file called “{shown}”.")
    for doc_id in named:
        mark = files.placed(Mark(doc_id=doc_id, quote=quote, degree=degree, start=near))
        if mark.start is not None:
            return mark
    raise _DoesNotFit(f"These words are not in “{shown}”.")


def _degree(value: Any) -> int:
    written = str(value if value is not None else "").strip() or "3"
    if written not in ("1", "2", "3"):
        raise _DoesNotFit(DEGREES)
    return int(written)


def _text(fields: Mapping[str, Any], name: str, most: Optional[int]) -> str:
    value = fields.get(name)
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        value = str(value)
    if value is not None and not isinstance(value, str):
        raise _DoesNotFit(f"“{name}” is no text.")
    text = whole_characters(value or "").replace("\x00", "").strip()
    if most is not None and len(text) > most:
        called = {"question": "The question has", "answer": "The right answer has", "quote": "The quoted words have"}[name]
        raise _DoesNotFit(f"{called} {len(text):,} characters. It can have up to {most:,}." if name != "quote" else
                          f"{called} {len(text):,} characters. Quote one sentence, of up to {most:,}.")
    return text
