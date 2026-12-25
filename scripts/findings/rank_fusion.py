"""Does merging two searches help? Writes ``frontend/src/content/findings/rank-fusion.json``.

    python scripts/fetch_models.py
    python scripts/findings/rank_fusion.py

Compared: word search alone, meaning search alone, and the two merged as the product does it, with reciprocal rank
fusion. Changed: the merge's constant, and how many passages each search hands it. Held fixed: everything else, at the
product's defaults. "In turns" is no part of the product. It takes one passage from each search in turn, and shows what
two searches give without the formula.
"""

from __future__ import annotations

import random
import sys
from collections import Counter
from itertools import count, zip_longest
from pathlib import Path
from typing import Any, Dict, FrozenSet, List, Optional, Sequence

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # a script finds only the modules beside it

from scripts.findings import harness as h
from scripts.findings import results as r
from scripts.findings.data import Question, claims, papers, wikipedia
from src.rrf import rrf_with_ranks

np = h.np  # not imported above: the harness has to say first with how many threads numpy works

CONSTANTS = (1, 2, 5, 10, 20, 60, 100, 200, 1000)
CANDIDATES = (10, 20, 50, 100)
DRAWN = (min(CANDIDATES), max(CANDIDATES))  # in the charts: four lines would lie on each other
RAREST = 3  # words of each question
EXAMPLES = 4  # of each kind, from each data set
MOST = max(h.AT)
MEASURES = (*(f"recall_at_{k}" for k in h.AT), "mrr")
ALONE = ("words", "meaning")
FOUND_BY = {
    "both": "Both searches", "only_words": "Word search only", "only_meaning": "Meaning search only", "neither": "Neither",
}


def in_turns(found: h.Found, k: int) -> List[int]:
    """One passage from each search in turn, the meaning search first, and none twice."""
    pairs = zip_longest(found.first(k, "meaning"), found.first(k, "words"))
    return list(dict.fromkeys(row for pair in pairs for row in pair if row is not None))[:k]


def constant_where_both_wins(candidates: int) -> int:
    """The smallest constant with which a passage that is last on both lists comes before one that is first on one."""
    first, last = ["first", *range(candidates - 2), "last"], [*range(candidates, 2 * candidates - 1), "last"]
    return next(c for c in count(1) if rrf_with_ranks({"vector": first, "bm25": last}, k=c)[0]["item"] == "last")


class RareWords:
    """The words of a library as word search takes them: endings cut off, very common ones left out."""

    def __init__(self, library: h.Library):
        self.library, self.words = library, library.retriever.bm25
        self.of: List[FrozenSet[str]] = [frozenset(self.words._words[i] for i in ids) for ids in self.words._token_ids]
        self.everywhere = Counter(word for own in self.of for word in own)

    def shared(self, question: Question, right: FrozenSet[int]) -> Optional[int]:
        """Of the rarest words of a question, how many a right passage has; ``None`` if the question has too few.
        A word is rare that few of the passages have which are searched. Where several passages are right, the one
        that has the most counts."""
        asked = [word for word in self.words._tokenize(question.text).vocab if word]
        if len(asked) < RAREST or not right:
            return None
        common = self.everywhere
        if self.library.data.one_file:
            common = Counter(word for row in self.library.rows_of[question.group] for word in self.of[row])
        rarest = sorted(asked, key=lambda word: (common[word], word))[:RAREST]
        return max(sum(word in self.of[row] for word in rarest) for row in right)


def examples(
    library: h.Library, found: Sequence[h.Found], rights: Sequence[FrozenSet[int]],
) -> Dict[str, List[Dict[str, Any]]]:
    """Questions that only one of the searches answered in its first five, and questions that one of them answered
    there and the merge did not: drawn at random, not chosen."""
    kinds: Dict[str, List[int]] = {"only_words": [], "only_meaning": [], "lost": []}
    for number, (lists, right) in enumerate(zip(found, rights)):
        words, meaning, merged = (not right.isdisjoint(lists.first(5, search)) for search in (*ALONE, "merged"))
        if words != meaning:
            kinds["only_words" if words else "only_meaning"].append(number)
            if not merged:
                kinds["lost"].append(number)
    drawn = random.Random(h.SEED)
    rows: Dict[str, List[Dict[str, Any]]] = {}
    for kind, numbers in kinds.items():
        rows[kind] = []
        for number in sorted(drawn.sample(numbers, min(EXAMPLES, len(numbers)))):
            lists, right, question = found[number], rights[number], library.data.questions[number]
            seen = {search: lists.first(MOST, search) for search in h.SEARCHES}
            shown = next(row for ranking in (seen["words"], seen["meaning"]) for row in ranking if row in right)
            rows[kind].append({
                "from": h.SETS[library.data.name], "question": question.text, "passage": library.quote(shown, question),
                **{search: h.place_in_words(h.place(ranking, right), MOST) for search, ranking in seen.items()},
            })
    return rows


