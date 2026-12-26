"""Every metric that needs no judge, on cases worked out by hand; the matching of quotes to passages under any cut; and two
runs held against each other. No model, no database.

The worked example is that of the design (SCOPE.md, part 5). Three marks, A, C and F, and five passages found::

    place      1    2    3    4    5
    passage    x    A    y    C    z        (F was not found)
"""

from __future__ import annotations

import inspect
import math
import random
from dataclasses import replace
from itertools import permutations
from typing import Any, Dict, List, Optional, Sequence

import numpy as np
import pytest

from scripts.findings import harness as h
from src.chunker import TextChunker
from src.config import PROJECT_ROOT
from src.evaluation import answers, measures
from src.evaluation.compare import FEW_QUESTIONS, OTHER_JUDGE, average, averages, compare
from src.evaluation.contracts import METRICS, Case, Mark, MarkedQuestion, Result, Run, SetOfQuestions, Stretch, Verdict
from src.evaluation.marks import NOWHERE, FileText, case_of, cut_apart, places_of
from src.pipelines.contracts import Found, Hit, Outcome, Refused, Segment, Sending, ink
from src.pipelines.spec import Pipeline
from tests.pipelines.standins import LEASE, NOTES, SET, asked, sending, straight_over
from tests.test_findings_harness import lighthouses, no_models  # noqa: F401

DOC = "doc"


def passage(start: int, end: int, chars: Optional[int] = None, doc: str = DOC) -> Stretch:
    return Stretch(doc_id=doc, start=start, end=end, chars=end - start if chars is None else chars)


def marked(start: Optional[int], end: Optional[int] = None, degree: int = 3, doc: str = DOC) -> Mark:
    return Mark(doc_id=doc, quote="quoted words", start=start, end=start + 10 if start is not None and end is None else end, degree=degree)


def question(*marks: Mark, **more: Any) -> MarkedQuestion:
    return MarkedQuestion(id="q", question="Which?", marks=list(marks), **more)


def case(marks: Sequence[Mark], found: Sequence[Stretch] = (), **more: Any) -> Case:
    return Case(question(*marks), tuple(found), **more)


def values(one: Case, k: int, *names: str) -> List[Optional[float]]:
    return [round(score.value, 2) if (score := getattr(measures, name)(one, k)).value is not None else None for name in names]


# The example: passages of 500 characters, one after the other in a file; x, y and z hold nothing.
A, C, F = marked(1100, degree=3), marked(3100, degree=2), marked(9100, degree=1)
FIVE = [passage(0, 500), passage(1000, 1500), passage(2000, 2500), passage(3000, 3500), passage(4000, 4500)]
EXAMPLE = case([A, C, F], FIVE)


# --------------------------------------------------------------------------- #
# The worked example, to the digit
# --------------------------------------------------------------------------- #


def test_the_worked_example():
    names = ("hit", "recall", "precision", "f1", "mrr", "average_precision", "ndcg")
    assert values(EXAMPLE, 5, *names) == [1, 0.67, 0.40, 0.50, 0.50, 0.33, 0.58]
    assert values(EXAMPLE, 1, "hit") == [0] and values(EXAMPLE, 3, "recall") == [0.33]
    assert values(EXAMPLE, 5, "within_a_prompt") == [0.33]  # x, A and y fit into 1,500 characters


def test_the_example_with_marks_that_are_right_or_wrong_only():
    alike = [mark.model_copy(update={"degree": 1}) for mark in (A, C, F)]
    assert values(case(alike, FIVE), 5, "ndcg") == [0.50]
    assert values(case([mark.model_copy(update={"degree": 3}) for mark in alike], FIVE), 5, "ndcg") == [0.50]


def test_the_example_of_characters():
    """2,500 characters sent, 450 marked, 300 of them sent."""
    sent = [passage(500 * n, 500 * (n + 1)) for n in range(5)]
    one = case([marked(100, 400), marked(5000, 5150)], sent=tuple(sent))
    assert values(one, 5, "prompt_precision", "prompt_iou") == [0.12, 0.11]


