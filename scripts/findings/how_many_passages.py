"""How many passages should go to the chat model? Writes ``frontend/src/content/findings/how-many-passages.json``.

    python scripts/fetch_models.py
    python scripts/findings/how_many_passages.py

Changed: how many passages are sent, from 1 to 20, for a few passage sizes. Held fixed: everything else, at the
product's defaults. No chat model takes part: this measures whether the answer reached the prompt, and how much text
came with it. What a model makes of a longer prompt is not measured here.
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any, Dict, NamedTuple

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # a script finds only the modules beside it

from scripts.findings import harness as h
from scripts.findings import results as r
from scripts.findings.data import DataSet, papers, wikipedia

np = h.np  # not imported above: the harness has to say first with how many threads numpy works

SIZES = (200, 500, 1000, 2000)
COUNTS = range(1, 21)
IN_TABLES = (1, 2, 3, 4, 5, 6, 8, 10, 15, 20)
SHOWN = (h.CUT.chunk_size, max(SIZES))  # in the tables, whose rows hold the other sizes too: more would not fit a phone


class Sent(NamedTuple):
    """What was sent for each question, by how many passages the product was asked for."""

    answered: Dict[int, np.ndarray]  # 1 if one of them holds an answer
    characters: Dict[int, int]  # of all of them, on average
    reordered: float  # the share of questions whose first five passages are others when 20 are asked for
    in_a_file: float  # passages, on average: a file with few of them is soon sent whole


def measured(data: DataSet, size: int) -> Sent:
    library = h.Library(data, size)
    found, rights = library.find(), [library.right(question) for question in data.questions]
    answered, characters = {}, {}
    for count in COUNTS:
        sent = [lists.first(count) for lists in found]
        answered[count] = np.array([not right.isdisjoint(rows) for rows, right in zip(sent, rights)], dtype=float)
        characters[count] = round(float(np.mean([library.lengths[rows].sum() for rows in sent])))
    reordered = h.share([lists.first(max(COUNTS))[:5] != lists.first(5) for lists in found])
    print(f"{data.name} {size}: {h.clock()}", flush=True)
    return Sent(answered, characters, reordered, round(len(library.passages) / len(data.documents), 1))


def main() -> None:
    sets = [wikipedia(), papers()]
    jobs = [(data, size) for data in sets for size in SIZES]
    results = {(data.name, size): sent for (data, size), sent in zip(jobs, h.side_by_side(measured, jobs))}
    facts: Dict[str, Any] = {
        "what_was_measured": "whether the answer reached the prompt, not what a chat model made of it",
        "passages_sent_by_default": h.SENT, "most_passages": max(COUNTS), "default_size": h.CUT.chunk_size,
        "default_overlap": h.CUT.overlap, "candidates": h.SEARCH.candidates_per_modality, "merge_constant": h.SEARCH.rrf_k,
    }
    sweeps: Dict[str, Any] = {}
    tables: Dict[str, Any] = {}
    for data in sets:
        name, groups = data.name, [question.group for question in data.questions]
        facts |= h.counted(data)
        facts[f"{name}_chars_in_a_file"] = round(facts[f"{name}_characters"] / len(data.documents))
        own = {size: results[name, size] for size in SIZES}
        for size, sent in own.items():
            for count in COUNTS:
                facts[f"{name}_answered_with_{count}_size_{size}"] = h.share(sent.answered[count])
                facts[f"{name}_chars_with_{count}_size_{size}"] = sent.characters[count]
            for goal in (80, 90):
                enough = next((count for count in COUNTS if sent.answered[count].mean() >= goal / 100), None)
                facts[f"{name}_passages_for_{goal}_percent_size_{size}"] = enough or f"more than {max(COUNTS)}"
            for fewer, more in ((1, 3), (3, 5), (3, 10), (5, 10), (10, 20)):
                facts |= h.gap(
                    f"{name}_answered_with_{more}_vs_{fewer}_size_{size}", sent.answered[more], sent.answered[fewer], groups,
                )
            facts[f"{name}_first_five_change_when_20_are_asked_size_{size}"] = sent.reordered
            facts[f"{name}_passages_in_a_file_size_{size}"] = sent.in_a_file

        share_axis = r.axis("Questions with the answer in the prompt", "share")
        what = h.SETS[name]
        sweeps[f"{name}_by_passages"] = r.sweep(
            f"{what}: more passages, more answers in the prompt", r.axis("Passages sent", "count"), share_axis,
            [r.line(f"Passages of {size:,}", [
                (n, h.share(sent.answered[n])) for n in COUNTS
            ], usual=size == h.CUT.chunk_size) for size, sent in own.items()],
            h.SENT,
        )
        sweeps[f"{name}_by_characters"] = r.sweep(
            f"{what}: the same, by how much text is sent", r.axis("Characters sent", "chars", log=True), share_axis,
            [r.line(f"Passages of {size:,}", [
                (sent.characters[n], h.share(sent.answered[n])) for n in COUNTS
            ], usual=size == h.CUT.chunk_size) for size, sent in own.items()],
            own[h.CUT.chunk_size].characters[h.SENT],
        )
        tables[name] = r.table(
            "The answer is in the prompt, by passage size and by passages sent", [
                ("sent", "Passages sent", "count"), *(column for size in SHOWN for column in (
                    (f"answered_{size}", f"Passages of {size:,}", "share"), (f"chars_{size}", f"Sent, at {size:,}", "chars"),
                )),
            ], [{
                "sent": n, **{f"answered_{size}": h.share(sent.answered[n]) for size, sent in own.items()},
                **{f"chars_{size}": sent.characters[n] for size, sent in own.items()},
            } for n in IN_TABLES],
        )
    r.write("how-many-passages", {
        "made": r.made("how_many_passages", sets, **{
            "overlap": h.CUT.overlap, "candidates from each search": h.SEARCH.candidates_per_modality,
            "merge constant": h.SEARCH.rrf_k, "second reading": "off",
        }),
        "facts": facts, "sweeps": sweeps, "bars": {}, "tables": tables,
    })


if __name__ == "__main__":
    main()