def main() -> None:
    usual = h.SEARCH.candidates_per_modality, h.SEARCH.rrf_k
    facts: Dict[str, Any] = {
        "default_size": h.CUT.chunk_size, "default_overlap": h.CUT.overlap, "passages_sent_by_default": h.SENT,
        "candidates": usual[0], "merge_constant": usual[1], "rarest_words": RAREST,
        "smallest_constant": min(CONSTANTS), "largest_constant": max(CONSTANTS), "most_candidates": max(CANDIDATES),
        **{f"both_beats_first_from_constant_{n}_candidates": constant_where_both_wins(n) for n in CANDIDATES},
    }
    sweeps: Dict[str, Any] = {}
    bars: Dict[str, Any] = {}
    tables: Dict[str, Any] = {}
    shown: Dict[str, List[Dict[str, Any]]] = {"only_words": [], "only_meaning": [], "lost": []}
    rows: List[Dict[str, Any]] = []
    share_axis = r.axis("Questions", "share")
    sets = [wikipedia(), papers(), claims()]
    for data in sets:
        name, groups = data.name, np.array([question.group for question in data.questions])
        library = h.Library(data)
        found, rights = library.find(), [library.right(question) for question in data.questions]
        print(f"{name}: {len(library.passages)} passages, {h.clock()}", flush=True)
        on_both = [len({*lists.first(MOST, "meaning")} & {*lists.first(MOST, "words")}) for lists in found]
        facts |= {
            **h.counted(data), f"{name}_passages": len(library.passages),
            f"{name}_answer_whole": h.share([*map(bool, rights)]), f"{name}_on_both_lists": round(float(np.mean(on_both)), 1),
        }

        # The searches one by one, and together.
        by = {search: h.judged([lists.first(MOST, search) for lists in found], rights) for search in h.SEARCHES}
        by["turns"] = h.judged([in_turns(lists, MOST) for lists in found], rights)
        for measure in MEASURES:
            better = max(ALONE, key=lambda search: by[search][measure].mean())
            facts |= {f"{name}_{measure}_{search}": h.share(values[measure]) for search, values in by.items()}
            facts[f"{name}_{measure}_better_alone"] = h.SEARCHES[better]["name"]
            for one, other, label in (
                ("merged", "words", "words"), ("merged", "meaning", "meaning"), ("merged", better, "better_alone"),
                ("merged", "turns", "turns"), ("meaning", "words", "words"),
            ):
                facts |= h.gap(f"{name}_{measure}_{one}_vs_{label}", by[one][measure], by[other][measure], groups)
        for search, label in {**h.SEARCHES, "turns": {"name": "In turns"}}.items():
            rows.append({"data": h.SETS[name], "search": label["name"], **{m: h.share(by[search][m]) for m in MEASURES}})
        for k in (h.SENT, 5):
            bars[f"{name}_at_{k}"] = {
                "title": f"The answer is in one of the first {k} passages", "y": share_axis,
                "bars": [{**h.SEARCHES[one], "value": h.share(by[one][f"recall_at_{k}"])} for one in (*ALONE, "merged")],
            }

        # The merge's constant, and how many passages it is given.
        merges = {
            (candidates, constant): h.judged([lists.first(MOST, "merged", candidates, constant) for lists in found], rights)
            for candidates in CANDIDATES for constant in CONSTANTS
        }
        for (candidates, constant), values in merges.items():
            for measure in MEASURES:
                key = f"{name}_{measure}_constant_{constant}_candidates_{candidates}"
                facts[key] = h.share(values[measure])
                if (candidates, constant) != usual and (candidates == usual[0] or constant == usual[1]):
                    facts |= h.gap(f"{key}_vs_default", values[measure], merges[usual][measure], groups)
        for k in (h.SENT, 5):
            sweeps[f"{name}_constant_at_{k}"] = r.sweep(
                f"The answer is in one of the first {k} passages, by the merge's constant",
                r.axis("The merge's constant", "plain", log=True), share_axis,
                [r.line(f"{n} from each search", [
                    (constant, h.share(merges[n, constant][f"recall_at_{k}"])) for constant in CONSTANTS
                ]) for n in DRAWN],
                usual[1],
            )

        # What each search finds that the other misses, and what the merge makes of it.
        for k in h.AT:
            words, meaning, merged = (by[search][f"recall_at_{k}"].astype(bool) for search in (*ALONE, "merged"))
            facts[f"{name}_either_at_{k}"] = h.share(words | meaning)
            for who, group in zip(FOUND_BY, (words & meaning, words & ~meaning, meaning & ~words, ~words & ~meaning)):
                facts[f"{name}_{who}_at_{k}"] = h.share(group)
                facts[f"{name}_{who}_at_{k}_questions"] = int(group.sum())
                facts[f"{name}_{who}_at_{k}_in_the_merge"] = h.share(merged[group]) if group.any() else "no such question"
        tables[f"{name}_who_found"] = r.table("Which search had the answer, and whether the merge kept it", [
            ("k", "Among the first", "count"), ("who", "Found by", "text"), ("questions", "Questions", "share"),
            ("kept", "Of these, in the merge", "share"),
        ], [{
            "k": k, "who": label, "questions": facts[f"{name}_{who}_at_{k}"],
            "kept": facts[f"{name}_{who}_at_{k}_in_the_merge"],
        } for k in (h.SENT, 5) for who, label in FOUND_BY.items()])

        # By how many of the question's rare words the right passage has.
        rare = RareWords(library)
        shared = [rare.shared(question, right) for question, right in zip(data.questions, rights)]
        counted = sum(n is not None for n in shared)
        facts[f"{name}_questions_with_rare_words"] = counted
        kinds = {n: np.array([one == n for one in shared]) for n in range(RAREST + 1)}
        kinds = {n: of_kind for n, of_kind in kinds.items() if of_kind.any()}
        for n, of_kind in kinds.items():
            facts[f"{name}_sharing_{n}_questions"] = int(of_kind.sum())
            facts[f"{name}_sharing_{n}_of_all"] = round(float(of_kind.sum()) / counted, 4)
            for k in (h.SENT, 5):
                measure = f"recall_at_{k}"
                for search in h.SEARCHES:
                    facts[f"{name}_sharing_{n}_{measure}_{search}"] = h.share(by[search][measure][of_kind])
                for other in ALONE:
                    facts |= h.gap(
                        f"{name}_sharing_{n}_{measure}_merged_vs_{other}", by["merged"][measure][of_kind],
                        by[other][measure][of_kind], groups[of_kind],
                    )
        for k in (h.SENT, 5):
            sweeps[f"{name}_rare_words_at_{k}"] = r.sweep(
                f"The answer is in one of the first {k} passages, by the words it shares with the question",
                r.axis("Rare words in the right passage", "count"), share_axis,
                [r.line(**label, points=[
                    (n, facts[f"{name}_sharing_{n}_recall_at_{k}_{search}"]) for n in kinds
                ]) for search, label in h.SEARCHES.items()],
            )
        for kind, some in examples(library, found, rights).items():
            shown[kind] += some

    tables["all"] = r.table("Each search alone, and both together", [
        ("data", "Files", "text"), ("search", "Search", "text"),
        *r.RECALLS, ("mrr", "Mean reciprocal rank", "plain"),
    ], rows)
    for kind, title in {
        "only_words": "Drawn at random: in the first 5 of word search, and not in those of meaning search",
        "only_meaning": "Drawn at random: in the first 5 of meaning search, and not in those of word search",
        "lost": "Drawn at random: in the first 5 of one search, and not in those of the merge",
    }.items():
        tables[f"examples_{kind}"] = r.table(title, [
            ("from", "Files", "text"), ("question", "Question", "text"), ("passage", "The passage with the answer", "text"),
            ("words", "Place in word search", "text"), ("meaning", "Place in meaning search", "text"),
            ("merged", "Place in the merge", "text"),
        ], shown[kind])
    r.write("rank-fusion", {
        "made": r.made("rank_fusion", sets, **{
            "passage size": h.CUT.chunk_size, "overlap": h.CUT.overlap, "candidates from each search": usual[0],
            "merge constant": usual[1], "second reading": "off",
        }),
        "facts": facts, "sweeps": sweeps, "bars": bars, "tables": tables,
    })


if __name__ == "__main__":
    main()