def test_the_examples_of_the_answer():
    asks = question(answer="within 14 days")
    one = Case(asks, (), answer="14 days", alike=0.9, declined=False)
    assert answers.exact_match(one, 5).value == 0 and answers.word_f1(one, 5).value == pytest.approx(0.80)
    assert answers.similarity(one, 5).value == 0.9
    declined = [Case(question(not_in_files=True), (), answer="?", declined=n < 8) for n in range(10)]
    answered = [Case(question(), (), answer="?", declined=n < 4) for n in range(40)]
    both = declined + answered
    assert average(answers.declined_rightly(one, 5).value for one in both) == pytest.approx(0.80)
    assert average(answers.declined_wrongly(one, 5).value for one in both) == pytest.approx(0.10)


# --------------------------------------------------------------------------- #
# Cases worked out by hand
# --------------------------------------------------------------------------- #

SEARCH = ("hit", "recall", "precision", "f1", "within_a_prompt", "mrr", "average_precision", "ndcg")
ONE, TWO, THREE = marked(0), marked(100), marked(200)
P1, P2, P3, NONE = passage(0, 50), passage(100, 150), passage(200, 250), passage(900, 950)


@pytest.mark.parametrize("what, one, k, expected", [
    ("nothing found", case([ONE, TWO], [NONE, NONE]), 2, [0, 0, 0, 0, 0, 0, 0, 0]),
    ("nothing came back", case([ONE], []), 5, [0, 0, 0, 0, 0, 0, 0, 0]),
    ("everything found, in the best order", case([ONE, TWO], [P1, P2]), 2, [1, 1, 1, 1, 1, 1, 1, 1]),
    ("one mark of two, first", case([ONE, TWO], [P1, NONE]), 2, [1, 0.5, 0.5, 0.5, 0.5, 1, 0.5, 0.61]),  # 1 / (1 + 0.63)
    # The second passage holds the first mark again: right, but it brings nothing. (1 + 2/3) / 2; (1 + 0.5) / 1.63
    ("a mark that is found twice", case([ONE, TWO], [P1, passage(0, 60), P2]), 3, [1, 1, 1, 1, 1, 1, 0.83, 0.92]),
    ("fewer than K came back", case([ONE], [P1]), 5, [1, 1, 0.2, 0.33, 1, 1, 1, 1]),
    ("found, but after K", case([ONE], [NONE, P1]), 1, [0, 0, 0, 0, 1, 0, 0, 0]),
    ("two marks in one passage", case([ONE, TWO], [passage(0, 150)]), 1, [1, 1, 1, 1, 1, 1, 1, 1]),
    ("the same, in the second place", case([ONE, TWO], [NONE, passage(0, 150)]), 2, [1, 1, 0.5, 0.67, 1, 0.5, 0.5, 0.63]),
    ("a mark that is cut apart", case([ONE, marked(145, 155)], [P1, P2, passage(150, 200)], cut_apart=(1,)), 3,
     [1, 0.5, 0.33, 0.4, 0.5, 1, 0.5, 0.61]),
], ids=lambda value: value if isinstance(value, str) else "")
def test_by_hand(what, one, k, expected):
    assert values(one, k, *SEARCH) == expected


def test_order_by_degree():
    high, low = marked(0, degree=3), marked(100, degree=1)
    best, other = case([high, low], [P1, P2]), case([high, low], [P2, P1])
    assert values(best, 2, "ndcg") == [1.0]
    assert measures.ndcg(other, 2).value == pytest.approx((1 + 3 / math.log2(3)) / (3 + 1 / math.log2(3)))
    # A mark's degree is 3 unless it is said, so marks without one count alike.
    assert Mark(doc_id=DOC, quote="x").degree == 3


def test_the_best_order_is_one_of_the_passages_there_are():
    """A passage with two marks is worth both, so it belongs in front. Every order of three passages, and no value above 1."""
    both, first, second = passage(0, 150), P1, P2
    found = {order: measures.ndcg(case([ONE, TWO], order), 3).value for order in permutations((both, first, second))}
    assert max(found.values()) == 1.0
    assert all((value == 1.0) is (order[0] == both) for order, value in found.items())
    assert found[first, second, both] == pytest.approx((3 + 3 / math.log2(3)) / 6)


