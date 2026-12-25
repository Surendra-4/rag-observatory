"""Is a second reading worth its time? Writes ``frontend/src/content/findings/second-reading.json``.

    python scripts/fetch_models.py
    python scripts/findings/second_reading.py

Compared: the passages in the order in which the merged search returns them, and in the order in which the reranker
puts them once it has read them together with the question. Changed: how many it reads. In the product that is the
same setting as how many each search hands the merge, so the merged search alone is shown for each of these numbers
too. Held fixed: everything else, at the product's defaults.

The times are those of one question at a time, the fastest of a few rounds, taken only while the machine was quiet.
"""

from __future__ import annotations

import random
import sys
import time
from functools import partial
from pathlib import Path
from typing import Any, Dict, FrozenSet, List

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # a script finds only the modules beside it

from scripts.findings import harness as h
from scripts.findings import results as r
from scripts.findings.data import DataSet, claims, papers, wikipedia

np = h.np  # not imported above: the harness has to say first with how many threads numpy works

READ = (10, 20)
ASKED = 400  # questions of a data set at most, drawn at random
TIMED, ROUNDS = 20, 3  # questions of each data set
EXAMPLES, SHOWN = 2, 20  # of each kind from each data set, and by how many passages read
MEASURES = (*(f"recall_at_{k}" for k in h.AT), "mrr")
TIMES = {"search": "The search itself", **{f"reading_{n}": f"Reading {n} again" for n in READ}}


def some_of(data: DataSet) -> DataSet:
    """The data set with no more than ``ASKED`` of its questions."""
    if len(data.questions) <= ASKED:
        return data
    drawn = sorted(random.Random(h.SEED).sample(range(len(data.questions)), ASKED))
    about = {**data.about, "what": f"{data.about['what']} Only {ASKED} of the questions were used here, drawn at random."}
    return data._replace(about=about, questions=[data.questions[number] for number in drawn])


def milliseconds(library: h.Library, found: List[h.Found]) -> Dict[str, List[float]]:
    """For some questions, how long the search takes, and how long the second reading of so many passages adds.
    Nothing if the machine was too busy to tell."""
    def once(number: int) -> List[float]:
        question = library.data.questions[number]
        pools = [[{"text": library.texts[row]} for row in found[number].first(n, "merged", n)] for n in READ]
        clock = [time.perf_counter()]
        h.embedder().encode(question.text, show_progress=False, input_type="query")
        library.retriever.search_in_full(question.text, h.SENT, library.searched(question))
        clock.append(time.perf_counter())
        for pool in pools:
            h.reranker().rerank(question.text, pool, top_n=h.SENT)
            clock.append(time.perf_counter())
        return [after - before for before, after in zip(clock, clock[1:])]

    made_by = "src/hybrid_retriever.py", "src/reranker.py", "src/onnx_models.py", "models/reranker/model.onnx"
    seconds = []
    for number, question in enumerate(library.data.questions[:TIMED]):
        asked = ["read again", r.machine(), str((READ, len(library.texts))), question.text]
        try:
            seconds.append(h.fastest(partial(once, number), ROUNDS, asked, made_by))
        except h.NotQuiet:
            return {}
    return {what: [1000 * float(one) for one in taken] for what, taken in zip(TIMES, zip(*seconds))}


