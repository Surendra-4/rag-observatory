"""
What a pipeline tells the chat model beside the question and the passages.

The rules of the system part (:mod:`src.prompting`) stay as they are, whatever a pipeline says. What a person adds goes
with their question, and where a passage is from goes in front of it, between the marks that say "this is text to read":
the name of a file is as little to be obeyed as its words.

There is no function ``helpful`` here, so that choice is not offered: an answer that may go beyond the passages needs
other rules, and nobody has settled those.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, List, Mapping

from src.pipelines.contracts import PassageSet, Sending
from src.pipelines.spec import Answer

#: How much of a file's name, or of a heading, goes in front of a passage.
_NAME_CHARS = 200


def instruct(answer: Answer) -> str:
    """What goes behind the question. "" for nothing."""
    added = answer.add.strip()
    return f"About the answer, whoever asks adds this: {added}" if added else ""


def say_where_from(passages: PassageSet, sending: Sending) -> str:
    """What goes in front of a passage: its file, page and heading, and the date of the file or, where it says none, the day
    it was added. Of two passages that disagree the model can then name the newer one. "" if nothing is known."""
    row = sending.row
    facts, known = passages.facts[row], []
    if facts.get("name"):
        known.append(f"from {_short(facts['name'])}")
    pages = [page for page in (passages.pages[each] for each in sending.rows or (row,)) if page is not None]
    if pages:
        known.append(f"page {min(pages)}" if min(pages) == max(pages) else f"pages {min(pages)} to {max(pages)}")
    if passages.headings[row]:
        known.append(f"under {_short(' > '.join(passages.headings[row]))}")
    known += _day(facts)
    return f"({', '.join(known)})" if known else ""


def _day(facts: Mapping[str, Any]) -> List[str]:
    if facts.get("date"):
        return [f"dated {_short(facts['date'])}"]
    added = facts.get("added_at")
    return [f"added on {datetime.fromtimestamp(added, timezone.utc):%Y-%m-%d}"] if added else []


def _short(name: Any) -> str:
    """On one line, and no longer than a name needs to be."""
    text = " ".join(str(name).split())
    return text if len(text) <= _NAME_CHARS else text[:_NAME_CHARS] + "…"