def test_no_order_is_better_than_the_best_and_no_share_leaves_its_bounds():
    drawn = random.Random(5)
    for _ in range(300):
        marks = [marked(at := drawn.randrange(300), at + drawn.randrange(1, 40), drawn.choice((1, 2, 3))) for _ in range(drawn.randrange(1, 5))]
        found = [passage(at := drawn.randrange(280), at + drawn.randrange(20, 120)) for _ in range(drawn.randrange(0, 5))]
        k = drawn.randrange(1, 7)
        one = case(marks, found, sent=tuple(found[:3]))
        for metric in METRICS:
            if metric.kind == "search":
                score = metric.load()(one, k).value
                assert score is None or 0 <= score <= 1, metric.id
        held = [{n for n, mark in enumerate(marks) if p.holds(mark)} for p in found]
        alone = [{n} for n in range(len(marks)) if not any(n in one for one in held)]
        if len(held) + len(alone) <= 6:  # every order there is, tried one by one
            best = max(_gained(marks, order, k) for order in permutations([*held, *alone]))
            assert measures.ndcg(one, k).value == pytest.approx(_gained(marks, held, k) / best)


def _gained(marks: Sequence[Mark], order: Sequence[Any], k: int) -> float:
    seen: set = set()
    gained = 0.0
    for place, held in enumerate(order[:k], 1):
        gained += sum(marks[n].degree for n in held - seen) / math.log2(place + 1)
        seen |= held
    return gained


def test_characters_that_are_sent_twice_or_marked_twice():
    twice = case([marked(0, 100), marked(50, 150)], sent=(passage(0, 200), passage(100, 300)))
    assert measures.prompt_precision(twice, 5).value == 150 / 400  # 400 sent, 100 of them twice; 150 marked
    assert measures.prompt_iou(twice, 5).value == 150 / 400
    part = case([marked(0, 100)], sent=(passage(50, 150),))  # half of the mark
    assert (measures.prompt_precision(part, 5).value, measures.prompt_iou(part, 5).value) == (0.5, 50 / 150)
    other_file = case([marked(0, 100)], sent=(passage(0, 100, doc="other"),))
    assert (measures.prompt_precision(other_file, 5).value, measures.prompt_iou(other_file, 5).value) == (0, 0)
    unknown = case([marked(0, 100)], sent=(Stretch(doc_id=DOC, start=-1, end=-1, chars=300), passage(0, 100)))
    assert measures.prompt_precision(unknown, 5).value == 100 / 400


# --------------------------------------------------------------------------- #
# Nothing to say
# --------------------------------------------------------------------------- #


def test_a_question_without_marks_has_no_value():
    for metric in METRICS:
        if metric.kind == "search":
            assert metric.load()(case([], FIVE, sent=tuple(FIVE)), 5) == (None, "no marks"), metric.id


def test_a_mark_whose_words_are_gone_is_left_out():
    gone = marked(None)
    names = (*SEARCH, "prompt_precision", "prompt_iou")
    with_it, without = case([A, gone, C, F], FIVE, sent=tuple(FIVE)), replace(EXAMPLE, sent=tuple(FIVE))
    assert values(with_it, 5, *names) == values(without, 5, *names)
    for name in names:
        assert getattr(measures, name)(case([gone], FIVE, sent=tuple(FIVE)), 5) == measures.MARKS_GONE, name


def test_a_prompt_of_nothing():
    one = case([ONE])
    assert (measures.prompt_precision(one, 5), measures.prompt_iou(one, 5)) == (measures.NOTHING_SENT, (0, None))


@pytest.mark.parametrize("one, silent", [
    (Case(question(answer="Yes"), ()), "similarity exact_match word_f1 citations_present declined_wrongly time_to_answer tokens cost"),
    (Case(question(), (), answer="Yes", declined=False, alike=0.5), "similarity exact_match word_f1"),
    (Case(question(answer=" ?! "), (), answer="Yes", declined=False, alike=0.5), "similarity exact_match word_f1"),
    (Case(question(answer="Yes"), (), answer="Yes"), "similarity declined_wrongly time_to_find time_to_answer tokens cost"),
    (Case(question(answer="Yes"), (), answer="Not in the files.", declined=True, ms={"searching": 5.0}), "citations_present time_to_answer"),
])
def test_an_answer_that_a_metric_has_nothing_to_say_about(one, silent):
    for name in silent.split():
        score = getattr(answers, name)(one, 5)
        assert score.value is None and score.why_none, name


def test_a_question_counts_for_one_of_the_two_shares_of_declined_answers():
    there, absent = (Case(question(not_in_files=absent), (), answer="?", declined=True) for absent in (False, True))
    assert (answers.declined_rightly(there, 5).value, answers.declined_wrongly(there, 5).value) == (None, 1)
    assert (answers.declined_rightly(absent, 5).value, answers.declined_wrongly(absent, 5).value) == (1, None)