def main() -> None:
    sets = [some_of(data) for data in (wikipedia(), papers(), claims())]
    facts: Dict[str, Any] = {
        "default_size": h.CUT.chunk_size, "default_overlap": h.CUT.overlap, "passages_sent_by_default": h.SENT,
        "candidates": h.SEARCH.candidates_per_modality, "merge_constant": h.SEARCH.rrf_k, "most_read": max(READ),
        "tokens_read_by_the_reranker": 512,
    }
    sweeps: Dict[str, Any] = {}
    bars: Dict[str, Any] = {}
    tables: Dict[str, Any] = {}
    rows: List[Dict[str, Any]] = []
    moved: List[Dict[str, Any]] = []
    shown: Dict[str, List[Dict[str, Any]]] = {"brought_up": [], "pushed_down": []}
    timed: List[Dict[str, List[float]]] = []  # for each data set, until one finds no quiet moment
    for data in sets:
        name, groups = data.name, [question.group for question in data.questions]
        library = h.Library(data)
        found, rights = library.find(), [library.right(question) for question in data.questions]
        timed.append(milliseconds(library, found) if all(timed) else {})
        facts |= h.counted(data)

        off = h.judged([lists.first(max(h.AT)) for lists in found], rights)
        facts |= {f"{name}_{measure}_off": h.share(values) for measure, values in off.items()}
        merged, again = {}, {}
        for n in READ:
            pools = [lists.first(n, "merged", n) for lists in found]
            orders = h.read_again(library, pools)
            merged[n], again[n] = h.judged(pools, rights), h.judged(orders, rights)
            facts[f"{name}_chars_read_{n}"] = round(float(np.mean([library.lengths[pool].sum() for pool in pools])))
            facts[f"{name}_among_{n}_read"] = h.share([not right.isdisjoint(pool) for pool, right in zip(pools, rights)])
            for measure in MEASURES:
                facts[f"{name}_{measure}_reading_{n}"] = h.share(again[n][measure])
                facts[f"{name}_{measure}_merged_{n}"] = h.share(merged[n][measure])
                facts |= h.gap(f"{name}_{measure}_reading_{n}_vs_off", again[n][measure], off[measure], groups)
                facts |= h.gap(f"{name}_{measure}_reading_{n}_vs_merged_{n}", again[n][measure], merged[n][measure], groups)
                for fewer in READ[:READ.index(n)]:
                    facts |= h.gap(
                        f"{name}_{measure}_reading_{n}_vs_reading_{fewer}", again[n][measure], again[fewer][measure], groups,
                    )
            for k in (h.SENT, 5):
                before, after = (values[f"recall_at_{k}"] for values in (off, again[n]))
                facts[f"{name}_brought_up_at_{k}_reading_{n}"] = int((after > before).sum())
                facts[f"{name}_pushed_down_at_{k}_reading_{n}"] = int((after < before).sum())
            moved.append({
                "data": h.SETS[name], "read": n, "up": facts[f"{name}_brought_up_at_{h.SENT}_reading_{n}"],
                "down": facts[f"{name}_pushed_down_at_{h.SENT}_reading_{n}"], "questions": len(data.questions),
            })
            if n == SHOWN:
                for kind, some in examples(library, found, orders, rights).items():
                    shown[kind] += some
            print(f"{name}, {n} read: {h.clock()}", flush=True)

        rows.append({"data": h.SETS[name], "read": "none", **{measure: h.share(off[measure]) for measure in MEASURES}})
        rows += [{"data": h.SETS[name], "read": str(n), **{m: h.share(again[n][m]) for m in MEASURES}} for n in READ]
        for k in (1, h.SENT, 5):
            measure = f"recall_at_{k}"
            sweeps[f"{name}_at_{k}"] = r.sweep(
                f"The answer is in {f'one of the first {k} passages' if k > 1 else 'the first passage'}",
                r.axis("Passages read again", "count"), r.axis("Questions", "share"),
                [
                    r.line("Second reading", [
                        (0, h.share(off[measure])), *((n, h.share(again[n][measure])) for n in READ),
                    ], "reranker"),
                    r.line(**h.SEARCHES["merged"], points=[(n, h.share(merged[n][measure])) for n in READ]),
                ],
            )
            bars[f"{name}_at_{k}"] = {
                "title": sweeps[f"{name}_at_{k}"]["title"], "y": r.axis("Questions", "share"),
                "bars": [
                    {"name": "No second reading", "value": h.share(off[measure])},
                    *({"name": f"{n} read again", "value": h.share(again[n][measure])} for n in READ),
                ],
            }

    if all(timed):
        facts |= {"questions_timed": TIMED * len(sets), "rounds_timed": ROUNDS}
        for what in TIMES:
            taken = [one for of_one_set in timed for one in of_one_set[what]]
            facts[f"{what}_ms"] = round(float(np.median(taken)), 1)
            facts[f"{what}_slow_ms"] = round(float(np.percentile(taken, 90)), 1)
        for n in READ:
            with_it = facts["search_ms"] + facts[f"reading_{n}_ms"]
            facts[f"search_reading_{n}_ms"] = round(with_it, 1)
            facts[f"search_reading_{n}_times_as_long"] = round(with_it / facts["search_ms"], 1)
    for k in (1, h.SENT) if all(timed) else ():
        sweeps[f"gain_for_time_at_{k}"] = r.sweep(
            f"What the added time buys, among the first {k}" if k > 1 else "What the added time buys, in first place",
            r.axis("Time added to a question", "ms"), r.axis("Percentage points gained", "plain"),
            [r.line(label, [(0, 0), *(
                (facts[f"reading_{n}_ms"], facts[f"{name}_recall_at_{k}_reading_{n}_vs_off_points"]) for n in READ
            )]) for name, label in h.SETS.items()],
        )
    tables["all"] = r.table("With and without a second reading", [
        ("data", "Files", "text"), ("read", "Passages read again", "text"),
        *r.RECALLS, ("mrr", "Mean reciprocal rank", "plain"),
    ], rows)
    tables["moved"] = r.table(f"Right passages that came into the first {h.SENT}, and that fell out", [
        ("data", "Files", "text"), ("read", "Passages read again", "count"), ("up", "Came in", "count"),
        ("down", "Fell out", "count"), ("questions", "Questions", "count"),
    ], moved)
    tables["time"] = r.table("The time a question takes", [
        ("what", "Step", "text"), ("median", "Half take less than", "ms"), ("slow", "Nine in ten take less than", "ms"),
    ], [
        {
            "what": label, "median": facts.get(f"{what}_ms", "not measured"),
            "slow": facts.get(f"{what}_slow_ms", "not measured"),
        } for what, label in TIMES.items()
    ])
    for kind, title in {
        "brought_up": f"Drawn at random: brought into the first {h.SENT} by reading {SHOWN} again",
        "pushed_down": f"Drawn at random: pushed out of the first {h.SENT} by reading {SHOWN} again",
    }.items():
        tables[f"examples_{kind}"] = r.table(title, [
            ("from", "Files", "text"), ("question", "Question", "text"), ("passage", "The passage with the answer", "text"),
            ("before", "Place before", "text"), ("after", "Place after", "text"),
        ], shown[kind])
    r.write("second-reading", {
        "made": r.made("second_reading", sets, second_reading=True, **{
            "passage size": h.CUT.chunk_size, "overlap": h.CUT.overlap, "merge constant": h.SEARCH.rrf_k,
            "candidates without a second reading": h.SEARCH.candidates_per_modality,
            "questions of a data set at most": ASKED,
            **(r.timed({"questions timed": TIMED * len(sets), "rounds timed": ROUNDS}) if all(timed) else {}),
        }),
        "facts": facts, "sweeps": sweeps, "bars": bars, "tables": tables,
    })


