"""Making the passages of a pipeline in slices, and what becomes of them (``src/pipelines/{make,sets}.py``): every part once,
also with two servers, never over a bound, on time, and gone when it should be.

No clock of the machine decides anything here: where time matters, the test moves it. Postgres with
``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import json
import subprocess
import sys
from datetime import date
from types import SimpleNamespace
from typing import Any, Callable, Dict, Iterator, List, Optional, Sequence, Tuple

import numpy as np
import pytest
from cryptography.fernet import Fernet
from sqlalchemy import delete, event, func, select, update

from src import spent
from src.api import ratelimit
from src.auth import service
from src.config import PROJECT_ROOT, reset_settings_cache
from src.db.models import PassagePart, RateLimit, SavedPipeline, SourceText, Spent, User
from src.db.session import get_engine, init_db, reset_engine, session_scope
from src.pipelines import make, registry, run, sets, store
from src.pipelines.contracts import Heading, PassageSet, Refused, ink
from src.pipelines.cutting.meaning import as_passages
from src.pipelines.keeping import stand_in
from src.pipelines.registry import Problem
from src.pipelines.spec import upgrade
from tests.pipelines.standins import ListDesk, WordVectors, put_in_place
from tests.pipelines_run_parts import LONGER, PAGES, SHORT, Parts, library_alone, put_all_in_place, segments_of, words

ANN, BOB = "a" * 32, "b" * 32
#: Both are admins where a test needs a set with a file without an owner: nobody else may read one.
BOTH_ADMINS = "ann@example.com,bob@example.com"
_ENDS_A_PART = make._ends_a_part
REAL = {path: registry.load(path) for path in (registry.CUT_UP.path, "src.pipelines.cutting.sentences:cut")}
#: So many words of ``words`` are one passage of ``SHORT``.
A_PASSAGE = 22
BY_MEANING = {"cutting": {"by": "meaning", "size": 200}}


@pytest.fixture
def parts(monkeypatch) -> Iterator[Parts]:
    make._counted.clear()
    make._took.clear()
    yield put_all_in_place(monkeypatch)
    make._took.clear()
    PAGES.clear()


@pytest.fixture
def serve(monkeypatch, database_url, parts) -> Iterator[Callable[..., Any]]:
    """The library of a server on a new database, with the accounts of Ann and Bob."""

    def _serve(storage: str = "database", **env: Any) -> Any:
        for name, value in {
            "DATABASE_URL": database_url, "RAG_STORAGE": storage, "RAG_AUTH__REQUIRED": "true", "RAG_AUTH__JWT_SECRET": "t" * 48,
            "RAG_SECRET_KEY": Fernet.generate_key().decode(), "RAG_PIPELINES__ENABLED": "true",
            **{f"RAG_PIPELINES__{name}": str(value) for name, value in env.items()},
        }.items():
            monkeypatch.setenv(name, value)
        reset_settings_cache()
        reset_engine()
        init_db()
        with session_scope() as db:
            db.add_all([User(id=ANN, email="ann@example.com"), User(id=BOB, email="bob@example.com")])
        return library_alone(monkeypatch)

    yield _serve
    reset_settings_cache()
    reset_engine()


def _add(library: Any, *pages: str, who: Optional[str] = ANN, name: str = "a.txt", **how: Any) -> str:
    """A file with these pages, as the package ``texts`` would give them back."""
    before = set(library._library.documents)
    library.ingest_documents(["\n\n".join(pages)], [{"document_name": name}], owner_id=who, **how)
    [doc_id] = set(library._library.documents) - before
    PAGES[doc_id] = list(pages)
    return doc_id


def _save(pipeline: Dict[str, Any], who: str = ANN) -> str:
    with session_scope() as db:
        return store.save(db, who, "Mine", upgrade(pipeline), None).id


def _until_it_ends(library: Any, id_: str, who: str = ANN) -> List[make.Made]:
    slices = []
    for _ in range(200):
        slices.append(make.make(library, who, id_))
        if slices[-1].state != "making":
            return slices
    raise AssertionError("it never ends")


def _set(library: Any, pipeline: Dict[str, Any], who: str = ANN) -> PassageSet:
    made = sets.sets_of(library).made(library, library._library, who, upgrade(pipeline))
    assert made is not None
    return made


def _count(*where: Any) -> int:
    with session_scope() as db:
        return db.scalar(select(func.count()).select_from(PassagePart).where(*where)) or 0


def _pages(count: int, first: int = 0, passages: int = 1) -> List[str]:
    """Pages of so many passages each, no two words of which are the same."""
    return [words(A_PASSAGE * passages, first=(first + n) * 100 * passages) for n in range(count)]


# --------------------------------------------------------------------------- #
# Slices
# --------------------------------------------------------------------------- #


def test_a_slice_makes_so_many_passages_and_says_how_far_it_is(serve, parts):
    library = serve(SLICE_PASSAGES=16)
    _add(library, *_pages(2, passages=20))
    id_ = _save(SHORT)
    slices = _until_it_ends(library, id_)
    assert [(one.state, one.made, one.of) for one in slices] == [("making", 16, 40), ("making", 28, 40), ("ready", 40, 40)]
    assert len(parts.made) == 40 == len(set(parts.made))
    assert [one.finished and one.finished[0] for one in slices] == [None, None, 40]
    again = make.make(library, ANN, id_)
    assert (again.state, again.made, again.finished, len(parts.made)) == ("ready", 40, None, 40)


def test_the_passages_are_all_of_the_text_at_their_places_with_their_vectors(serve, parts):
    library = serve()
    pages = _pages(3, passages=5)
    doc_id = _add(library, *pages)
    _until_it_ends(library, _save(SHORT))
    made = _set(library, SHORT)
    text = ink("".join(pages))
    assert " ".join(made.texts) == " ".join(pages) and len(made) == 15
    assert [text[start:end] for start, end in made.places] == [ink(passage) for passage in made.texts]
    assert [facts["index"] for facts in made.facts] == list(range(15)) and set(made.documents) == {doc_id}
    assert list(made.pages) == [1] * 5 + [2] * 5 + [3] * 5 and made.facts[0]["name"] == "a.txt"
    assert np.allclose(np.linalg.norm(made.vectors, axis=1), 1) and made.vectors.dtype == np.float32
    assert np.einsum("ij,ij->i", made.vectors, WordVectors()(made.texts)).min() > 0.9999


def test_the_files_are_made_one_after_the_other_in_the_order_of_the_library(serve, parts):
    """And so a set that is made in part holds the same files for everybody. In the table a file stands under a keyed name, and by
    that the order was another one for each account and each server."""
    library = serve(SLICE_PASSAGES=8)
    added = [_add(library, *_pages(1, first=n, passages=8), name=f"{n}.txt") for n in range(6)]
    id_, there = _save(SHORT), []
    while not there or len(there[-1]) < len(added):
        assert make.make(library, ANN, id_).state != "wait"
        there.append(list(dict.fromkeys(_set(library, SHORT).documents)))
    assert there == [added[:n] for n in range(1, 7)]


def test_two_passages_that_had_the_same_place_are_each_looked_for_by_their_own_words(serve, parts):
    """A file that is cut anew, from another reading of it, has other words at a place than before. A saved conversation can name
    both, and names them in no order: with the wrong one last, the one that is there was not found."""
    library = serve()
    doc_id = _add(library, *_pages(1, passages=2))
    _until_it_ends(library, _save(SHORT))
    key, texts = upgrade(SHORT).set_key(), _set(library, SHORT).texts
    now, before = (sets.own_id(key, doc_id, 0, text) for text in (texts[0], "What stood there before."))
    for ids in ([before, now], [now, before]):
        assert {id_: passage["text"] for id_, passage in sets.own_passages(library, ANN, ids).items()} == {now: texts[0]}


def test_nothing_is_made_for_a_pipeline_that_searches_the_library(serve, parts):
    library = serve()
    _add(library, *_pages(2))
    passages = len(library._library.records)
    assert make.make(library, ANN, _save({"sent": {"count": 9}})) == make.Made("ready", passages, passages)
    assert parts.made == [] and _count() == 0


class Clock:
    """In place of the module ``time``: it goes on only when a test lets something take time."""

    def __init__(self) -> None:
        self.now = 1000.0

    def monotonic(self) -> float:
        return self.now

    perf_counter = monotonic

    def takes(self, seconds: float, work: Callable[..., Any]) -> Callable[..., Any]:
        def slow(*args: Any, **how: Any) -> Any:
            self.now += seconds
            return work(*args, **how)

        return slow


@pytest.fixture(autouse=True)
def clock(monkeypatch) -> Clock:
    """In every test here: a machine that is busy is slow, and a slice then ends sooner than a test expects."""
    clock = Clock()
    monkeypatch.setattr(make, "time", clock)
    return clock


class SlowVectors(WordVectors):
    """So many seconds for each time it is called."""

    def __init__(self, clock: Clock, seconds: float) -> None:
        super().__init__()
        self._make = clock.takes(seconds, super().__call__)

    def __call__(self, texts: Sequence[str], *, of: Any = "passage") -> np.ndarray:
        return self._make(texts, of=of)


@pytest.mark.parametrize("a_part, a_segment, a_file", [(4, 0, 0), (0.01, 2, 0), (3, 1.5, 1), (7, 4, 3), (14, 0, 0)])
def test_no_slice_is_longer_than_its_bound_however_slow_the_server_is(serve, parts, monkeypatch, clock, a_part, a_segment, a_file):
    library = serve()
    for n in range(3):
        _add(library, *_pages(6, first=100 * n, passages=3), name=f"{n}.txt")
    model = SlowVectors(clock, a_part)
    put_in_place(monkeypatch, registry.VECTORISE.path, lambda name: model)
    put_in_place(monkeypatch, registry.CUT_UP.path, clock.takes(a_segment, parts.paths()[registry.CUT_UP.path]))
    put_in_place(monkeypatch, registry.SEGMENTS_OF.path, clock.takes(a_file, segments_of))
    id_, slices, state = _save(SHORT), [], ""
    while state != "ready":
        begun = clock.now
        state = make.make(library, ANN, id_).state
        slices.append(clock.now - begun)
        assert len(slices) < 200
    assert max(slices) <= 15.0
    assert len(model.made) == 54 == len(set(model.made))  # and nothing was made twice for it


def test_a_cut_by_meaning_goes_by_segments_and_counts_what_it_reads(serve, parts, clock, monkeypatch):
    library = serve(PASSAGES_PER_DAY=1000, PASSAGES_PER_ACCOUNT_PER_DAY=1000)
    pages = _pages(4, passages=4)
    _add(library, *pages)
    cuts: List[str] = []
    cut_up = parts.paths()[registry.CUT_UP.path]
    put_in_place(monkeypatch, registry.CUT_UP.path, lambda segment, *rest: cuts.append(segment.text) or cut_up(segment, *rest))
    model = SlowVectors(clock, 6)
    put_in_place(monkeypatch, registry.VECTORISE.path, lambda name: model)
    slices = _until_it_ends(library, _save(BY_MEANING))
    assert cuts == pages  # each once, though it took several slices
    assert slices[-1].state == "ready" and slices[-1].made == 16 and len(slices) > 2
    with session_scope() as db:
        assert spent.of_today(db, spent.PASSAGES_MADE) == 16 + sum(as_passages(len(page)) for page in pages)


def test_a_cut_by_meaning_that_comes_to_nothing_is_given_back(serve, parts, monkeypatch):
    library = serve(PASSAGES_PER_DAY=1000, PASSAGES_PER_ACCOUNT_PER_DAY=1000)
    _add(library, *_pages(1, passages=4))
    id_ = _save(BY_MEANING)

    def left() -> Tuple[int, int]:
        with session_scope() as db:
            return spent.of_today(db, spent.PASSAGES_MADE), ratelimit.taken(make.PASSAGES_MADE, ratelimit.Limit(1000, 86400), account=ANN)

    _breaks_at(monkeypatch, 1, parts)
    with pytest.raises(RuntimeError):
        make.make(library, ANN, id_)
    assert left() == (0, 0)

    def not_here(model: str) -> Any:
        raise Refused("This model is not on this server.", code="model_not_here")

    put_in_place(monkeypatch, registry.VECTORISE.path, not_here)
    with pytest.raises(Refused, match="not on this server"):
        make.make(library, ANN, id_)
    assert left() == (0, 0)


def test_a_server_that_is_too_slow_for_a_cut_by_meaning_says_so_and_does_not_begin_for_ever(serve, parts, clock, monkeypatch):
    library = serve()
    _add(library, ". ".join(_pages(40)))
    model = SlowVectors(clock, 8)
    put_in_place(monkeypatch, registry.VECTORISE.path, lambda name: model)
    begun = clock.now
    with pytest.raises(Refused, match="This server is too slow to cut your files where the subject changes.") as refused:
        make.make(library, ANN, _save(BY_MEANING))
    assert refused.value.details == {"field": "cutting.by"} and clock.now - begun <= 15 + 8


# --------------------------------------------------------------------------- #
# A stop in the middle, and a file that changes
# --------------------------------------------------------------------------- #


def _breaks_at(monkeypatch: pytest.MonkeyPatch, call: int, parts: Parts) -> None:
    calls = iter(range(1, 10_000))

    def vectorise(texts: Sequence[str], *, of: Any = "passage") -> np.ndarray:
        if next(calls) == call:
            raise RuntimeError("the lights went out")
        return parts.vectors(texts, of=of)

    vectorise.model, vectorise.numbers = "all-MiniLM-L6-v2", 384  # type: ignore[attr-defined]
    put_in_place(monkeypatch, registry.VECTORISE.path, lambda name: vectorise)


def test_after_an_error_in_the_middle_the_next_call_goes_on_where_it_stopped(serve, parts, monkeypatch):
    library = serve(PASSAGES_PER_DAY=1000, PASSAGES_PER_ACCOUNT_PER_DAY=1000)
    _add(library, *_pages(1, passages=40))
    id_ = _save(SHORT)
    _breaks_at(monkeypatch, 3, parts)
    with pytest.raises(RuntimeError):
        make.make(library, ANN, id_)
    assert len(parts.made) == 16
    with session_scope() as db:
        assert spent.of_today(db, spent.PASSAGES_MADE) == 16  # what was not made was given back
    assert _until_it_ends(library, id_)[-1].state == "ready"
    assert len(parts.made) == 40 == len(set(parts.made))
    with session_scope() as db:
        assert spent.of_today(db, spent.PASSAGES_MADE) == 40


def test_a_server_that_dies_in_the_middle_keeps_the_others_waiting_for_a_minute_at_most(serve, parts, monkeypatch):
    """Nothing is tidied up then: what it had marked stays marked until the mark runs out."""
    library = serve()
    _add(library, *_pages(1, passages=40))
    id_ = _save(SHORT)
    _breaks_at(monkeypatch, 3, parts)
    with monkeypatch.context() as dying:
        dying.setattr(make._Slice, "_unmark", lambda self, rows: None)
        with pytest.raises(RuntimeError):
            make.make(library, ANN, id_)
    meanwhile = make.make(library, ANN, id_)
    assert (meanwhile.state, meanwhile.made) == ("wait", 16) and meanwhile.wait_s == 3
    assert meanwhile.why == "These passages are being made already, in another window or on another device."
    now = sets.now()
    monkeypatch.setattr(sets, "now", lambda: now + 60)
    assert _until_it_ends(library, id_)[-1].state == "ready" and len(parts.made) == 40 == len(set(parts.made))


def test_a_large_piece_that_goes_over_two_parts_is_one_and_two_with_the_same_words_are_two(serve, monkeypatch):
    """With the real cut. Places are what a mark is held against, so a piece must not stand where its double does."""
    library = serve()
    for path in (registry.CUT_UP.path, "src.pipelines.cutting.sentences:cut"):
        put_in_place(monkeypatch, path, REAL[path])
    verse = " ".join(f"Line {n} of the song is sung by all of them together, and nobody is ever late for it." for n in range(12))
    _add(library, f"{verse}\n\n{verse}\n\n{verse}")
    song = {"cutting": {"by": "sentences", "size": 200, "overlap": 0, "large": {"size": 1100, "swap": "always"}}}
    _until_it_ends(library, _save(song))
    made = _set(library, song)
    assert len(made) > 8 and _count(PassagePart.n >= 0) > 1
    whole, end = ink(f"{verse}{verse}{verse}"), 0
    for large, text in enumerate(made.larges):
        [first, *_, last] = made.places[made.large_of == large]
        assert first[0] == end and whole[first[0]:last[1]] == ink(text)
        end = last[1]
    assert end == len(whole) and len(set(made.larges)) < len(made.larges)


def test_after_a_file_changed_only_the_changed_parts_are_made(serve, parts):
    library = serve(SLICE_PASSAGES=64)
    first, second, third = _pages(3, passages=12)
    old = _add(library, first, second, third)
    id_ = _save(SHORT)
    _until_it_ends(library, id_)
    made = len(parts.made)
    grown = f"{first} {words(A_PASSAGE, first=90_000)}"
    new = _add(library, grown, second, third, name="a, changed.txt")
    assert _until_it_ends(library, id_)[-1].state == "ready"
    assert "".join(parts.made[made:]).count("w0090000") == 1
    assert not any(passage in second or passage in third for passage in parts.made[made:])
    library.delete_documents([old])
    with session_scope() as db:
        sets.forget_files(db, [old])
    after = _set(library, SHORT)
    assert set(after.documents) == {new} and " ".join(after.texts) == " ".join([grown, second, third])
    text = ink("".join([grown, second, third]))  # what was taken over begins somewhere else now
    assert [text[start:end] for start, end in after.places] == [ink(passage) for passage in after.texts]


def test_after_a_change_in_the_middle_of_a_long_page_what_lies_behind_it_is_not_made_again(serve, parts, monkeypatch):
    """A Word file, a Markdown file or a text is one page, however long."""
    monkeypatch.setattr(make, "_ends_a_part", _ENDS_A_PART)
    library = serve()
    before, behind = words(A_PASSAGE * 60), words(A_PASSAGE * 60, first=50_000)
    old = _add(library, f"{before} {words(A_PASSAGE, first=90_000)} {behind}")
    id_ = _save(SHORT)
    _until_it_ends(library, id_)
    made = len(parts.made)
    assert made == 121
    new = _add(library, f"{before} {words(3 * A_PASSAGE, first=95_000)} {behind}", name="b.txt")
    _until_it_ends(library, id_)
    assert 3 <= len(parts.made) - made < 40  # the three new ones, and those that share a part with them
    texts = [text for text, document in zip(_set(library, SHORT).texts, _set(library, SHORT).documents) if document == new]
    assert " ".join(texts) == f"{before} {words(3 * A_PASSAGE, first=95_000)} {behind}" and old != new


def test_unchanged_parts_of_a_replaced_file_wait_to_be_taken_over_and_then_go(serve, parts):
    """The real ``sources.replace``. It keeps a part only if the file is the same for 4,000 characters on either side of it."""
    library = serve()
    first, second, other = words(A_PASSAGE * 40), words(A_PASSAGE * 8, first=50_000), words(A_PASSAGE * 8, first=70_000)
    old = _add(library, first, second)
    id_ = _save(SHORT)
    assert _until_it_ends(library, id_)[-1].made == 48 == len(parts.made)
    _add(library, first, other, instead_of=old)
    assert library.document(old) is None and _count(PassagePart.document == stand_in(old)) == 2  # of 16 passages
    assert _until_it_ends(library, id_)[-1].state == "ready"
    assert len(parts.made) == 48 + 32 and _count(PassagePart.document == stand_in(old)) == 0
    assert len(_set(library, SHORT)) == 48


def test_a_file_whose_text_is_kept_only_later_is_cut_anew_from_that(serve, parts, monkeypatch):
    """Added before the site kept texts, and then added again: headings come to light that nobody could see before."""
    library = serve()
    doc_id = _add(library, *_pages(2, passages=3))
    with session_scope() as db:
        db.execute(delete(SourceText))
    id_ = _save(SHORT)
    _until_it_ends(library, id_)
    made = len(parts.made)

    def with_headings(library: Any, doc_id: str, cleaning: Any, *, viewer: Any) -> Any:
        source = segments_of(library, doc_id, cleaning, viewer=viewer)
        assert source is not None
        first, *others = source.segments
        return source._replace(segments=(first._replace(inside=(Heading(0, 1, "The beginning"),)), *others))

    put_in_place(monkeypatch, registry.SEGMENTS_OF.path, with_headings)
    with session_scope() as db:
        db.add(SourceText(document=stand_in(doc_id), user_id=ANN, at=sets.now(), body=b""))
    ended = _until_it_ends(library, id_)[-1]
    assert (ended.state, ended.made, len(parts.made) - made) == ("ready", 6, 6)
    assert _until_it_ends(library, id_) == [make.Made("ready", 6, 6)] and len(parts.made) - made == 6


def test_a_new_file_is_missing_until_it_is_made_and_nothing_else_is_made_again(serve, parts):
    library = serve()
    _add(library, *_pages(1, passages=9))
    id_ = _save(SHORT)
    _until_it_ends(library, id_)
    new = _add(library, *_pages(1, first=50, passages=3), name="b.txt")
    assert _set(library, SHORT).missing == {new} and len(_set(library, SHORT)) == 9
    assert _until_it_ends(library, id_)[-1].finished[0] == 3  # type: ignore[index]
    assert _set(library, SHORT).missing == frozenset() and len(parts.made) == 12 == len(set(parts.made))


# --------------------------------------------------------------------------- #
# Bounds
# --------------------------------------------------------------------------- #


def test_a_set_that_would_be_too_large_is_refused_before_anything_is_made_or_stored(serve, parts):
    library = serve(PASSAGES_PER_SET=2000)
    _add(library, *_pages(3, passages=780))
    refused = make.make(library, ANN, _save(SHORT))
    assert (refused.state, refused.made, refused.of, refused.why) == ("no_room", 0, 2340, (
        "This way of cutting makes 2,340 passages of your files, and a trial can hold 2,000. Choose larger passages, or fewer files."
    ))
    assert parts.made == [] and _count(PassagePart.document != "") == 0


def test_the_days_passages_of_an_account_run_out_and_go_on_tomorrow(serve, parts, monkeypatch):
    library = serve(PASSAGES_PER_ACCOUNT_PER_DAY=30, PASSAGES_PER_DAY=100)
    monkeypatch.setattr(ratelimit, "_now", lambda: 1_766_620_800 + 3600)
    monkeypatch.setattr(spent, "_today", lambda: date(2025, 12, 25))
    _add(library, *_pages(1, passages=40))
    id_ = _save(SHORT)
    ended = _until_it_ends(library, id_)[-1]
    assert (ended.state, ended.made, ended.of, ended.wait_s) == ("wait", 24, 40, 23 * 3600)
    assert ended.why == (
        "You can have up to 30 trial passages made a day, and today's are used up. Yours stay at 24 of 40 and go on tomorrow."
    )
    monkeypatch.setattr(ratelimit, "_now", lambda: 1_766_620_800 + 24 * 3600)
    monkeypatch.setattr(spent, "_today", lambda: date(2025, 12, 26))
    assert _until_it_ends(library, id_)[-1].state == "ready" and len(parts.made) == 40


def test_the_days_passages_of_the_site_are_for_everyone_together(serve, parts):
    library = serve(PASSAGES_PER_ACCOUNT_PER_DAY=1000, PASSAGES_PER_DAY=48)
    for who in (ANN, BOB):
        _add(library, *_pages(1, passages=40), who=who)
    assert _until_it_ends(library, _save(SHORT))[-1].state == "ready"
    ended = _until_it_ends(library, _save(SHORT, BOB), BOB)[-1]
    assert (ended.state, ended.made) == ("wait", 8) and 0 < ended.wait_s <= 24 * 3600
    assert ended.why == (
        "The site makes up to 48 trial passages a day for everyone together, and today's are used up. "
        "Yours stay at 8 of 40 and go on tomorrow."
    )
    assert ratelimit.taken(make.PASSAGES_MADE, ratelimit.Limit(1000, 86400), account=BOB) == 8  # the rest of his was given back


def test_without_bounds_nothing_is_counted(serve):
    library = serve()
    _add(library, *_pages(1, passages=40))
    assert _until_it_ends(library, _save(SHORT))[-1].state == "ready"
    with session_scope() as db:
        assert db.scalar(select(func.count()).select_from(Spent)) == 0 == db.scalar(select(func.count()).select_from(RateLimit))


# --------------------------------------------------------------------------- #
# Two servers
# --------------------------------------------------------------------------- #


@pytest.fixture
def another(serve) -> Iterator[Callable[[], Any]]:
    """Other servers on the same database: each a process of its own, told what to do over its input."""
    started: List[subprocess.Popen] = []

    def _start() -> Any:
        process = subprocess.Popen(
            [sys.executable, "-m", "tests.pipelines_run_parts"], cwd=PROJECT_ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
        )
        started.append(process)
        assert process.stdout is not None and process.stdin is not None
        while (line := process.stdout.readline()).strip() != "here":
            assert line, "it did not start"
        return process

    yield _start
    for process in started:
        process.kill()
        process.communicate()


def _all_at_once(servers: Sequence[Any], asks: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    for server, ask in zip(servers, asks):
        server.stdin.write(json.dumps({**ask, "pages": PAGES}) + "\n")
    for server in servers:
        server.stdin.flush()
    return [json.loads(server.stdout.readline()) for server in servers]


@pytest.mark.parametrize("pipeline", [SHORT, BY_MEANING], ids=["length", "meaning"])
def test_two_servers_that_make_a_set_at_once_make_every_part_once(serve, another, pipeline, monkeypatch):
    monkeypatch.setenv("RAG_AUTH__ADMIN_EMAILS", BOTH_ADMINS)
    library = serve(SLICE_PASSAGES=16)
    for n in range(5):
        _add(library, *_pages(3, first=10 * n, passages=8), name=f"{n}.txt")
    _add(library, *_pages(3, first=90, passages=8), who=None, name="old.txt")
    id_ = _save(pipeline)
    told = _all_at_once([another(), another()], [{"do": "make", "each": [{"user": ANN, "id_": id_}]}] * 2)
    assert [one["answers"] for one in told] == [["ready"], ["ready"]]
    whole = _set(library_again(library), pipeline)
    assert len(whole) == 6 * 3 * 8 == len(set(whole.texts))
    made = [text for one in told for text in one["made"]]
    passages = [text for text in made if text in set(whole.texts)]
    assert sorted(passages) == sorted(whole.texts)
    assert len(made) == len(set(made)) or pipeline is SHORT


def library_again(library: Any) -> Any:
    library.reload_corpus()
    return library


def test_two_servers_do_not_make_more_than_the_site_has_for_a_day(serve, another):
    library = serve(SLICE_PASSAGES=16, PASSAGES_PER_ACCOUNT_PER_DAY=1000, PASSAGES_PER_DAY=100)
    asks = []
    for who in (ANN, BOB):
        _add(library, *_pages(1, passages=80), who=who)
        asks.append({"do": "make", "each": [{"user": who, "id_": _save(SHORT, who)}]})
    told = _all_at_once([another(), another()], asks)
    assert {answer for one in told for answer in one["answers"]} <= {"wait", "ready"}
    made = sum(len(one["made"]) for one in told)
    with session_scope() as db:
        assert made == spent.of_today(db, spent.PASSAGES_MADE) == db.scalar(
            select(func.sum(PassagePart.passages)).where(PassagePart.n >= 0)) and 80 < made <= 100


def test_two_servers_do_not_make_more_than_an_account_has_for_a_day(serve, another):
    library = serve(SLICE_PASSAGES=16, PASSAGES_PER_ACCOUNT_PER_DAY=50, PASSAGES_PER_DAY=1000)
    _add(library, *_pages(1, passages=40))
    asks = [{"do": "make", "each": [{"user": ANN, "id_": _save(cut)}]} for cut in (SHORT, LONGER)]
    told = _all_at_once([another(), another()], asks)
    assert 40 < sum(len(one["made"]) for one in told) <= 50


def test_two_servers_do_not_save_more_pipelines_or_begin_more_sets_than_an_account_may_have(serve, another):
    library = serve(PER_ACCOUNT=5, SETS_PER_ACCOUNT=2)
    _add(library, *_pages(2))
    servers = [another(), another()]
    saved = _all_at_once(servers, [{"do": "save", "each": [{"user": ANN, "name": f"{server}, {n}"} for n in range(5)]} for server in "ab"])
    answers = [answer for one in saved for answer in one["answers"]]
    assert answers.count("too_many_pipelines") == 5
    with session_scope() as db:
        assert len(store.every(db, ANN)) == 5
    ids = [_save({"cutting": {"by": "length", "size": 200 + 10 * n, "overlap": 0}}) for n in range(4)]
    begun = _all_at_once(servers, [{"do": "make", "each": [{"user": ANN, "id_": id_} for id_ in ids[half:half + 2]]} for half in (0, 2)])
    assert sorted(answer for one in begun for answer in one["answers"]) == ["no_room", "no_room", "ready", "ready"]


def test_of_two_tabs_that_change_a_pipeline_at_once_one_is_told(serve, another):
    serve()
    id_ = _save({})
    told = _all_at_once([another(), another()], [
        {"do": "change", "each": [{"user": ANN, "id_": id_, "rev": rev, "name": f"{tab}{rev}"} for rev in range(1, 6)]} for tab in "ab"])
    for rev, both in enumerate(zip(*(one["answers"] for one in told)), 2):
        assert sorted(map(str, both)) == [str(rev), "changed_elsewhere"] or both == ("changed_elsewhere", "changed_elsewhere")
    with session_scope() as db:
        changes = [answer for one in told for answer in one["answers"] if answer != "changed_elsewhere"]
        assert store.one(db, ANN, id_).rev == 1 + len(changes) and len(changes) == len(set(changes)) >= 1


# --------------------------------------------------------------------------- #
# Gone when it should be
# --------------------------------------------------------------------------- #


def test_deleting_a_pipeline_takes_a_set_that_no_other_one_uses(serve, monkeypatch):
    monkeypatch.setenv("RAG_AUTH__ADMIN_EMAILS", BOTH_ADMINS)
    library = serve()
    _add(library, *_pages(2))
    _add(library, *_pages(2, first=50), who=None, name="old.txt")
    first, second, bobs = _save(SHORT), _save({**SHORT, "sent": {"count": 9}}), _save(SHORT, BOB)
    _until_it_ends(library, first)
    _until_it_ends(library, bobs, BOB)

    def remove(id_: str, who: str = ANN) -> None:
        with session_scope() as db:
            store.remove(db, who, id_)

    remove(first)
    assert _until_it_ends(library, second) == [make.Made("ready", 4, 4)]  # it searches the same ones
    remove(second)
    assert [_count(PassagePart.user_id == who) for who in (ANN, sets.SHARED, BOB)] == [0, 3, 1]  # the file without an owner is in his
    remove(bobs, BOB)
    assert _count() == 0


def test_a_pipeline_that_is_changed_to_cut_otherwise_leaves_no_passages_behind(serve):
    library = serve()
    _add(library, *_pages(2))
    id_ = _save(SHORT)
    _until_it_ends(library, id_)
    with session_scope() as db:
        store.change(db, ANN, id_, 1, pipeline=upgrade(LONGER))
    assert _count() == 0 and _until_it_ends(library, id_)[-1].state == "ready"


def test_deleting_a_file_takes_its_parts_from_every_set_in_one_statement(serve):
    library = serve()
    gone, stays = _add(library, *_pages(2)), _add(library, *_pages(2, first=50), name="b.txt")
    for cut in (SHORT, LONGER):
        _until_it_ends(library, _save(cut))
    seen: List[str] = []
    event.listen(get_engine(), "before_cursor_execute", lambda conn, cursor, sql, *rest: seen.append(sql))
    with session_scope() as db:
        sets.forget_files(db, [gone])
    assert [sql.split()[0] for sql in seen] == ["DELETE"]
    assert _count(PassagePart.document == stand_in(gone)) == 0 < _count(PassagePart.document == stand_in(stays))


def test_a_deleted_file_is_not_searched_for_a_moment_longer_and_goes_out_of_memory(serve):
    """Even while its rows are there still: a set goes by the files of the library."""
    library = serve()
    gone, stays = _add(library, *_pages(2)), _add(library, *_pages(2, first=50), name="b.txt")
    for cut in (SHORT, LONGER):
        _until_it_ends(library, _save(cut))
        assert set(_set(library, cut).documents) == {gone, stays}
    library.delete_documents([gone])
    after = _set(library, SHORT)
    assert set(after.documents) == {stays} and after.missing == frozenset()
    held = sets.sets_of(library)._held
    assert all(gone not in one.documents for one in held.values()) and len(held) == 1  # the other set went with it
    _until_it_ends(library, _save(SHORT))
    of_the_set = PassagePart.set_key == upgrade(SHORT).set_key()
    assert _count(PassagePart.document == stand_in(gone), of_the_set) == 0  # and so do rows that stayed


@pytest.mark.parametrize("what", ["the file", "the pipeline", "the account"])
@pytest.mark.parametrize("when", ["while it is cut", "while its vectors are made"])
def test_what_is_deleted_while_it_is_being_made_leaves_nothing(serve, parts, monkeypatch, what, when):
    library = serve()
    doc_id = _add(library, *_pages(3))
    id_ = _save(SHORT)
    deleted: List[bool] = []

    def delete_it() -> None:
        if deleted:
            return
        deleted.append(True)
        if what == "the file":  # as the library does it, and then the hook that the package `texts` puts behind it
            other = library_alone(monkeypatch)
            other.delete_documents([doc_id])
            with session_scope() as db:
                sets.forget_files(db, [doc_id])
        with session_scope() as db:
            if what == "the pipeline":
                store.remove(db, ANN, id_)
            elif what == "the account":
                service.delete_account(db, ANN)

    path = registry.VECTORISE.path if when == "while its vectors are made" else registry.CUT_UP.path
    part = parts.paths()[path]

    def with_a_deletion(*args: Any) -> Any:
        delete_it()
        return part(*args)

    put_in_place(monkeypatch, path, with_a_deletion)
    try:
        make.make(library, ANN, id_)
    except (Refused, service.AuthError):
        pass
    assert deleted and _count(PassagePart.document != "") == 0
    assert _count() == (1 if what == "the file" else 0)  # that she has the set at all


def test_a_set_that_was_not_searched_for_so_many_days_goes_and_one_that_was_stays(serve, monkeypatch):
    library = serve(UNUSED_DAYS=30)
    _add(library, *_pages(2))
    for cut in (SHORT, LONGER):
        _until_it_ends(library, _save(cut))
    now = sets.now()
    monkeypatch.setattr(sets, "now", lambda: now + 20 * sets.DAY_S)
    run.search(library, upgrade(SHORT), "w0000001", viewer=ANN, desk=ListDesk())
    monkeypatch.setattr(sets, "now", lambda: now + 31 * sets.DAY_S)
    with session_scope() as db:
        assert sets.sweep(db, 30) > 0
    assert _count(PassagePart.set_key == upgrade(LONGER).set_key()) == 0
    assert len(_set(library, SHORT)) == 2


def test_that_a_set_is_in_use_is_written_once_a_day_at_most(serve, monkeypatch):
    library = serve()
    _add(library, *_pages(2))
    _until_it_ends(library, _save(SHORT))
    seen: List[str] = []
    event.listen(get_engine(), "before_cursor_execute", lambda conn, cursor, sql, *rest: seen.append(sql.split()[0]))
    now = sets.now()
    for hours, writes in ((1, 0), (23, 0), (25, 1), (26, 1), (50, 2)):
        monkeypatch.setattr(sets, "now", lambda hours=hours: now + hours * 3600)
        run.search(library, upgrade(SHORT), "w0000001", viewer=ANN, desk=ListDesk())
        assert seen.count("UPDATE") == writes, hours


def test_the_sweep_takes_what_belongs_to_nobody_and_nothing_else(serve):
    library = serve()
    for who in (ANN, BOB, None):
        _add(library, *_pages(2), who=who)
    for who in (ANN, BOB):
        _until_it_ends(library, _save(SHORT, who), who)
    before = _count()
    with session_scope() as db:
        assert sets.sweep(db, 30) == 0
        # As a version from before there were sets deletes an account: it knows nothing of them.
        db.execute(User.__table__.delete().where(User.id == BOB))  # type: ignore[attr-defined]
    with session_scope() as db:
        db.execute(SavedPipeline.__table__.delete().where(SavedPipeline.user_id == BOB))  # type: ignore[attr-defined]
        assert sets.sweep(db, None) > 0
    assert _count(PassagePart.user_id == BOB) == 0 < _count(PassagePart.user_id == ANN) and _count() < before
    assert _count(PassagePart.user_id == sets.SHARED) > 0  # Ann's pipeline searches those too


# --------------------------------------------------------------------------- #
# In memory, and beforehand
# --------------------------------------------------------------------------- #


def test_only_so_much_is_kept_in_memory_and_the_least_used_goes_first(serve, monkeypatch):
    library = serve(MEMORY_MB=1)
    _add(library, *_pages(2))
    cuts = [SHORT, LONGER, {"cutting": {"by": "length", "size": 400, "overlap": 0}}]
    for cut in cuts:
        _until_it_ends(library, _save(cut))
    held = sets.sets_of(library)
    monkeypatch.setattr(sets, "_size_of", lambda passages: 400 * 1024)  # two of them fit
    for cut in (*cuts[:2], cuts[0], cuts[2]):
        _set(library, cut)
    assert [key[1] for key in held._held] == [upgrade(cut).set_key() for cut in (cuts[0], cuts[2])]
    monkeypatch.setattr(sets, "_size_of", lambda passages: 9 * 1024 * 1024)
    assert _set(library, cuts[1]) is _set(library, cuts[1])  # one that is larger than all the room is kept, but alone
    assert len(held._held) == 1


def test_a_file_that_is_added_is_read_alone_and_the_rest_is_not_read_again(serve):
    library = serve()
    _add(library, *_pages(2))
    id_ = _save(SHORT)
    _until_it_ends(library, id_)
    first = _set(library, SHORT)
    _add(library, *_pages(2, first=50), name="b.txt")
    _until_it_ends(library, id_)
    read: List[Any] = []
    event.listen(get_engine(), "before_cursor_execute", lambda conn, cursor, sql, values, *rest: read.append((sql, values)))
    assert len(_set(library, SHORT)) == 2 + len(first) and len(_set(library, SHORT)) == 4
    bodies = [values for sql, values in read if "body" in sql]
    assert len(bodies) == 1


def test_checking_says_what_it_would_cost_and_stores_nothing(serve, parts):
    library = serve(PASSAGES_PER_SET=2000)
    _add(library, *_pages(2, passages=50))
    checked = make.check(library, ANN, upgrade(SHORT))
    assert (checked.set, checked.passages, checked.problems) == ("to_make", 100, [])
    assert checked.seconds == pytest.approx(100 * 197 / 500 * 0.085, abs=0.1)  # at 85 seconds for 1,000 of 500 characters
    assert _count() == 0 and parts.made == []
    about = make.check(library, ANN, upgrade(BY_MEANING))
    assert about.passages > 0 and about.seconds > checked.seconds and parts.made == []
    assert make.check(library, ANN, upgrade({"sent": {"count": 9}})) == make.Checked([], "library", len(library._library.records), 0.0)
    id_ = _save(SHORT)
    some = make.make(library, ANN, id_)
    half = make.check(library, ANN, upgrade(SHORT))
    assert half.set == "to_make" and half.seconds == pytest.approx(checked.seconds * (100 - some.made) / 100, abs=0.1)
    _until_it_ends(library, id_)
    assert make.check(library, ANN, upgrade(SHORT)) == make.Checked([], "ready", 100, 0.0)


def test_checking_names_what_is_wrong_with_the_field(serve, monkeypatch):
    library = serve(PASSAGES_PER_SET=2000)

    def told(pipeline: Dict[str, Any], who: str = ANN) -> Dict[str, str]:
        return {problem.field: problem.message for problem in make.check(library, who, upgrade(pipeline)).problems}

    by_headings = {"cutting": {"by": "headings"}}
    assert told(by_headings) == {}  # there are no files yet to have any
    for n in range(4):
        _add(library, *_pages(2, first=10 * n, passages=300), name=f"{n}.txt")
    assert told(by_headings)["cutting.by"] == (
        "This pipeline cuts by headings, and none of your 4 files has any. Choose another way of cutting."
    )
    assert told(SHORT) == {"cutting.size": (
        "This way of cutting makes 2,400 passages of your files, and a trial can hold 2,000. Choose larger passages, or fewer files."
    )}
    assert told({"vectors": {"model": "e5-large"}}, BOB) == {
        "vectors.model": "This site does not have it. A copy on your own computer does."}
    assert told({"answer": {"strict": False}}, BOB) == {"answer.strict": "This choice is not there yet."}
    with pytest.raises(Refused, match="none of your 4 files has any"):
        make.make(library, ANN, _save(by_headings))


def test_sizes_that_do_not_go_together_are_named_each_with_its_setting(serve):
    """Also where there is no file to cut yet, and by every way in: a check, making the passages and a search."""
    library = serve()
    for cutting, field, message in (
        ({"size": 200, "overlap": 101}, "cutting.overlap",
         "Choose an overlap from 0 to 100 characters. It can be at most half of the passage size."),
        ({"size": 1200, "large": {"size": 1000}}, "cutting.large.size",
         "The large pieces have to be larger than the passages inside them, which have up to 1,200 characters. "
         "Choose larger pieces, or smaller passages."),
    ):
        pipeline = {"cutting": cutting}
        assert make.check(library, ANN, upgrade(pipeline)).problems == [Problem(field, message)]
        for asked in (
            lambda id_: make.make(library, ANN, id_),
            lambda _: run.search(library, upgrade(pipeline), "w0000001", viewer=ANN, desk=ListDesk()),
        ):
            with pytest.raises(Refused) as refused:
                asked(_save(pipeline))
            assert (refused.value.message, refused.value.details) == (message, {"field": field})
    # A cut by meaning reads no overlap, so none is too large for it.
    by_meaning = {"cutting": {"by": "meaning", "size": 200, "overlap": 500}}
    assert make.check(library, ANN, upgrade(by_meaning)).problems == []


def test_the_text_of_a_file_is_asked_for_by_whoever_the_passages_are_for(serve, monkeypatch):
    library = serve()
    mine, shared, bobs = _add(library, *_pages(1)), _add(library, *_pages(1, first=5), who=None), _add(library, *_pages(1, first=9), who=BOB)
    asked: List[Any] = []

    def told(library: Any, doc_id: str, cleaning: Any, *, viewer: Any) -> Any:
        asked.append((viewer, doc_id))
        return segments_of(library, doc_id, cleaning, viewer=viewer)

    put_in_place(monkeypatch, registry.SEGMENTS_OF.path, told)
    make.check(library, ANN, upgrade(SHORT))
    _until_it_ends(library, _save(SHORT))
    run.search(library, upgrade({}), "w0000001", viewer=ANN, desk=ListDesk())  # the library as a set, for the places
    assert set(asked) == {(ANN, mine), (ANN, shared)} and len(asked) == 6
    assert segments_of(library, bobs, None, viewer=ANN) is None is segments_of(library, "doc_never", None, viewer=ANN)  # type: ignore[arg-type]


def test_the_words_of_a_part_are_read_with_the_name_in_front_if_the_pipeline_says_so(serve, parts):
    library = serve()
    _add(library, *_pages(1), name="lease.txt")
    pipeline = {**SHORT, "vectors": {"in_front": ["name"]}}
    _until_it_ends(library, _save(pipeline))
    assert [text.partition("\n")[0] for text in parts.made] == ["lease.txt"]
    assert not _set(library, pipeline).texts[0].startswith("lease.txt")  # what is searched and sent is the passage


def test_a_set_says_which_model_made_its_vectors_and_the_question_goes_to_the_same_one(serve, monkeypatch):
    library = serve()
    _add(library, *_pages(2))
    asked: List[str] = []

    def vectorise(model: str) -> WordVectors:
        asked.append(model)
        return WordVectors(model)

    put_in_place(monkeypatch, registry.VECTORISE.path, vectorise)
    pipeline = {"vectors": {"model": "bge-small-en-v1.5"}}  # all else as the library is cut
    assert _until_it_ends(library, _save(pipeline))[-1].state == "ready"
    assert _set(library, pipeline).model == "bge-small-en-v1.5"
    outcome = run.search(library, upgrade(pipeline), "w0000001", viewer=ANN, desk=ListDesk())
    assert outcome.results and set(asked) == {"bge-small-en-v1.5"}


def test_stand_ins_are_those_that_the_other_packages_write(serve):
    serve()
    assert sets.stand_ins(["doc_1", "doc_2"]) == {"doc_1": stand_in("doc_1"), "doc_2": stand_in("doc_2")}


def test_rows_that_do_not_open_are_not_searched_and_are_made_anew(serve, parts, monkeypatch):
    """After another key was set, the stand-ins are others too: the old rows belong to no file, and go."""
    library = serve()
    _add(library, *_pages(2))
    id_ = _save(SHORT)
    _until_it_ends(library, id_)
    with session_scope() as db:
        db.execute(update(PassagePart).where(PassagePart.n == 0).values(body=b"\x02rubbish"))
    fresh = library_alone(monkeypatch)
    assert len(_set(fresh, SHORT)) == 0 and len(_set(fresh, SHORT).missing) == 1


def test_on_ones_own_computer_it_goes_the_same_way(serve, parts, monkeypatch, tmp_path):
    """Files on the disk and accounts in SQLite: there is no version of the stored files to go by, and no bound."""
    for name, value in {"RAG_VECTOR_STORE__BACKEND": "faiss", "RAG_APP__PROJECT_ROOT": str(tmp_path / "home")}.items():
        monkeypatch.setenv(name, value)
    library = serve(storage="local")
    assert library.corpus_version is None and not store.is_hosted(library)
    first, second = _add(library, *_pages(2, passages=6)), _add(library, *_pages(2, first=50, passages=6), name="b.txt")
    id_ = _save(SHORT)
    assert _until_it_ends(library, id_)[-1][:3] == ("ready", 24, 24)
    found = run.search(library, upgrade(SHORT), "w0000001", viewer=ANN, desk=ListDesk())
    assert "w0000001" in found.results[0]["text"] and found.results[0]["doc_id"] == first
    library.delete_documents([first])
    assert set(_set(library, SHORT).documents) == {second}
    assert _until_it_ends(library, id_)[-1][:3] == ("ready", 12, 12) and _count(PassagePart.document == stand_in(first)) == 0
    third = _add(library, *_pages(3, first=200), name="c.txt")

    def deleted_meanwhile(library: Any, doc_id: str, cleaning: Any, *, viewer: Any) -> Any:
        source = segments_of(library, doc_id, cleaning, viewer=viewer)
        library.delete_documents([doc_id])
        return source

    put_in_place(monkeypatch, registry.SEGMENTS_OF.path, deleted_meanwhile)
    make.make(library, ANN, id_)
    assert _count(PassagePart.document == stand_in(third), PassagePart.n >= 0) == 0


def test_a_server_without_a_library_yet_says_so(serve):
    library = serve()
    id_ = _save(SHORT)
    starting = SimpleNamespace(settings=library.settings)
    with pytest.raises(Refused) as refused:
        make.make(starting, ANN, id_)
    assert refused.value.status == 503
    assert make.check(starting, ANN, upgrade({})).passages == 0