# --------------------------------------------------------------------------- #
# The answer
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("said, right, exact, shared", [
    ("The rent is 900 euros.", "rent is 900 euros", 1, 1),
    ("14 days [1].", "14 days", 1, 1),
    ("14 days【2†L3-L5】", "14 Days!", 1, 1),
    ("900 euros [1][2, 3]", "900", 0, 2 / 3),
    ("", "900", 0, 0),
    ("No cats", "Dogs", 0, 0),
    ("yes yes yes", "yes", 0, 0.5),  # a word is shared as often as both have it
    ("is not allowed", "is allowed", 0, 0.8),  # what the card warns of
], ids=str)
def test_words_of_the_answer(said, right, exact, shared):
    one = Case(question(answer=right), (), answer=said)
    assert (answers.exact_match(one, 5).value, answers.word_f1(one, 5).value) == (exact, pytest.approx(shared))


def test_a_citation_counts_if_there_is_such_a_passage():
    def present(*cited: int) -> Optional[float]:
        return answers.citations_present(Case(question(), (), sent=(P1, P2), answer="Yes [1].", declined=False, cited=cited), 5).value
    assert [present(), present(1), present(3), present(3, 2, 2)] == [0, 1, 0, 1]


def test_what_an_answer_takes():
    one = Case(question(), (), answer="Yes", ms={"searching": 40.0, "second_reading": 10.0, "writing": 950.0}, read=1200, wrote=300, usd=0.0006)
    assert [getattr(answers, name)(one, 5).value for name in ("time_to_find", "time_to_answer", "tokens", "cost")] == [50, 1000, 1500, 0.0006]


# --------------------------------------------------------------------------- #
# Within a prompt of the same length
# --------------------------------------------------------------------------- #


def test_large_passages_do_not_win_by_their_size():
    """Five facts, one every 400 characters, and a search that gives the passages in the order of the file. Three passages
    of 2,000 characters hold all of them, three of 500 only some; in a prompt of the same length they are equal."""
    marks = [marked(400 * n + 20) for n in range(5)]
    large, small = ([passage(at, at + size) for at in range(0, 6000, size)] for size in (2000, 500))
    assert values(case(marks, large), 3, "recall", "within_a_prompt") == [1.0, 0.8]
    assert values(case(marks, small), 3, "recall", "within_a_prompt") == [0.8, 0.8]


def test_the_last_passage_is_cut_off_where_the_prompt_is_full():
    """1,000 characters first; of the next passage, 1,000 long with 800 of them ink, half fits: up to 400 of its ink."""
    first, second = passage(5000, 5800, 1000), passage(0, 800, 1000)
    fits, half, out = (case([marked(start)], [first, second]) for start in (390, 395, 405))
    assert [measures.within_a_prompt(one, 5).value for one in (fits, half, out)] == [1, 0, 0]
    assert values(case([marked(700)], [first, second]), 2, "recall") == [1]
    assert measures.within_a_prompt(fits, 1).value == 1  # K is not looked at
    assert f"{measures.PROMPT_CHARS:,} characters" in inspect.getdoc(measures.within_a_prompt)


# --------------------------------------------------------------------------- #
# Quotes, places and passages
# --------------------------------------------------------------------------- #


def _pages(*texts: str) -> FileText:
    start, segments = 0, []
    for page, text in enumerate(texts, 1):
        segments.append(Segment(DOC, page, text, start, (), "pdf"))
        start += len(ink(text))
    return FileText(segments)


def test_a_quote_is_found_whatever_its_spaces_are_and_across_pages():
    text = _pages("The rent is\n900 euros. It is", "due on the first day. The rent is 900 euros.")
    rent = len(ink("The rent is 900 euros."))
    again = len(ink("The rent is 900 euros. It is due on the first day."))
    assert text.places("rent is 900", 9) == [(3, 12), (again + 3, again + 12)]
    assert text.place("It  is due") == (rent, rent + 7) and text.page(rent) == 1 and text.page(rent + 5) == 2
    assert text.place("the rent") is None and text.place(" \n") is None and text.places(" ", 9) == []


def test_of_several_places_the_nearest_is_taken():
    text = _pages("ab-" * 10)
    assert [text.place("ab", near) for near in (None, 0, 1, 2, 13, 400)] == [(0, 2), (0, 2), (0, 2), (3, 5), (12, 14), (27, 29)]
    words = ink(" ".join(random.Random(3).choices(["ab", "ba", "aab"], k=200)))
    everywhere = [at for at in range(len(words)) if words.startswith("aba", at)]
    for near in range(0, len(words) + 5):
        assert _pages(words).place("aba", near)[0] == min(everywhere, key=lambda at: abs(at - near))


