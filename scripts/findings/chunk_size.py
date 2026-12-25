"""Which passage size finds the answer? Writes ``frontend/src/content/findings/chunk-size.json``.

    python scripts/fetch_models.py
    python scripts/findings/chunk_size.py

Changed: the passage size, and for some sizes the overlap. Held fixed: everything else, at the product's defaults.
Two ways to count are set against each other. One takes the same number of passages from every size, which hands a
large size far more text. The other fills a prompt with the same number of characters from every size.
"""

from __future__ import annotations

import sys
import time
from functools import partial
from pathlib import Path
from typing import Any, Dict, List, NamedTuple, Sequence, Tuple

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # a script finds only the modules beside it

from scripts.findings import harness as h
from scripts.findings import results as r
from scripts.findings.data import DataSet, ink, papers, wikipedia
from src.chunker import TextChunker

np = h.np  # not imported above: the harness has to say first with how many threads numpy works

SIZES = {"wikipedia": (200, 300, 500, 750, 1000, 1500, 2000, 3000), "papers": (200, 500, 1000, 2000, 3000)}
BUDGETS = (1500, 3000, 6000, 12000)  # characters of passages in a prompt. The product sends about the first of them.
MAIN = 3000  # the budget at which overlaps and single searches are compared
SIZE, OVERLAP = h.CUT.chunk_size, h.CUT.overlap
OVERLAPS = [(SIZE, 0), (SIZE, OVERLAP), (SIZE, SIZE // 4), (SIZE, SIZE // 2)]  # for wikipedia
MEASURES = (*(f"recall_at_{k}" for k in h.AT), "mrr", *(f"in_{budget}_chars" for budget in BUDGETS))
TIMED_CHARACTERS, ROUNDS = 200_000, 3
VECTOR_BYTES = 384 * 4
BY_SIZE, SHARE = r.axis("Passage size", "chars", log=True), r.axis("Questions", "share")


class Cut(NamedTuple):
    """What became of a data set at one passage size and overlap."""

    passages: int
    characters: float  # of a passage, on average
    read: float  # the share of all characters that the embedding model reads
    held: float  # the share of questions with an answer that stands whole in some passage
    values: Dict[str, Dict[str, np.ndarray]]  # by search, then by measure: one for each question
    whole: Dict[int, float]  # by budget: the merged search again, for a prompt that takes no part of a passage
    anywhere: float  # the merged search again, if a passage with the answer's words at another place is right too


Cuts = Dict[Tuple[int, int], Cut]  # of one data set, by passage size and overlap


def measured(data: DataSet, size: int, overlap: int) -> Cut:
    library = h.Library(data, size, overlap)
    found, rights = library.find(), [library.right(question) for question in data.questions]
    values, whole = {}, {}
    for search in h.SEARCHES:
        values[search] = h.judged([lists.first(max(h.AT), search) for lists in found], rights)
        for budget in BUDGETS:
            within = np.array([
                library.answered_within(budget, library.to_fill(budget, lists, search), right, question.marks)
                for lists, right, question in zip(found, rights, data.questions)
            ], dtype=float)
            values[search][f"in_{budget}_chars"] = within[:, 0]
            if search == "merged":
                whole[budget] = h.share(within[:, 1])
    print(f"{data.name} {size}/{overlap}: {len(library.passages)} passages, {h.clock()}", flush=True)
    return Cut(
        len(library.passages), float(library.lengths.mean()),
        round(read_by_the_model(library.texts) / int(library.lengths.sum()), 4),
        h.share([*map(bool, rights)]), values, whole, h.share(anywhere(library, found)),
    )


def anywhere(library: h.Library, found: Sequence[h.Found]) -> List[bool]:
    """For each question, whether the words of an answer are in one of the first five passages, wherever they stand."""
    files, passages = [ink(document.text) for document in library.data.documents], [*map(ink, library.texts)]
    return [
        any(files[mark.document][mark.start:mark.end] in passages[row] for mark in question.marks for row in lists.first(5))
        for question, lists in zip(library.data.questions, found)
    ]


def read_by_the_model(texts: List[str]) -> int:
    """How many of the characters of these passages the embedding model reads: it stops after 256 tokens."""
    tokenizer = h.embedder().model._tokenizer
    return sum(
        max(end for _, end in encoded.offsets)
        for start in range(0, len(texts), 1000) for encoded in tokenizer.encode_batch(texts[start:start + 1000])
    )


def seconds_to_embed(data: DataSet) -> Dict[int, float]:
    """For each size, the seconds it takes to turn a million characters of text into vectors, from a part of the data.
    Nothing if the machine was too busy to tell."""
    texts: List[str] = []
    for document in data.documents:
        if sum(map(len, texts)) < TIMED_CHARACTERS:
            texts.append(document.text)

    def once(size: int) -> float:
        passages = [passage for text in texts for passage in TextChunker(size, OVERLAP).cut(text)]
        before = time.perf_counter()
        h.embedder().encode(passages, show_progress=False, input_type="passage")
        return time.perf_counter() - before

    made_by = "src/chunker.py", "src/embedder.py", "src/onnx_models.py", "models/embedder/model.onnx"
    seconds = {}
    for size in SIZES[data.name]:
        try:
            taken = h.fastest(partial(once, size), ROUNDS, ["embed", r.machine(), str((size, OVERLAP)), *texts], made_by)
        except h.NotQuiet:
            return {}
        seconds[size] = round(float(taken) / sum(map(len, texts)) * 1e6, 1)
    return seconds


def facts_by_size(name: str, own: Dict[int, Cut], groups: Sequence[int]) -> Dict[str, Any]:
    facts: Dict[str, Any] = {}
    for size, cut in own.items():
        facts |= {
            f"{name}_passages_size_{size}": cut.passages, f"{name}_mean_chars_size_{size}": round(cut.characters),
            f"{name}_read_by_model_size_{size}": cut.read, f"{name}_answer_whole_size_{size}": cut.held,
            f"{name}_recall_at_5_anywhere_size_{size}": cut.anywhere,
            **{f"{name}_in_{budget}_chars_whole_passages_size_{size}": cut.whole[budget] for budget in BUDGETS},
        }
        for search, values in cut.values.items():
            facts |= {f"{name}_{measure}_{search}_size_{size}": h.share(values[measure]) for measure in MEASURES}
        for measure in MEASURES:
            merged, words = cut.values["merged"][measure], cut.values["words"][measure]
            facts |= h.gap(f"{name}_{measure}_merged_vs_words_size_{size}", merged, words, groups)
    for measure in MEASURES:
        for search in h.SEARCHES:
            tried = {size: cut.values[search][measure] for size, cut in own.items()}
            best = max(own, key=lambda size: tried[size].mean())
            facts[f"{name}_{measure}_{search}_best_size"] = best
            facts |= h.gap(f"{name}_{measure}_{search}_best_vs_default", tried[best], tried[SIZE], groups)
            for size in own:
                if search == "merged" and size != SIZE:
                    facts |= h.gap(f"{name}_{measure}_size_{size}_vs_default", tried[size], tried[SIZE], groups)
    return facts


def charts_by_size(name: str, own: Dict[int, Cut]) -> Dict[str, Any]:
    """The same number of passages from every size, and the same number of characters from every size."""
    def by_search(title: str, measure: str) -> Dict[str, Any]:
        return r.sweep(title, BY_SIZE, SHARE, [
            r.line(**label, points=[(size, h.share(cut.values[search][measure])) for size, cut in own.items()])
            for search, label in h.SEARCHES.items()
        ], SIZE)

    return {
        **{
            f"{name}_at_{k}": by_search(f"The answer is in one of the first {k} passages", f"recall_at_{k}")
            for k in (h.SENT, 5)
        },
        f"{name}_in_a_prompt_by_search": by_search(f"The answer is in {MAIN:,} characters of passages", f"in_{MAIN}_chars"),
        f"{name}_in_a_prompt": r.sweep("The answer is in a prompt of the same length", BY_SIZE, SHARE, [
            r.line(f"Prompt of {budget:,}", [
                (size, h.share(cut.values["merged"][f"in_{budget}_chars"])) for size, cut in own.items()
            ]) for budget in BUDGETS
        ], SIZE),
    }


def tables_by_size(name: str, own: Dict[int, Cut]) -> Dict[str, Any]:
    columns = [
        ("size", "Passage size", "chars"), *r.RECALLS,
        ("mrr", "Mean reciprocal rank", "plain"),
        *((f"in_{budget}_chars", f"In {budget:,} characters", "share") for budget in BUDGETS),
    ]
    return {
        f"{name}_{search}": r.table(f"{label['name']}, by passage size", columns, [
            {"size": size, **{measure: h.share(cut.values[search][measure]) for measure in MEASURES}}
            for size, cut in own.items()
        ]) for search, label in h.SEARCHES.items()
    }


def by_overlap(name: str, cuts: Cuts, groups: Sequence[int]) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    """The facts about the overlap, and the table."""
    facts: Dict[str, Any] = {}
    rows = []
    for size, overlap in OVERLAPS:
        cut, usual = cuts[size, overlap], cuts[size, OVERLAP]
        key = f"{name}_size_{size}_overlap_{overlap}"
        facts |= {f"{key}_passages": cut.passages, f"{key}_answer_whole": cut.held}
        for measure in ("recall_at_5", f"in_{MAIN}_chars"):
            own, other = (one.values["merged"][measure] for one in (cut, usual))
            facts[f"{key}_{measure}"] = h.share(own)
            if overlap != OVERLAP:
                facts |= h.gap(f"{key}_{measure}_vs_default_overlap", own, other, groups)
        rows.append({
            "size": size, "overlap": overlap, "passages": cut.passages, "whole": cut.held,
            "at_5": facts[f"{key}_recall_at_5"], "in_prompt": facts[f"{key}_in_{MAIN}_chars"],
        })
    return facts, r.table(f"Overlap for passages of {SIZE:,} characters, with the merged search", [  # short, for a phone
        ("overlap", "Overlap", "chars"), ("passages", "Passages", "count"), ("whole", "Whole answers", "share"),
        ("at_5", "First 5", "share"), ("in_prompt", f"{MAIN:,} characters", "share"),
    ], rows)


def main() -> None:
    sets = [wikipedia(), papers()]
    facts: Dict[str, Any] = {
        "default_size": SIZE, "default_overlap": OVERLAP, "passages_sent_by_default": h.SENT,
        "smallest_size": min(min(SIZES.values())), "largest_size": max(max(SIZES.values())),
        "candidates": h.SEARCH.candidates_per_modality, "merge_constant": h.SEARCH.rrf_k, "tokens_read_by_the_model": 256,
        **{f"{name}_sizes_tried": len(sizes) for name, sizes in SIZES.items()},
        **{f"prompt_of_{budget}": budget for budget in BUDGETS},
    }
    sweeps: Dict[str, Any] = {}
    tables: Dict[str, Any] = {}
    for data in sets:
        name, groups = data.name, [question.group for question in data.questions]
        wanted = sorted({*((size, OVERLAP) for size in SIZES[name]), *(OVERLAPS if name == "wikipedia" else ())})
        cuts = dict(zip(wanted, h.side_by_side(measured, [(data, *cut) for cut in wanted])))
        own = {size: cuts[size, OVERLAP] for size in SIZES[name]}
        if name == "wikipedia":
            overlap_facts, tables[f"{name}_overlap"] = by_overlap(name, cuts, groups)
            facts |= overlap_facts
        facts |= {**h.counted(data), **facts_by_size(name, own, groups)}
        sweeps |= charts_by_size(name, own)
        tables |= tables_by_size(name, own)
        if name == "wikipedia":  # the papers' line would lie on this one
            read = r.line(h.SETS[name], [(size, cut.read) for size, cut in own.items()])
    sweeps["read_by_the_model"] = r.sweep(
        "How much of the text the embedding model reads", BY_SIZE, r.axis("Of all characters", "share"), [read], SIZE,
    )

    seconds = seconds_to_embed(sets[0])
    costs = []
    for size in SIZES["wikipedia"]:
        passages = round(facts[f"wikipedia_passages_size_{size}"] / facts["wikipedia_characters"] * 1e6)
        costs.append({
            "size": size, "passages": passages, "vectors": passages * VECTOR_BYTES,
            "seconds": seconds.get(size, "not measured"),
            "read": facts[f"wikipedia_read_by_model_size_{size}"],
        })
        facts |= {
            f"passages_per_million_chars_size_{size}": passages,
            f"vector_bytes_per_million_chars_size_{size}": passages * VECTOR_BYTES,
        }
    tables["costs"] = r.table("What a passage size costs, for a million characters of text", [
        ("size", "Passage size", "chars"), ("passages", "Passages", "count"), ("vectors", "Their vectors", "bytes"),
        ("seconds", "Time to make them", "s"), ("read", "Of the text, read by the model", "share"),
    ], costs)
    if seconds:
        facts |= {f"embed_million_chars_size_{size}_seconds": taken for size, taken in seconds.items()}
        sweeps["embedding_time"] = r.sweep(
            "Time to turn a million characters into vectors", BY_SIZE, r.axis("Time", "s"),
            [r.line("Time", seconds.items())], SIZE,
        )
    r.write("chunk-size", {
        "made": r.made("chunk_size", sets, **{
            "overlap": OVERLAP, "candidates from each search": h.SEARCH.candidates_per_modality,
            "merge constant": h.SEARCH.rrf_k, "second reading": "off",
            **(r.timed({"characters timed at least": TIMED_CHARACTERS, "rounds timed": ROUNDS}) if seconds else {}),
        }),
        "facts": facts, "sweeps": sweeps, "bars": {}, "tables": tables,
    })


if __name__ == "__main__":
    main()