def examples(
    library: h.Library, found: List[h.Found], orders: List[List[int]], rights: List[FrozenSet[int]],
) -> Dict[str, List[Dict[str, Any]]]:
    """Questions whose answer the second reading brought into the passages that are sent, and those where it pushed
    it out: drawn at random, not chosen."""
    drawn, rows = random.Random(h.SEED), {}
    first = [lists.first(max(h.AT)) for lists in found]
    before = [h.place(ranking, right) for ranking, right in zip(first, rights)]
    after = [h.place(order, right) for order, right in zip(orders, rights)]

    def passage(n: int) -> str:
        # One that was found before need not be among those read: with more candidates the merge has another order.
        right = next(row for row in (*orders[n], *first[n]) if row in rights[n])
        return library.quote(right, library.data.questions[n])

    for kind, numbers in {
        "brought_up": [n for n in range(len(found)) if after[n] <= h.SENT < before[n]],
        "pushed_down": [n for n in range(len(found)) if before[n] <= h.SENT < after[n]],
    }.items():
        rows[kind] = [{
            "from": h.SETS[library.data.name], "question": library.data.questions[n].text, "passage": passage(n),
            "before": h.place_in_words(before[n], max(h.AT)), "after": h.place_in_words(after[n], SHOWN),
        } for n in sorted(drawn.sample(numbers, min(EXAMPLES, len(numbers))))]
    return rows


if __name__ == "__main__":
    main()