CUTS = ((200, 0), (300, 30), (500, 50), (1000, 100), (2000, 200))
TEXT = (PROJECT_ROOT / "docs" / "ARCHITECTURE.md").read_text(encoding="utf-8")


def _quotes(text: str, count: int) -> List[str]:
    """As the design drew them: from 4 to 29 words from anywhere in the text."""
    drawn, words = random.Random(1), text.split()
    return [" ".join(words[at:at + drawn.randrange(4, 30)]) for at in (drawn.randrange(len(words) - 30) for _ in range(count))]


def test_marks_under_five_cuts():
    """The same quotes on the same text, cut five ways. What is held whole is worked out a second time from the words of
    the passages, and what no passage holds is named as cut apart."""
    whole, quotes = _pages(TEXT), _quotes(TEXT, 100)
    marks = []
    for quote in quotes:
        start, end = whole.place(quote)
        assert whole.ink[start:end] == ink(quote)
        marks.append(Mark(doc_id=DOC, quote=quote, start=start, end=end))
    held = {}
    for size, overlap in CUTS:
        passages = TextChunker(size, overlap).cut(TEXT)
        places = places_of(passages, whole.ink, overlap)
        assert places == list(h.places(TEXT, passages, overlap))
        inks = [ink(text) for text in passages]
        assert [whole.ink[start:end] for start, end in places] == inks
        passage_set = replace(SET, places=np.array(places), documents=np.array([DOC] * len(places), dtype=object))
        apart, found = cut_apart(marks, passage_set), tuple(passage(start, end) for start, end in places)
        for n, mark in enumerate(marks):
            at_its_place = [own[mark.start - start:mark.end - start] == ink(mark.quote)
                            for (start, _), own in zip(places, inks) if start <= mark.start]
            assert any(at_its_place) is (n not in apart)
            assert measures.hit(case([mark], found), len(found)).value == float(n not in apart)
        held[size] = len(marks) - len(apart)
    assert 0 < held[200] < held[2000]  # larger passages take fewer of them apart


def test_places_are_found_where_a_file_repeats_itself_and_where_a_passage_was_changed():
    repeated = "Line one. " * 60 + "The end is here. " + "Line one. " * 60
    passages = TextChunker(200, 50).cut(repeated)
    assert places_of(passages, ink(repeated), 50) == list(h.places(repeated, passages, 50))
    changed = ["Line one. Line one.", "words that are not there", "The end is here. Line one."]
    first, second, third = places_of(changed, ink(repeated), 0)
    assert (first, second) == ((0, len(ink(changed[0]))), NOWHERE)
    assert ink(repeated)[third[0]:third[1]] == ink(changed[2])
    assert places_of([], "", 0) == []


def test_a_mark_that_is_gone_is_not_cut_apart():
    lease = SET.places[SET.documents == LEASE]
    (_, end), (start, _) = lease[0], lease[1]
    marks = [Mark(doc_id=LEASE, quote="x", start=int(end) - 3, end=int(start) + 3), Mark(doc_id=LEASE, quote="gone"),
             Mark(doc_id=LEASE, quote="x", start=0, end=5), Mark(doc_id="no such file", quote="x", start=0, end=5)]
    assert cut_apart(marks, SET) == (0, 3)


