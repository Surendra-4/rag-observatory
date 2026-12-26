"""The little that the contracts do themselves (src/pipelines/contracts.py), and that the stand-ins keep to them."""

from __future__ import annotations

import numpy as np
import pytest

from src.evaluation.contracts import Mark, Stretch
from src.pipelines.contracts import Enough, NotNow, Piece, Segment, in_place, ink
from src.pipelines.spec import Only
from tests.pipelines.standins import (
    LEASE,
    MAY_READ,
    NOTES,
    SET,
    SHARED,
    ListDesk,
    WordVectors,
    asked,
    by_meaning,
    by_words,
    set_of,
    straight_over,
)

# ---- Places ---- #


def test_ink_is_the_same_however_the_spaces_are():
    assert ink("a  b\n\tc\x00 d\u00a0e") == ink("abcde") == "abcde"
    assert ink("e\u0301t\u00e9") == ink("\u00e9te\u0301") and len(ink("e\u0301")) == 1


def _segment(text: str, *moved: tuple) -> Segment:
    return Segment("doc", 1, text, 100, (), "pdf", moved=moved)


def test_places_in_a_cleaned_text_lead_back_to_the_file():
    """The file: "abc HEADER def". Cleaning took the header out (six characters of ink), so "def" begins at 9 of it."""
    segment = _segment("abc def", (3, 109))
    assert in_place(segment, Piece("abc", 0, 3))[1:3] == (100, 103)  # it ends before the header, not after it
    assert in_place(segment, Piece("def", 3, 6))[1:3] == (109, 112)
    assert in_place(segment, Piece("abc def", 0, 6))[1:3] == (100, 112)
    assert in_place(segment, Piece("bc de", 1, 5))[1:3] == (101, 111)


def test_ink_that_cleaning_put_in_has_no_place_of_its_own():
    """The file: "ann 34". With the column's name before the value, "ann age: 34": four characters more from 3 on."""
    segment = _segment("ann age: 34", (3, 103), (7, 103))
    assert in_place(segment, Piece("ann", 0, 3))[1:3] == (100, 103)
    assert in_place(segment, Piece("34", 7, 9))[1:3] == (103, 105)
    assert in_place(segment, Piece("age: 34", 3, 9))[1:3] == (103, 105)
    assert in_place(segment, Piece("ann ag", 0, 5))[1:3] == (100, 103)


def test_nothing_moved_is_only_the_start_of_the_segment():
    assert in_place(_segment("abc def"), Piece("def", 3, 6, ("One",), 2)) == Piece("def", 103, 106, ("One",), 2)


def test_a_passage_holds_a_mark_only_whole_and_at_its_place():
    mark = Mark(doc_id=LEASE, quote="900 euros", start=20, end=28)
    assert mark.degree == 3
    for held, start, end, doc in ((True, 20, 28, LEASE), (True, 0, 50, LEASE), (False, 21, 50, LEASE), (False, 0, 27, LEASE), (False, 0, 50, NOTES)):
        assert Stretch(doc_id=doc, start=start, end=end, chars=9).holds(mark) is held
    assert not Stretch(doc_id=LEASE, start=0, end=50, chars=9).holds(Mark(doc_id=LEASE, quote="gone since"))
    assert not Stretch(doc_id=LEASE, start=-1, end=50, chars=9).holds(mark)


# ---- Which passages may be searched ---- #


def _found(may_read, only=Only()):
    return [SET.facts[row]["chunk_id"].removesuffix(":0") for row in np.flatnonzero(SET.rows(may_read, only))]


def test_what_the_asker_may_read_comes_first_whatever_the_pipeline_says():
    assert _found(MAY_READ["bob"]) == [f"{SHARED}:0", f"{SHARED}:1"]
    assert _found(MAY_READ["bob"], Only(documents=[LEASE, SHARED])) == [f"{SHARED}:0", f"{SHARED}:1"]
    for only in (Only(documents=[LEASE]), Only(kinds=["pdf"]), Only(labels=["contract"]), Only(names_year=2024)):
        assert _found(MAY_READ["bob"], only) == []
    assert _found(frozenset()) == [] and len(_found(None)) == len(SET)


@pytest.mark.parametrize("only, found", [
    (Only(documents=[NOTES]), [f"{NOTES}:0", f"{NOTES}:1", f"{NOTES}:2"]),
    (Only(kinds=["pdf"], names_year=2024), [f"{LEASE}:0"]),
    (Only(labels=["rules", "none such"]), [f"{SHARED}:0", f"{SHARED}:1"]),
    (Only(added_after=1_700_000_000), [f"{NOTES}:0", f"{NOTES}:1", f"{NOTES}:2"]),
    (Only(names_year=1999), []),
], ids=str)
def test_only_leaves_those_that_fit_all_it_says(only, found):
    assert _found(MAY_READ["ann"], only) == found


# ---- The stand-ins ---- #


def test_the_small_set_is_one_a_search_can_be_judged_by():
    assert [SET.texts[row][start:end] for row, (start, end) in enumerate([(0, 3)])] == ["The"]
    rent = by_meaning(SET, "when is the rent due", SET.rows(MAY_READ["ann"]))
    assert "rent" in SET.texts[rent[0].row] and rent[0].ranks == {"vector": 1}
    assert by_words(SET, "laundry", SET.rows(MAY_READ["ann"]))[0].row == by_words(SET, "laundry", SET.rows(MAY_READ["bob"]))[0].row
    # The score of a word comes from the passages that are searched, and from no other.
    everyone, bob = (by_words(SET, "the laundry", SET.rows(who))[0].score for who in (None, MAY_READ["bob"]))
    assert everyone != bob
    larges = set_of(larges=True)
    assert larges.texts == SET.texts and all(larges.texts[row] in larges.larges[larges.large_of[row]] for row in range(len(larges)))


def test_vectors_are_the_same_each_time_and_of_length_one():
    vectorise = WordVectors()
    one, again, other = vectorise(["cats and dogs", "cats and dogs", "the boiler"])
    assert (one == again).all() and one @ one == pytest.approx(1) and abs(one @ other) < 0.3
    assert one.dtype == np.float32 and vectorise.made == ["cats and dogs", "cats and dogs", "the boiler"]


def test_the_desk_gives_its_replies_in_order_and_then_no_more():
    desk = ListDesk("yes", {"again": True}, NotNow(30, "Used up."))
    assert desk.ask("steps", "rules", "question").text == "yes"
    assert desk.ask("judging", "rules", "question", form={"type": "object"}).form == {"again": True}
    with pytest.raises(NotNow) as refused:
        desk.ask("judging", "rules", "question")
    assert refused.value.details == {"retry_after_s": 30}
    with pytest.raises(Enough):
        desk.ask("steps", "rules", "question")
    assert desk.purposes == ["steps", "judging", "judging", "steps"]


def test_a_straight_search_can_be_narrowed_and_never_widened():
    question = asked("rent", who="bob")
    straight = straight_over(SET, who="bob")
    assert {SET.documents[hit.row] for hit in straight("rent", np.ones(len(SET), dtype=bool)).hits} == {SHARED}
    assert straight("rent", question.rows & (np.arange(len(SET)) == 0)).hits == []