def test_from_a_search_to_a_case():
    """A search through a pipeline, as ``run.search`` gives it, judged by words of two files."""
    rent, dogs = "The rent is 900 euros", "Dogs need the consent of Maria Keller"
    texts = {doc: _pages(*(text for text, of in zip(SET.texts, SET.documents) if of == doc)) for doc in (LEASE, NOTES)}
    marks = [Mark(doc_id=doc, quote=quote, **dict(zip(("start", "end"), texts[doc].place(quote))))
             for doc, quote in ((LEASE, rent), (LEASE, dogs), (NOTES, "340 euros in 2025"))]
    question_ = question(*marks)
    straight = straight_over(SET)
    found = straight("When is the rent due?", asked("?").rows)
    one = case_of(question_, Outcome("When is the rent due?", [], found, SET, {"searching": 3.0}))
    assert [stretch.doc_id for stretch in one.found] == [SET.documents[hit.row] for hit in found.hits]
    assert [stretch.chars for stretch in one.sent] == [len(SET.texts[hit.row]) for hit in found.hits]
    assert (one.cut_apart, one.ms, one.found[0].page in (1, 2, None)) == ((), {"searching": 3.0}, True)
    held = {n for n, mark in enumerate(marks) if any(quote_in(mark, SET.texts[hit.row], SET.documents[hit.row]) for hit in found.hits)}
    assert 0 in held and measures.recall(one, 3).value == len(held) / 3
    # A larger stretch is sent in the place of a small passage: what is sent counts by itself.
    first, last = (int(place) for place in (SET.places[0][0], SET.places[3][1]))
    larger = Found([Hit(0, 1.0, {})], [Sending(0, " ".join(SET.texts[:4]), (0, 1, 2, 3), first, last)])
    one = case_of(question_, Outcome("?", [], larger, SET))
    assert measures.recall(one, 5).value == 0 and measures.recall(replace(one, found=one.sent), 5).value == 2 / 3
    assert sending(SET, 0).start == one.found[0].start


def quote_in(mark: Mark, text: str, doc_id: str) -> bool:
    return mark.doc_id == doc_id and ink(mark.quote) in ink(text)


# --------------------------------------------------------------------------- #
# The same numbers as the experiments
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("size, overlap", [(200, 0), (200, 50), (500, 50)])
def test_the_metrics_are_those_of_the_findings(size, overlap):
    """On the files of the harness's own tests, through its own search. There a question is answered by any of its marks, and
    each has one here, so its share of questions found is both ``hit`` and ``recall``."""
    data = lighthouses("wikipedia")
    library = h.Library(data, size, overlap)
    lists = library.find()
    rights = [library.right(question) for question in data.questions]
    theirs = h.judged([one.first(10) for one in lists], rights)
    cases = [_as_case(library, question, one.first(10)) for question, one in zip(data.questions, lists)]
    for k in h.AT:
        assert [measures.hit(one, k).value for one in cases] == theirs[f"recall_at_{k}"].tolist()
        assert [measures.recall(one, k).value for one in cases] == theirs[f"recall_at_{k}"].tolist()
    assert [measures.mrr(one, 10).value for one in cases] == theirs["mrr"].tolist()
    every = range(len(library.texts))
    assert [measures.hit(_as_case(library, question, every), len(every)).value for question in data.questions] == [*map(bool, rights)]


def _as_case(library: Any, one: Any, rows: Sequence[int]) -> Case:
    """A question of a data set, and the passages that were found for it, as the metrics take them."""
    file_of = {row: number for number, own in enumerate(library.rows_of) for row in own}
    marks = [Mark(doc_id=str(m.document), quote="marked", start=m.start, end=m.end) for m in one.marks]
    found = tuple(
        Stretch(doc_id=str(file_of[row]), start=library.starts[row], end=library.ends[row], chars=len(library.texts[row])) for row in rows
    )
    return Case(MarkedQuestion(id="q", question=one.text, marks=marks), found)


# --------------------------------------------------------------------------- #
# Two runs
# --------------------------------------------------------------------------- #


def run(scores: Dict[str, Sequence[Optional[float]]], *, k: int = 5, asks: Optional[List[MarkedQuestion]] = None, **results: Any) -> Run:
    n = len(next(iter(scores.values())))
    asks = asks or [MarkedQuestion(id=f"q{i}", question=f"Question {i}?") for i in range(n)]
    return Run(
        pipeline=Pipeline(), test_set=SetOfQuestions(name="Lease", questions=asks), metrics=list(scores), k=k,
        results=[Result(question_id=asks[i].id, found=[], scores={id_: of[i] for id_, of in scores.items()},
                        **{name: value[i] for name, value in results.items()}) for i in range(n)],
    )


def test_two_runs_question_by_question():
    a, b = run({"recall": [0, 0.5, 1, 1, None]}), run({"recall": [1, 0.5, 0.5, 1, 1]})
    found = compare(a, b)
    [recall] = found.metrics
    assert (recall.id, recall.a, recall.b, recall.difference) == ("recall", 0.625, 0.75, 0.125)  # over the four that both have
    assert (recall.better, recall.worse, recall.same) == (1, 1, 2)
    assert recall.low < recall.difference < recall.high
    assert (found.questions, found.warning) == (5, "This finds large differences only.")
    assert compare(b, a).metrics[0].difference == -0.125


def test_the_interval_is_that_of_the_findings_and_always_the_same():
    drawn = random.Random(2)
    one, other = ([drawn.random() for _ in range(40)] for _ in range(2))
    a, b = run({"recall": one, "mrr": other}), run({"recall": other, "mrr": one})
    first, again = compare(a, b), compare(a, b)
    assert first == again and first.warning is None
    low, high = h.interval(np.array(other) - np.array(one), range(40))  # each question drawn by itself
    assert (first.metrics[0].low, first.metrics[0].high) == (pytest.approx(low, abs=1e-6), pytest.approx(high, abs=1e-6))


def test_less_time_is_better_and_no_question_is_drawn_from_one():
    a, b = run({"time_to_find": [50, 40, 30]}), run({"time_to_find": [40, 45, 30]})
    [time] = compare(a, b).metrics
    assert (time.better, time.worse, time.same) == (1, 1, 1) and time.difference == pytest.approx(-5 / 3)
    [alone] = compare(run({"recall": [0]}), run({"recall": [1]})).metrics
    assert (alone.difference, alone.low, alone.high, alone.better) == (1, None, None, 1)
    [none] = compare(run({"recall": [None]}), run({"recall": [1]})).metrics
    assert none == ("recall", None, None, None, None, None, 0, 0, 0)


def test_thirty_questions_are_not_few():
    for n, warning in ((29, FEW_QUESTIONS), (30, None)):
        assert compare(run({"recall": [1] * n}), run({"recall": [1] * n})).warning == warning


def _question(**changed: Any) -> MarkedQuestion:
    return MarkedQuestion(**{"id": "q0", "question": "Rent?", "answer": "900", "marks": [marked(5)], **changed})


@pytest.mark.parametrize("other", [
    [], [_question(id="q1")], [_question(question="The rent?")], [_question(answer="950")], [_question(not_in_files=True)],
    [_question(marks=[marked(5, doc="other")])], [_question(marks=[marked(5, degree=1)])], [_question(marks=[])], [_question(), _question(id="q1")],
], ids=range(9))
def test_runs_on_other_questions_are_refused(other):
    a = run({"recall": [1]}, asks=[_question()])
    b = run({"recall": [1] * len(other)}, asks=other)
    with pytest.raises(Refused) as refused:
        compare(a, b)
    assert (refused.value.code, refused.value.status) == ("other_questions", 409)


def test_a_new_name_or_a_file_that_is_gone_since_makes_no_other_test_set():
    a, b = run({"recall": [1]}, asks=[_question()]), run({"recall": [None]}, asks=[_question(marks=[marked(None)])])
    b = b.model_copy(update={"test_set": b.test_set.model_copy(update={"name": "Another name"})})
    assert compare(a, b).metrics[0].better == 0


def test_what_could_not_be_done_is_in_no_average():
    a = run({"recall": [1, 0, None], "mrr": [None, None, None]}, problem=[None, "The file could not be read.", None])
    assert averages(a) == {"recall": 1.0, "mrr": None}
    assert compare(a, run({"recall": [0, 0, 0], "mrr": [1, 1, 1]})).questions == 2


def test_numbers_that_do_not_mean_the_same_are_not_compared():
    a, b = run({"recall": [1], "cost": [0.1]}, k=5), run({"recall": [1], "cost": [0.2]}, k=10)
    found = compare(a, b)
    assert [metric.id for metric in found.metrics] == ["cost"] and "(5 and 10)" in found.warning

    def judged(model: str) -> Run:
        return run({"faithfulness": [1], "recall": [1]}, verdict=[Verdict(model=model, prompt="1", day="2026-12-25")])
    assert [metric.id for metric in compare(judged("one"), judged("one")).metrics] == ["recall", "faithfulness"]
    found = compare(judged("one"), judged("another"))
    assert [metric.id for metric in found.metrics] == ["recall"] and OTHER_JUDGE in found.warning


# --------------------------------------------------------------------------- #
# What the room prints under each card
# --------------------------------------------------------------------------- #


def test_every_metric_of_this_package_is_there_and_says_what_it_does_not_say():
    for metric in METRICS:
        if metric.kind != "judged":
            measure = metric.load()
            assert measure is not None, metric.id
            first, *_, last = inspect.getdoc(measure).split("\n\n")
            assert first and last.startswith("It does not say "), metric.id
