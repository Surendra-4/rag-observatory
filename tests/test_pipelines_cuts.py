"""The ways of cutting a text into passages (src/pipelines/cutting), and the route that shows a cut before anything is made.

What must hold for every way stands first, and is held against the same texts: no character is lost, every passage is
where it says it is, and none is longer than was asked for. The measuring of pipelines rests on that. Postgres with
``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import random
import unicodedata
from hashlib import sha256
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Callable, Dict, Iterator, List, Optional, Sequence, Tuple

import numpy as np
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import select

from src import spent
from src.api import ratelimit
from src.api.app import create_app
from src.api.routes import cut as route
from src.chunker import TextChunker
from src.config import PROJECT_ROOT, reset_settings_cache
from src.db.models import Base
from src.db.session import get_engine, reset_engine, session_scope
from src.loaders import default_registry
from src.loaders.base import Allowance
from src.pipelines import registry
from src.pipelines.contracts import Cuts, Edit, Heading, Piece, Refused, Segment, SourceFile, in_place, ink
from src.pipelines.cutting import cut_up
from src.pipelines.cutting.in_front import in_front
from src.pipelines.cutting.meaning import as_passages, most_vectors
from src.pipelines.cutting.text import ink_before
from src.pipelines.segments import _NO_PLACES, _headings, _Page, marks_in_markdown, of_a_text
from src.pipelines.spec import Cleaning, Cutting, LargePieces, Vectors
from src.providers import reset_secret_store
from tests.pipelines.standins import WordVectors, put_in_place
from tests.test_chunker import CJK, CLAUSES, CODE, TABLE
from tests.test_loaders_formats import _make_docx, _make_pdf, _make_sqlite, _make_xlsx

WAYS = ("length", "sentences", "breaks", "headings", "meaning")
WITH_OVERLAP = ("length", "sentences", "breaks", "headings")
SOURCES = PROJECT_ROOT / "frontend" / "src" / "content" / "example" / "sources"

LEASE = """The house stands at the corner.

# The lease

## Rent

The rent is 900 euros. It is due on the first day of each month.

## Repairs

### Small ones

Repairs up to 100 euros are paid by the tenant.

### Large ones

All others are paid by the landlord. He has 14 days for them.

#### In winter

The heating comes first.

# House rules

Quiet hours are from ten to seven.
"""
RENT = "The rent for the flat is due on the first of the month, and the rent is paid to the landlord's bank account."
CATS = "A cat sleeps most of the day, a cat hunts mice at night, and a cat washes all of its fur with its tongue."
STARS = "Stars burn hydrogen in their core, large stars burn faster, and all stars end when the hydrogen is gone."

TEXTS: Dict[str, str] = {
    "prose": " ".join(CLAUSES * 4),
    "headings": LEASE * 5,
    "a table": f"Members live here.\n\n{TABLE * 20}\n\nThat is all. Ask us.",
    "code": CODE,
    "windows line ends": LEASE.replace("\n", "\r\n") * 3,
    "chinese": "你好世界。这是测试！第三句吗？最后一句。" * 40,
    "chinese without a full stop": CJK,
    "arabic": "هذه جملة عربية. وهذه جملة أخرى. " * 30,
    "hindi": "यह एक किताब है। इसमें बहुत सी कहानियाँ हैं। " * 25,
    "accents of their own": unicodedata.normalize("NFD", "Der Müller aß Käse in Ångström. Élève à Paris où çà et là. ") * 15,
    "korean in parts": unicodedata.normalize("NFD", "한국어는 한국에서 쓰는 말이다. 서울은 수도이다. ") * 20,
    "one long word with accents": unicodedata.normalize("NFD", "éüñ") * 400,
    "emoji": "👩\u200d🚀 flies. 👍🏽 ok! " * 60,
    "many spaces": ("one" + " " * 300 + "two\n" + "\n" * 90 + "three. " + "\t" * 40) * 6,
    "one word": "0123456789" * 200,
    "short sentences": "a. " * 700,
    "nuls": "The \x00 rent is due\x00. " * 60,
    "a character that becomes two": "\u0958\u0915 " * 300,
    "one sentence": "Rent is due.",
}


def headings_in(text: str) -> Tuple[Heading, ...]:
    """As a segment that holds all of a Markdown text has them (src/pipelines/segments.py)."""
    return tuple(_headings(_Page(text, marks_in_markdown(text), _NO_PLACES)))


def _segment(text: str, **more: Any) -> Segment:
    return Segment(**{"doc_id": "doc", "page": None, "text": text, "start": 0, "headings": (), "kind": "", "inside": headings_in(text), **more})


def _any_vectors(texts: Sequence[str], *, of: str = "passage") -> np.ndarray:
    """For what does not depend on where a cut by meaning falls."""
    return np.array([list(sha256(text.encode("utf-8")).digest()) for text in texts], dtype=np.float32)


def _cut(text: str, by: str = "sentences", vectorise: Any = _any_vectors, **how: Any) -> List[Piece]:
    return cut_up(_segment(text), Cutting(by=by, **how), vectorise).pieces


def _texts(text: str, by: str, **how: Any) -> List[str]:
    return [piece.text for piece in _cut(text, by, **how)]


# --------------------------------------------------------------------------- #
# What holds for every way
# --------------------------------------------------------------------------- #


TWO = "\u0958"  # one character, and in NFC, where ink is counted, two


def _held(text: str, pieces: List[Piece], size: int, overlap: int) -> None:
    whole, end = ink(text), 0
    for piece in pieces:
        assert piece.text and piece.text == piece.text.strip() and "\x00" not in piece.text
        assert piece.start <= end < piece.end, "nothing between two passages, and none that adds nothing"
        assert end - piece.start <= overlap * (2 if TWO in text else 1)
        assert ink(piece.text) == whole[piece.start:piece.end]
        assert len(piece.text) <= size
        end = piece.end
    assert end == len(whole)


@pytest.mark.parametrize("name", TEXTS)
@pytest.mark.parametrize("by", WAYS)
def test_no_way_loses_a_character_or_misplaces_a_passage(by, name):
    text = TEXTS[name]
    for size, overlap in ((500, 50), (200, 100), (1000, 0), (2000, 334)):
        pieces = _cut(text, by, size=size, overlap=overlap)
        # Of a sentence that is longer than a passage, whole sentences keep what is repeated beside the size.
        longest = size + overlap + 1 if by == "sentences" else size
        _held(text, pieces, longest, 0 if by == "meaning" else overlap)
        assert by in ("headings", "meaning") or len(pieces) == 1 or len(text.strip()) > size, "it was cut and would have fitted"


def test_the_same_holds_for_texts_put_together_at_random():
    draw = random.Random(20261225)
    parts = ["a", "word", " ", "  ", "\n", "\n\n", ". ", "? ", "。", "e\u0301", "\u0301", "\u1112\u1161\u11ab", "हिन्", "# H\n", "\n## I\n\n",
             "\t", "\u00a0", "1 | 2\n", "\r\n", "👩\u200d🚀", "x" * 40, "\u0958", "\x00", "\n===\n"]
    for _ in range(60):
        text = "".join(draw.choices(parts, k=draw.choice([3, 40, 600])))
        for by in WAYS:
            size = draw.choice([200, 500])
            pieces = _cut(text, by, size=size, overlap=60)
            if by == "sentences":  # it may tear a letter apart: see below
                assert [piece.text for piece in pieces] == TextChunker(size, 60).cut(text)
                assert all(piece.start <= before < piece.end for before, piece in zip([0, *(piece.end for piece in pieces)], pieces))
                assert not pieces or pieces[-1].end == len(ink(text))
            else:
                _held(text, pieces, size, 0 if by == "meaning" else 60)


@pytest.mark.parametrize("by", WAYS)
def test_a_text_without_a_word_gives_no_passage(by):
    for text in ("", " \n\t ", "\x00", "\u00a0\n\n"):
        assert cut_up(_segment(text), Cutting(by=by), _any_vectors) == Cuts([], [])
        assert cut_up(_segment(text), Cutting(by=by, large=LargePieces()), _any_vectors) == Cuts([], [])


@pytest.mark.parametrize("by", WAYS)
def test_a_place_leads_to_the_file_also_where_cleaning_took_something_out(by):
    """The file has a page number after every tenth clause, and the segment has not. It begins at 1,000."""
    lines = [f"{clause} It is line {n} of the lease." for n, clause in enumerate(CLAUSES * 5)]
    file = cleaned = ""
    moved = []
    for n, line in enumerate(lines):
        file, cleaned = f"{file}{line} ", f"{cleaned}{line} "
        if n % 10 == 9:
            file += f"Page {n // 10} of 6. "
            moved.append((len(ink(cleaned)), 1000 + len(ink(file))))
    segment = _segment(cleaned, start=1000, moved=tuple(moved))
    pieces = cut_up(segment, Cutting(by=by, size=300, overlap=40), WordVectors()).pieces
    assert len(pieces) > 5
    for piece in pieces:
        placed = in_place(segment, piece)
        there = ink(file)[placed.start - 1000:placed.end - 1000]
        for n in range(6):
            there = there.replace(f"Page{n}of6.", "")
        assert there == ink(piece.text) and not there.endswith("of6.")


@pytest.mark.parametrize("by", WITH_OVERLAP)
def test_an_overlap_of_more_than_half_a_passage_is_refused_with_what_would_do(by):
    with pytest.raises(Refused) as refused:
        _cut(TEXTS["prose"], by, size=300, overlap=151)
    assert refused.value.message == "Choose an overlap from 0 to 150 characters. It can be at most half of the passage size."
    assert (refused.value.status, refused.value.details) == (422, {"field": "cutting.overlap", "most": 150})
    assert _cut(TEXTS["prose"], by, size=300, overlap=150)


def test_only_a_cut_by_meaning_asks_for_vectors():
    for by in WAYS:
        vectorise = WordVectors()
        _cut(TEXTS["prose"], by, vectorise)
        assert bool(vectorise.made) is (by == "meaning")


def test_a_place_between_a_letter_and_its_accent_is_behind_both():
    assert ink_before("ab c") == ([0, 1, 2, 2, 3], set())
    assert ink_before("e\u0301 x") == ([0, 1, 1, 1, 2], {1})  # one character in NFC
    assert ink_before("x\u0301y") == ([0, 1, 2, 3], {1})  # there is none for these two
    assert ink_before("\u0958a") == ([0, 2, 3], set())  # NFC writes it as two
    assert ink_before("\u1112\u1161\u11ab.") == ([0, 1, 1, 1, 2], {1, 2})
    for text in TEXTS.values():
        text = text.replace("\x00", "")
        before = ink_before(text)[0]
        assert before[-1] == len(ink(text)) and before == sorted(before)


@pytest.mark.parametrize("name, text", [
    ("accents", "e" + "\u0301\u0316" * 30_000), ("spaces", "a" * 300 + " " * 60_000 + "b" * 300), ("empty lines", "a.\n" + "\n \n" * 20_000 + "b"),
    ("letters", "字" * 60_000), ("headings", "# A\n" * 15_000), ("lines", "\n".join("x" for _ in range(30_000))),
])
@pytest.mark.parametrize("by", WAYS)
def test_texts_made_to_take_long_come_back(by, name, text):
    """They would not if the time grew with the square of the length: each has 60,000 characters or so."""
    cuts = cut_up(_segment(text), Cutting(by=by, size=200, overlap=100, large=LargePieces()), _any_vectors)
    assert cuts.pieces[-1].end == ink_before(text)[0][-1]


# --------------------------------------------------------------------------- #
# Whole sentences: what the site does today
# --------------------------------------------------------------------------- #


@pytest.fixture(scope="module")
def pages(tmp_path_factory) -> Dict[str, List[str]]:
    """Every kind of file the suite makes, and the files that are checked in, as the loaders read them."""
    folder: Path = tmp_path_factory.mktemp("files")
    prose = " ".join(CLAUSES * 3)
    (folder / "a.csv").write_text("animal,home\n" + "\n".join(f"mole {n},tunnel {n}" for n in range(200)), encoding="utf-8")
    (folder / "a.json").write_text('{"otters": ["' + '", "'.join(CLAUSES * 2) + '"], "ä": 1}', encoding="utf-8")
    (folder / "a.md").write_text(LEASE * 4, encoding="utf-8")
    (folder / "a.txt").write_text("\n\n".join(TEXTS.values()), encoding="utf-8")
    _make_pdf(folder / "a.pdf", [prose, "", "Eagles live in the mountains."])
    _make_docx(folder / "a.docx", ["Whales live in the sea.", *CLAUSES * 3])
    _make_xlsx(folder / "a.xlsx", {"One": [["animal", n] for n in range(150)], "Two": [["home"], ["trees"]]})
    _make_sqlite(folder / "a.db", {"animals": [(f"bee {n}", "hive") for n in range(150)]})
    checked_in = [*SOURCES.iterdir(), *(PROJECT_ROOT / name for name in ("README.md", "docs/ARCHITECTURE.md", "DEPLOYMENT.md"))]
    return {path.name: [page.text for page in default_registry().find(path).read(path, Allowance()).pages] for path in [*sorted(folder.iterdir()), *checked_in]}


def test_whole_sentences_are_the_passages_of_the_chunker_byte_for_byte(pages):
    assert {Path(name).suffix for name in pages} >= {".csv", ".json", ".md", ".txt", ".pdf", ".docx", ".xlsx", ".db"}
    default = Cutting()
    assert (default.by, default.size, default.overlap, default.large) == ("sentences", 500, 50, None)
    for name, texts in {**pages, **{name: [text] for name, text in TEXTS.items()}}.items():
        for text in texts:
            cuts = cut_up(_segment(text), default, WordVectors())
            assert [piece.text for piece in cuts.pieces] == TextChunker(500, 50).cut(text), name
            assert cuts.pieces == [] or cuts.pieces[-1].end == len(ink(text)), name
    assert sum(len(TextChunker(500, 50).cut(text)) for texts in pages.values() for text in texts) > 400


@pytest.mark.parametrize("size, overlap", [(200, 0), (200, 100), (1000, 100), (2000, 500)])
def test_and_so_they_are_with_other_sizes(size, overlap, pages):
    for text in [*TEXTS.values(), *(text for texts in pages.values() for text in texts)]:
        assert _texts(text, "sentences", size=size, overlap=overlap) == TextChunker(size, overlap).cut(text)


def test_a_letter_that_the_chunker_tears_apart_belongs_to_the_passage_that_has_its_beginning():
    text = unicodedata.normalize("NFD", "é" * 300)  # an e and an accent each, in one long word
    first, second, *_ = _cut(text, "sentences", size=201, overlap=0)
    assert (first.text[-1], second.text[0]) == ("e", "\u0301")
    assert (first.start, first.end, second.start) == (0, 101, 101)


def test_a_sentence_longer_than_a_passage_is_cut_between_lines_then_words_then_anywhere():
    rows = "\n".join(f"row {n} with some words in it" for n in range(30))
    lines = {line for text in _texts(rows, "sentences", size=200, overlap=0) for line in text.split("\n")}
    assert lines == set(rows.split("\n"))
    words = " ".join(f"word{n}" for n in range(100))
    assert {word for text in _texts(words, "sentences", size=200, overlap=0) for word in text.split()} == set(words.split())
    assert [len(text) for text in _texts("x" * 450, "sentences", size=200, overlap=0)] == [200, 200, 50]


# --------------------------------------------------------------------------- #
# By length, and at the largest break
# --------------------------------------------------------------------------- #


def test_by_length_every_passage_has_the_size_and_repeats_the_overlap():
    text = "0123456789" * 100
    pieces = _cut(text, "length", size=300, overlap=60)
    assert [(piece.start, piece.end) for piece in pieces] == [(0, 300), (240, 540), (480, 780), (720, 1000)]
    assert all(piece.text == text[piece.start:piece.end] for piece in pieces)
    assert _texts(" ".join(CLAUSES), "length", size=200, overlap=0)[0] == " ".join(CLAUSES)[:200].strip()  # in the middle of a word


def test_by_length_no_letter_loses_its_accent():
    text = unicodedata.normalize("NFD", "é" * 500)
    for by in ("length", "breaks"):
        pieces = _cut(text, by, size=201, overlap=51)
        assert len(pieces) > 4 and all(not unicodedata.combining(piece.text[0]) for piece in pieces)
        assert all(ink(piece.text) == "é" * (piece.end - piece.start) for piece in pieces)


def test_at_the_largest_break_paragraphs_come_first_then_lines_then_words():
    long = "\n".join(f"line {n} of the long one, with some words in it" for n in range(8))
    text = f"First paragraph, a short one.\n\nSecond one, short too.\n\n{long}\n\n{'word ' * 60}\n\n{'x' * 450}"
    first, *lines, words, more_words, x, y, z = _texts(text, "breaks", size=200, overlap=0)
    assert first == "First paragraph, a short one.\n\nSecond one, short too."
    assert "\n".join(lines) == long and all(len(text) > 100 for text in lines)
    assert (words + " " + more_words).split() == ["word"] * 60 and len(words) == 199
    assert [len(x), len(y), len(z)] == [199, 200, 51]  # a break stays with what comes after it, and counts


def test_at_the_largest_break_whole_parts_are_repeated_as_far_as_the_overlap_goes():
    lines = [f"line {n:02} has 24 characters"[:24] for n in range(20)]
    pieces = _texts("\n".join(lines), "breaks", size=200, overlap=60)
    assert [text.split("\n") for text in pieces] == [lines[0:8], lines[6:14], lines[12:20]]


#: What RecursiveCharacterTextSplitter(chunk_size, chunk_overlap) of langchain-text-splitters 1.2.0 gives for these texts: how
#: many passages, and the beginning of the SHA-256 of all of them with a NUL between two. Made on 25 December 2026.
OF_LANGCHAIN: Dict[Tuple[str, int, int], Tuple[int, str]] = {
    ("prose", 500, 50): (7, "3ed6d20c8e2ad2dd"),
    ("prose", 200, 100): (29, "d31f16ae00003048"),
    ("headings", 500, 50): (4, "d2b7238f266d181b"),
    ("headings", 200, 100): (19, "ae84849eec312394"),
    ("a table", 500, 50): (5, "fae88039358a3576"),
    ("a table", 200, 100): (15, "260bfa2487e82aed"),
    ("code", 500, 50): (5, "2ce9607e49d05c3b"),
    ("code", 200, 100): (20, "10a2446bd24e02eb"),
    ("many spaces", 500, 50): (7, "21dca5a7dfe090e7"),
    ("many spaces", 200, 100): (13, "6be9a5315e345a38"),
    ("chinese without a full stop", 500, 50): (3, "73b9f689c3e21f35"),
    ("chinese without a full stop", 200, 100): (11, "e8d70d1102c1f786"),
    ("one word", 500, 50): (5, "6afab40de732584d"),
    ("one word", 200, 100): (19, "d33b5bda52d1c2ae"),
    ("galileo-notes.md", 500, 50): (83, "14b8df92816b614a"),
    ("galileo-notes.md", 200, 100): (311, "3a6c47e7f65ca3d5"),
}



@pytest.mark.parametrize("name, size, overlap", OF_LANGCHAIN)
def test_at_the_largest_break_is_what_langchain_does(name, size, overlap):
    """A pipeline that is taken to LangChain has to find there what it finds here."""
    text = TEXTS[name] if name in TEXTS else (SOURCES / name).read_text(encoding="utf-8")
    texts = _texts(text, "breaks", size=size, overlap=overlap)
    assert (len(texts), sha256("\x00".join(texts).encode("utf-8")).hexdigest()[:16]) == OF_LANGCHAIN[name, size, overlap]


# --------------------------------------------------------------------------- #
# By headings
# --------------------------------------------------------------------------- #


def test_by_headings_a_section_is_a_passage_and_stands_under_its_headings():
    pieces = _cut(LEASE, "headings", size=1000, overlap=0)
    assert [(piece.headings, piece.text.split("\n")[0]) for piece in pieces] == [
        ((), "The house stands at the corner."),
        (("The lease", "Rent"), "# The lease"),  # with nothing of its own it goes with the next
        (("The lease", "Repairs", "Small ones"), "## Repairs"),
        (("The lease", "Repairs", "Large ones"), "### Large ones"),
        (("House rules",), "# House rules"),
    ]
    assert pieces[3].text.endswith("#### In winter\n\nThe heating comes first.")  # deeper than 3


@pytest.mark.parametrize("deepest, begins", [
    (1, ["The house", "# The lease", "# House rules"]),
    (2, ["The house", "# The lease", "## Repairs", "# House rules"]),
    (4, ["The house", "# The lease", "## Repairs", "### Large ones", "#### In winter", "# House rules"]),
])
def test_no_heading_below_the_deepest_begins_a_passage(deepest, begins):
    texts = _texts(LEASE, "headings", size=1000, overlap=0, deepest_heading=deepest)
    assert [text[:len(begin)] for text, begin in zip(texts, begins)] == begins and len(texts) == len(begins)


def test_a_long_section_is_cut_further_and_only_there_something_is_repeated():
    text = "# One\n\n" + "\n\n".join(CLAUSES) + "\n\n## Two\n\nShort.\n\n## Three\n\n" + " ".join(CLAUSES)
    pieces = _cut(text, "headings", size=300, overlap=80)
    under = [piece.headings for piece in pieces]
    assert under == sorted(under, key=[("One",), ("One", "Two"), ("One", "Three")].index) and under.count(("One",)) > 2
    for before, piece in zip(pieces, pieces[1:]):
        assert (piece.start < before.end) is (piece.headings == before.headings)


def test_a_heading_is_never_the_end_of_a_passage_while_what_it_is_the_heading_of_begins_the_next():
    draw = random.Random(3)
    for _ in range(150):
        text = "\n".join(draw.choices(
            ["# A chapter", "## A section", "### A part\n", "#### Deep", "Setext\n---", "", "Some words of a text.", " ".join(CLAUSES[:6]), "x" * 1200],
            weights=[1, 2, 2, 2, 1, 3, 4, 3, 1], k=30,
        ))
        titles = {"# A chapter", "## A section", "### A part", "#### Deep"}
        pieces = _cut(text, "headings", size=draw.choice([500, 1000]), overlap=draw.choice([0, 40]), deepest_heading=draw.randint(1, 6))
        assert not [piece.text for piece in pieces[:-1] if piece.text.split("\n")[-1] in titles], text


def test_headings_with_nothing_between_them_are_cut_all_the_same():
    """A list of contents, longer than a passage. The last ones, up to half a passage, stay with the text."""
    pieces = _cut("\n".join(f"## Heading number {n}" for n in range(60)) + "\n\nThe text.", "headings", size=200, overlap=0)
    assert max(len(piece.text) for piece in pieces) <= 200 and len(pieces) < 10
    assert all(line.startswith("## Heading number ") for piece in pieces[:-1] for line in piece.text.split("\n"))
    assert pieces[-1].text.endswith("\n## Heading number 58\n## Heading number 59\n\nThe text.") and pieces[-1].headings == ("Heading number 59",)


def test_a_segment_in_the_middle_of_a_file_goes_on_under_the_headings_before_it():
    segment = _segment("and so on.\n\n## Pets\n\nCats are allowed.", headings=("The lease", "Repairs"))
    for by in WAYS:
        pieces = cut_up(segment, Cutting(by=by, size=200, overlap=0), WordVectors()).pieces
        assert pieces[0].headings == ("The lease", "Repairs")
        assert pieces[-1].headings == ((("The lease", "Pets")) if by == "headings" else ("The lease", "Repairs"))


def test_a_page_without_a_heading_is_cut_as_one_long_section():
    """In a file with others that have some. That no segment has any is for the caller to see."""
    assert " ".join(_texts(TEXTS["prose"], "headings", size=300, overlap=0)) == TEXTS["prose"]


def test_a_long_section_is_cut_between_paragraphs_and_else_between_sentences_and_leaves_no_crumbs():
    clauses = [" ".join(CLAUSES[n:n + 6]) for n in (0, 3, 6)]  # three paragraphs of six sentences each, one longer than a passage
    text = "# One\n\n" + "\n\n".join([*clauses, "Short one.", "Another short one."])
    texts = _texts(text, "headings", size=300, overlap=0)
    assert all(text.endswith(".") and len(text) > 150 for text in texts)
    listed = "# A list\n\n" + "\n".join(f"{n}. thing number {n} that has to be done before the first of the month" for n in range(1, 30))
    assert all(line[0].isdigit() and len(line) > 20 for text in _texts(listed, "headings", size=300, overlap=0)[1:] for line in text.split("\n"))
    fits = "# One\n\n" + "\n\n".join(CLAUSES[n] + " " + CLAUSES[n + 1] for n in range(8))
    assert "\n\n".join(_texts(fits, "headings", size=300, overlap=0)) == fits  # no paragraph that fits is cut


@pytest.mark.parametrize("by", ["length", "sentences", "breaks", "meaning"])
def test_every_way_says_which_headings_a_passage_stands_under(by):
    """Where its own text begins, and not what it repeats of the passage before."""
    sections = [f"## Part {n}\n\n" + " ".join(f"{clause} Part {n}." for clause in CLAUSES[:9]) for n in range(3)]
    text = "# All\n\n" + "\n\n".join(sections)
    pieces = _cut(text, by, size=300, overlap=100)
    assert {piece.headings for piece in pieces} == {("All", "Part 0"), ("All", "Part 1"), ("All", "Part 2")}
    before = 0
    for piece in pieces:
        own = ink(text)[before:piece.end]
        named = [n for n in range(3) if f"##Part{n}" in own]
        assert not own.startswith("##Part") or piece.headings == ("All", f"Part {named[0]}")
        before = piece.end


def test_headings_in_markdown():
    text = (
        "Title\n=====\n\n# One #\n   ## Two  \n#hashtag\n####### seven\n\n```python\n# no heading\n```\n\n~~~\n## none\n```\n~~~\n### Three\r\n"
        "\nUnder\n---\n\n- a list\n---\n\n| a | table |\n---\n\nTwo lines\nof words\n---\n\n    # code\n\n---\ntitle: x\n---\n#\n# C#\n"
    )
    found = headings_in(text)
    assert [(level, title) for _, level, title in found] == [(1, "Title"), (1, "One"), (2, "Two"), (3, "Three"), (2, "Under"), (2, "of words"), (2, "title: x"), (1, "C#")]
    assert all(text[at:].lstrip(" #").startswith(title) for at, _, title in found)
    assert all(at == 0 or text[at - 1] == "\n" for at, _, _ in found)
    [long] = headings_in("# " + "word " * 150)
    assert len(long.title) == 255


# --------------------------------------------------------------------------- #
# By meaning
# --------------------------------------------------------------------------- #


def test_by_meaning_a_cut_is_made_where_the_subject_changes():
    text = " ".join([RENT] * 4 + [CATS] * 4 + [STARS] * 4)
    assert _texts(text, "meaning", vectorise=WordVectors(), size=1000, jump=80) == [" ".join([subject] * 4) for subject in (RENT, CATS, STARS)]


def test_a_higher_jump_makes_fewer_cuts():
    draw = random.Random(5)
    subjects = [f"{a} and {b} are what this sentence number {n} is about, and it says of {a} that it is not {b}, as far as anybody knows."
                for n, (a, b) in enumerate(draw.sample([(a, b) for a in "ABCDEFGH" for b in "ABCDEFGH"], 16))]
    counts = [len(_cut(" ".join(subjects), "meaning", WordVectors(), size=2000, jump=jump)) for jump in (80, 90, 99)]
    assert counts == sorted(counts, reverse=True) and counts[0] > counts[-1]


def test_what_is_longer_than_a_passage_is_cut_at_the_largest_change_in_it():
    text = " ".join([RENT] * 3 + [CATS] * 2 + [STARS] * 3)
    pieces = _texts(text, "meaning", vectorise=WordVectors(), size=400, jump=99)
    assert pieces == [" ".join([RENT] * 3), " ".join([CATS] * 2), " ".join([STARS] * 3)]
    assert _texts("word " * 300, "meaning", size=400)[0].split() == ["word"] * 80  # one sentence, at its breaks


def test_no_change_of_subject_makes_a_passage_shorter_than_the_shortest():
    text = " ".join([RENT] * 4 + [CATS] + [STARS] * 4)
    assert min(len(piece) for piece in _texts(text, "meaning", vectorise=WordVectors(), size=1000, jump=80)) >= 200


@pytest.mark.parametrize("name", TEXTS)
def test_it_never_asks_for_more_vectors_than_its_bound(name):
    for size in (200, 500, 2000):
        calls: List[List[str]] = []

        def vectorise(texts, of="passage"):
            assert of == "passage"
            calls.append(list(texts))
            return _any_vectors(texts)

        _cut(TEXTS[name], "meaning", vectorise, size=size)
        assert len(calls) <= 1 and sum(map(len, calls)) <= most_vectors(len(TEXTS[name]))
        for texts in calls:
            assert all(text == text.strip() != "" for text in texts) and sum(map(len, texts)) <= len(TEXTS[name])  # each read once
    assert most_vectors(20_000) == 201


def test_a_heading_goes_with_what_follows_it_and_a_short_sentence_with_its_paragraph():
    made = WordVectors()
    _cut(f"{RENT} He left.\n\n## Cats\n\n{CATS} {CATS}\n\n{STARS}", "meaning", made, size=300)
    assert made.made == [f"{RENT} He left.", f"## Cats\n\n{CATS}", CATS, STARS]


# --------------------------------------------------------------------------- #
# Large pieces
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("name", TEXTS)
@pytest.mark.parametrize("by", WAYS)
def test_every_small_passage_knows_the_large_one_it_stands_in_and_these_cover_the_text(by, name):
    text = TEXTS[name]
    cutting = Cutting(by=by, size=200, overlap=40, large=LargePieces(size=1000))
    pieces, larges = cut_up(_segment(text), cutting, _any_vectors)
    assert [piece._replace(large=None) for piece in pieces] == _cut(text, by, size=200, overlap=40)  # searched as without them
    _held(text, larges, 1000, 40)
    assert [piece.large for piece in pieces] == sorted(piece.large for piece in pieces)
    assert {piece.large for piece in pieces} == set(range(len(larges)))
    for piece in pieces:
        large = larges[piece.large]
        assert large.start <= piece.start and piece.end <= large.end and large.large is None
        assert ink(piece.text) in ink(large.text)
    # As full as they can be: the first passage of the next one had no room.
    for large, after in zip(larges, larges[1:]):
        first = next(piece for piece in pieces if larges[piece.large] is after)
        assert len(" ".join([large.text, first.text])) > 1000 - 40 or name == "many spaces"


def test_a_large_piece_reads_as_the_file_does():
    [large] = cut_up(_segment(LEASE), Cutting(size=200, large=LargePieces()), WordVectors()).larges
    assert large == Piece(LEASE.strip(), 0, len(ink(LEASE)), ())


def test_when_they_are_swapped_changes_nothing_in_the_cut():
    """It is settled once they are found (Pipeline.files_side): a set of passages is the same for both."""
    text = TEXTS["headings"]
    always, most = (cut_up(_segment(text), Cutting(size=300, large=LargePieces(swap=swap)), WordVectors()) for swap in ("always", "most"))
    assert always == most and len(always.larges) > 1
    # What "most" needs to know: how many of its passages a large piece has.
    assert sum(piece.large == 0 for piece in always.pieces) > 2


def test_large_pieces_take_no_vectors_of_their_own():
    without, with_them = WordVectors(), WordVectors()
    _cut(TEXTS["prose"], "meaning", without, size=300)
    _cut(TEXTS["prose"], "meaning", with_them, size=300, large=LargePieces())
    assert with_them.made == without.made


def test_large_pieces_that_are_not_larger_are_refused():
    with pytest.raises(Refused, match="which have up to 1,500 characters. Choose larger pieces, or smaller passages.") as refused:
        _cut(LEASE, "sentences", size=1500, large=LargePieces(size=1500))
    assert refused.value.details == {"field": "cutting.large.size", "more_than": 1500}


# --------------------------------------------------------------------------- #
# In front
# --------------------------------------------------------------------------- #

ENDS = Piece("It ends after two years.", 0, 20, ("The lease", "Term"))


@pytest.mark.parametrize("chosen, name, piece, read", [
    ([], "lease.pdf", ENDS, "It ends after two years."),
    (["name"], "lease.pdf", ENDS, "lease.pdf\nIt ends after two years."),
    (["heading"], "lease.pdf", ENDS, "The lease > Term\nIt ends after two years."),
    (["name", "heading"], "lease.pdf", ENDS, "lease.pdf\nThe lease > Term\nIt ends after two years."),
    (["heading", "name"], "lease.pdf", ENDS, "lease.pdf\nThe lease > Term\nIt ends after two years."),  # one set of passages for both
    (["name", "heading"], None, ENDS._replace(headings=()), "It ends after two years."),
    (["heading"], None, ENDS._replace(text="## Term\n\nIt ends."), "The lease\n## Term\n\nIt ends."),  # not twice
    (["heading"], None, ENDS._replace(text="# The lease\n\n## Term\n\nIt ends."), "# The lease\n\n## Term\n\nIt ends."),
    (["name"], "a\nname  in\ttwo lines", ENDS, "a name in two lines\nIt ends after two years."),
])
def test_what_stands_in_front_for_the_model(chosen, name, piece, read):
    assert in_front(piece, name, Vectors(in_front=chosen)) == read


def test_what_stands_in_front_leaves_the_model_room_for_the_passage():
    long = ENDS._replace(headings=("A" * 150, "B" * 60, "C" * 60))
    front, _, text = in_front(long, "n" * 300, Vectors(in_front=["name", "heading"])).rpartition("\n")
    assert text == ENDS.text and len(front) <= 201
    assert front == f"{'n' * 99}…\n{'C' * 60}"  # the lowest heading says most
    assert in_front(long, None, Vectors(in_front=["heading"])).startswith(f"{'B' * 60} > {'C' * 60}\n")


# --------------------------------------------------------------------------- #
# A pasted text
# --------------------------------------------------------------------------- #


def _putting_together(monkeypatch, **cleanings: Callable[[str], List[Edit]]) -> None:
    for name, edits in cleanings.items():
        put_in_place(monkeypatch, f"src.pipelines.cleaning.{name}:clean", lambda pages, cleaning, edits=edits: [edits(page) for page in pages])


def test_a_pasted_text_is_cleaned_as_chosen_and_its_places_stay_those_of_what_was_pasted(monkeypatch):
    def joined(page: str) -> List[Edit]:
        return [Edit(at, at + 2, "") for at in range(len(page)) if page.startswith("-\n", at)]

    def hidden(page: str) -> List[Edit]:
        at = page.find("ann@example.com")
        return [Edit(at, at + len("ann@example.com"), "[address]")]

    def named(page: str) -> List[Edit]:
        at = page.find("34")
        return [Edit(at, at, "age: ")]

    _putting_together(monkeypatch, tidy=joined, column_names=named, hide=hidden)
    pasted = "# Pets\n\nPeo-\nple write to ann@example.com to-\nday. Ann | 34 | Paris"
    [segment] = of_a_text(pasted, Cleaning(tidy=True, column_names=True, hide=["email"]))
    assert segment.text == "# Pets\n\nPeople write to [address] today. Ann | age: 34 | Paris"
    assert segment.inside == (Heading(0, 1, "Pets"),)

    def leads_to(words: str) -> str:
        start = ink(segment.text).index(ink(words))
        placed = in_place(segment, Piece(words, start, start + len(ink(words))))
        return ink(pasted)[placed.start:placed.end]

    for words, there in {
        "People": "Peo-ple", "write to": "writeto", "[address]": "ann@example.com", "to": "to", "today": "to-day", "day.": "day.",
        "34": "34", "age: 34": "34", "Ann |": "Ann|", "Paris": "Paris",
    }.items():
        assert leads_to(words) == there, words
    assert of_a_text(pasted, Cleaning()) == (Segment("", None, pasted, 0, (), "", (Heading(0, 1, "Pets"),)),)


# --------------------------------------------------------------------------- #
# The route
# --------------------------------------------------------------------------- #

API = "/api/v1"
WORD = "-".join(["made", "up", "word"])
Headers = Dict[str, str]


@pytest.fixture
def start(tmp_path, monkeypatch, database_url) -> Iterator[Callable[..., TestClient]]:
    clients: List[TestClient] = []

    def _start(library: bool = False, **env: str) -> TestClient:
        if library and not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists():
            pytest.skip("run scripts/fetch_models.py first")
        for name, value in {
            "DATABASE_URL": database_url, "RAG_STORAGE": "database", "RAG_EMBEDDER__ENGINE": "onnx", "RAG_AUTH__REQUIRED": "true",
            "RAG_AUTH__JWT_SECRET": "t" * 48, "RAG_SECRET_KEY": Fernet.generate_key().decode(), "RAG_APP__PROJECT_ROOT": str(tmp_path / "data"),
            "RAG_PIPELINES__ENABLED": "true", **env,
        }.items():
            monkeypatch.setenv(name, value)
        reset_settings_cache()
        reset_secret_store()
        clients.append(TestClient(create_app(init_pipeline=library)).__enter__())
        return clients[-1]

    reset_engine()
    yield _start
    for client in clients:
        client.__exit__(None, None, None)
    reset_settings_cache()
    reset_engine()
    reset_secret_store()


def _join(client: TestClient, name: str) -> Headers:
    r = client.post(f"{API}/auth/signup", json={"email": f"{name}@example.com", "password": WORD})
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _try(client: TestClient, who: Headers, **body: Any) -> Tuple[int, Dict[str, Any]]:
    r = client.post(f"{API}/pipelines/cut", headers=who, json=body)
    return r.status_code, {name: value for name, value in r.json().items() if name != "request_id"}


def _file_of(*segments: Segment, text: str = "read") -> SourceFile:
    return SourceFile("doc", "lease.md", {}, text, segments)  # type: ignore[arg-type]


def test_a_text_is_cut_as_the_preview_of_today_cuts_it(start):
    client = start()  # without a library: a text needs none
    who = _join(client, "ann")
    text = LEASE * 12
    status, body = _try(client, who, text=text)
    today = client.post(f"{API}/study/chunk-preview", headers=who, json={"text": text, "chunk_size": 500, "overlap": 50}).json()
    assert status == 200 and body["count"] == today["count"] > 5
    assert [{name: passage[name] for name in ("index", "text", "chars")} for passage in body["passages"]] == today["passages"]
    assert [(passage["start"], passage["end"]) for passage in body["passages"]] == [(p.start, p.end) for p in _cut(text)]
    assert (body["larges"], body["text"], body["beginning"]) == ([], None, None)
    assert {passage["page"] for passage in body["passages"]} == {passage["large"] for passage in body["passages"]} == {None}


def test_a_text_is_shown_with_its_headings_and_large_pieces(start):
    client = start()
    who = _join(client, "ann")
    _, body = _try(client, who, text=LEASE, cutting={"by": "headings", "size": 300, "overlap": 0, "large": {"size": 1000}})
    cuts = cut_up(_segment(LEASE), Cutting(by="headings", size=300, overlap=0, large=LargePieces(size=1000)), WordVectors())
    assert [passage["headings"] for passage in body["passages"]] == [list(piece.headings) for piece in cuts.pieces]
    assert [passage["large"] for passage in body["passages"]] == [0] * body["count"]
    [large] = body["larges"]
    assert (large["index"], large["text"], large["start"], large["end"], large["large"]) == (0, LEASE.strip(), 0, len(ink(LEASE)), None)


NOT_TRIED: List[Tuple[Dict[str, Any], str, Optional[str]]] = [
    ({}, "text_or_file", "Send a text or the id of one of your files, and not both."),
    ({"text": "x", "doc_id": "doc_1"}, "text_or_file", "Send a text or the id of one of your files, and not both."),
    ({"text": "a" * 200_001}, "text_too_long", "This text has 200,001 characters. A preview takes up to 200,000, so try a part of it."),
    ({"text": "a" * 20_001, "cutting": {"by": "meaning"}}, "text_too_long",
     "This text has 20,001 characters. To cut by meaning, a model reads every sentence first, so a preview takes up to 20,000. Try a part of it."),
    ({"text": "No heading at all.", "cutting": {"by": "headings"}}, "no_headings",
     "This text has no headings to cut by. A heading is a line that begins with one or more #, as in Markdown. "
     "Add some, or choose another way of cutting."),
    ({"text": "x", "cutting": {"size": 200, "overlap": 101}}, "overlap_too_large",
     "Choose an overlap from 0 to 100 characters. It can be at most half of the passage size."),
    ({"text": "x", "cutting": {"size": 199}}, "validation_error", None),
    ({"text": "x", "cutting": {"by": "magic"}}, "validation_error", None),
]


def test_what_cannot_be_tried_is_refused_before_it_is_cut_with_what_would_do(start, monkeypatch):
    client = start()
    who = _join(client, "ann")
    monkeypatch.setattr(route, "cut_up", lambda *_: pytest.fail("it was cut"))
    for body, code, says in NOT_TRIED:
        status, answer = _try(client, who, **body)
        assert (status, answer["code"]) == (422, code) and (says is None or answer["message"] == says)
        assert len(str(answer)) < 2000  # not the text again


@pytest.mark.parametrize("sentence", ["\x01" * 24 + ". ", "# " + "h" * 250 + "\nx\n"], ids=["six bytes a character", "headings with every passage"])
def test_the_longest_text_fits_in_one_answer(start, sentence):
    client = start()
    text = (sentence * 200_000)[:200_000]
    r = client.post(f"{API}/pipelines/cut", headers=_join(client, "ann"), json={
        "text": text, "cutting": {"by": "sentences", "size": 200, "overlap": 100, "large": {"size": 1000}},
    })
    body = r.json()
    assert r.status_code == 200 and len(r.content) < 4_500_000  # what a serverless host sends in one answer
    parts = of_a_text(text, Cleaning())  # as many segments as the same text would have as a file
    count = sum(len(cut_up(part, Cutting(size=200, overlap=100), _any_vectors).pieces) for part in parts)
    assert len(parts) >= 10 and body["count"] == count >= len(body["passages"]) > 900
    assert {passage["large"] for passage in body["passages"]} == {large["index"] for large in body["larges"]}


def test_someone_elses_file_answers_as_a_missing_one_does(start, monkeypatch):
    client = start(library=True)
    admin, ann, bob = (_join(client, name) for name in ("admin", "ann", "bob"))
    asked: List[str] = []

    def segments_of(library, doc_id, cleaning, *, viewer):
        asked.append(doc_id)
        assert library.document_passages(viewer, doc_id) is not None  # it is told who asks, and they may read it
        return _file_of(_segment("What stands in it."))

    put_in_place(monkeypatch, registry.SEGMENTS_OF.path, segments_of)
    ids = {}
    for name, who in (("anns", ann), ("bobs", bob)):
        r = client.post(f"{API}/ingest/text", headers=who, json={"documents": [f"The diary, {name}."]})
        assert r.status_code == 200, r.text
        [ids[name]] = {d["doc_id"] for d in client.get(f"{API}/documents", headers=who).json()["documents"]} - set(ids.values())
    client.app.state.pipeline.ingest_documents(["The diary, from before files had owners."])  # type: ignore[attr-defined]
    [ids["old"]] = {d["doc_id"] for d in client.get(f"{API}/documents", headers=admin).json()["documents"]}

    missing = _try(client, ann, doc_id="doc_0123456789abcdef")
    assert missing == (404, {"code": "not_found", "message": "No such document.", "details": None})
    assert _try(client, ann, doc_id=ids["bobs"]) == _try(client, admin, doc_id=ids["bobs"]) == missing
    for by in ("headings", "meaning"):  # nor does what else is wrong tell that it is there
        assert _try(client, ann, doc_id=ids["bobs"], cutting={"by": by}) == missing
    assert asked == []  # it was not even looked at
    assert client.post(f"{API}/pipelines/cut", json={"doc_id": ids["anns"]}).status_code == 401

    assert _try(client, ann, doc_id=ids["old"]) == _try(client, bob, doc_id=ids["old"]) == missing  # it is the admin's
    for who, name in ((ann, "anns"), (bob, "bobs"), (admin, "old")):
        status, body = _try(client, who, doc_id=ids[name])
        assert (status, body["passages"][0]["text"], body["text"]) == (200, "What stands in it.", "read")
    assert asked == [ids["anns"], ids["bobs"], ids["old"]]

    put_in_place(monkeypatch, registry.SEGMENTS_OF.path, lambda *_, viewer: None)  # deleted in this moment
    assert _try(client, ann, doc_id=ids["anns"]) == missing
    put_in_place(monkeypatch, registry.SEGMENTS_OF.path, None)
    assert _try(client, ann, doc_id=ids["anns"])[1]["code"] == "not_there_yet"
    assert _try(client, ann, doc_id=ids["bobs"]) == missing


@pytest.fixture
def one_file(monkeypatch) -> Callable[[Optional[SourceFile]], None]:
    """Whoever asks may read one file, which is what the test says it is."""
    monkeypatch.setattr(route, "_opened", lambda doc_id, library, user: ({}, []))
    monkeypatch.setattr(route, "get_pipeline", lambda request: SimpleNamespace())
    return lambda file: put_in_place(monkeypatch, registry.SEGMENTS_OF.path, lambda library, doc_id, cleaning, *, viewer: file)


def test_a_file_is_cut_segment_by_segment_and_shown_as_one(start, one_file):
    client = start()
    who = _join(client, "ann")
    prose = " ".join(CLAUSES)
    first = Segment("doc", 1, prose, 0, (), "pdf")
    second = Segment("doc", 2, prose, len(ink(prose)) + 7, ("Later",), "pdf")  # seven characters were taken out before it
    one_file(_file_of(first, second, text="put_together"))
    _, body = _try(client, who, doc_id="doc", cutting={"size": 200, "overlap": 0, "large": {"size": 1000}})
    each = len(_cut(prose, size=200, overlap=0))
    assert [passage["index"] for passage in body["passages"]] == list(range(2 * each)) and body["count"] == 2 * each
    assert [passage["page"] for passage in body["passages"]] == [1] * each + [2] * each
    assert [passage["large"] for passage in body["passages"]] == [0] * each + [1] * each
    assert [large["index"] for large in body["larges"]] == [0, 1]
    assert body["passages"][each]["start"] == body["larges"][1]["start"] == len(ink(prose)) + 7
    assert body["passages"][each]["headings"] == ["Later"] and body["text"] == "put_together"


def test_a_file_without_headings_is_not_cut_by_them(start, one_file):
    client = start()
    who = _join(client, "ann")
    for text, says in (
        ("read", "This pipeline cuts by headings, and this file has none. Choose another way of cutting."),
        ("put_together", "No headings were found in this file. It was added before the site kept its text, so headings may be missed. "
                         "Add it again to fix that, or choose another way of cutting."),
    ):
        one_file(_file_of(_segment("No heading."), _segment("Here neither."), text=text))
        assert _try(client, who, doc_id="doc", cutting={"by": "headings"}) == (
            422, {"code": "no_headings", "message": says, "details": {"field": "cutting.by"}},
        )
        one_file(_file_of(_segment("No heading."), _segment("# But here\n\nis one."), text=text))
        assert _try(client, who, doc_id="doc", cutting={"by": "headings"})[1]["count"] == 2


# ---- By meaning, which costs something ---- #


def _made_today() -> int:
    with session_scope() as db:
        return spent.of_today(db, spent.PASSAGES_MADE)


def test_by_meaning_takes_from_what_can_be_made_in_a_day_and_gives_back_what_came_to_nothing(start, monkeypatch):
    vectorise = WordVectors()
    models: List[str] = []
    put_in_place(monkeypatch, registry.VECTORISE.path, lambda model: models.append(model) or vectorise)
    client = start(RAG_PIPELINES__PASSAGES_PER_DAY="12", RAG_PIPELINES__PASSAGES_PER_ACCOUNT_PER_DAY="9")
    monkeypatch.setattr(ratelimit, "_now", lambda: 1_800_000_000)
    ann = _join(client, "ann")
    by_meaning = {"text": " ".join([RENT] * 4 + [CATS] * 4 + [STARS] * 4), "cutting": {"by": "meaning", "size": 1000, "jump": 80}}
    assert as_passages(len(by_meaning["text"])) == 4

    status, body = _try(client, ann, **by_meaning)
    assert (status, body["count"], _made_today(), models) == (200, 3, 4, ["all-MiniLM-L6-v2"])
    assert _try(client, ann, text=by_meaning["text"])[0] == 200 and _made_today() == 4  # the other ways cost nothing

    put_in_place(monkeypatch, "src.pipelines.cutting.meaning:cut", lambda *_: 1 / 0)
    assert _try(client, ann, **by_meaning)[0] == 500 and _made_today() == 4


def test_a_try_by_meaning_goes_by_the_model_of_the_pipeline(start, monkeypatch):
    models: List[str] = []
    put_in_place(monkeypatch, registry.VECTORISE.path, lambda model: models.append(model) or WordVectors(model))
    put_in_place(monkeypatch, "src.embedding_models:ready", lambda option: option != "vectors.any_other")
    client = start(RAG_STORAGE="database", RAG_PIPELINES__PASSAGES_PER_DAY="12", RAG_SECRET_KEY=Fernet.generate_key().decode())
    who = _join(client, "ann")
    text = " ".join([RENT] * 4 + [CATS] * 4)
    assert _try(client, who, text=text, cutting={"by": "meaning"}, model="bge-small-en-v1.5")[0] == 200
    assert models == ["bge-small-en-v1.5"] and _made_today() == as_passages(len(text))
    assert _try(client, who, text=text, cutting={"by": "meaning"}, model="e5-large") == (422, {
        "code": "cannot_be_used", "message": "This site does not have it. A copy on your own computer does.",
        "details": {"field": "vectors.model"},
    })
    assert models == ["bge-small-en-v1.5"] and _made_today() == as_passages(len(text))  # refused before it is counted


def test_by_meaning_stops_when_an_account_or_the_site_has_used_up_the_day(start, monkeypatch):
    put_in_place(monkeypatch, registry.VECTORISE.path, lambda model: WordVectors())
    client = start(RAG_PIPELINES__PASSAGES_PER_DAY="12", RAG_PIPELINES__PASSAGES_PER_ACCOUNT_PER_DAY="9")
    monkeypatch.setattr(ratelimit, "_now", lambda: 1_800_000_000)
    ann, bob = _join(client, "ann"), _join(client, "bob")
    by_meaning = {"text": " ".join([RENT] * 4 + [CATS] * 4 + [STARS] * 4), "cutting": {"by": "meaning"}}
    assert [_try(client, ann, **by_meaning)[0] for _ in range(2)] == [200, 200]
    status, refused = _try(client, ann, **by_meaning)
    assert (status, refused["code"]) == (429, "not_now") and refused["message"].startswith("You have tried as many cuts by meaning")
    assert 0 < refused["details"]["retry_after_s"] <= 86400
    assert _try(client, bob, **by_meaning)[0] == 200 and _made_today() == 12
    for _ in range(3):  # what the site refuses is not counted for the account either
        status, refused = _try(client, bob, **by_meaning)
        assert (status, refused["code"], _made_today()) == (429, "not_now", 12)
        assert refused["message"].startswith("The site makes up to 12 trial passages a day for everyone together, and today's are used up.")


def test_by_meaning_on_a_server_of_ones_own_counts_nothing_and_takes_the_beginning_of_a_long_file(start, monkeypatch, one_file):
    vectorise = WordVectors()
    put_in_place(monkeypatch, registry.VECTORISE.path, lambda model: vectorise)
    client = start()
    who = _join(client, "ann")
    page = " ".join(f"{clause} This is clause {n} of them." for n, clause in enumerate(CLAUSES * 11))[:9_000]
    one_file(_file_of(*(_segment(page, page=n) for n in range(1, 5))))
    _, body = _try(client, who, doc_id="doc", cutting={"by": "meaning"})
    assert {passage["page"] for passage in body["passages"]} == {1, 2} and body["beginning"] == 18_000
    assert len(vectorise.made) <= 2 * most_vectors(9_000)
    one_file(_file_of(_segment("# A\n\n" + page * 3 + "\n\n# B\n\nEnd.")))
    _, body = _try(client, who, doc_id="doc", cutting={"by": "meaning"})
    assert body["beginning"] == 20_000 and body["passages"][-1]["headings"] == ["A"]
    one_file(_file_of(_segment(page)))
    assert _try(client, who, doc_id="doc", cutting={"by": "meaning"})[1]["beginning"] is None
    assert _made_today() == 0


def test_the_model_need_not_be_there_for_the_other_ways(start, monkeypatch):
    client = start()
    who = _join(client, "ann")
    put_in_place(monkeypatch, registry.VECTORISE.path, None)
    for by in WITH_OVERLAP:
        assert _try(client, who, text=LEASE, cutting={"by": by})[0] == 200
    status, refused = _try(client, who, text=LEASE, cutting={"by": "meaning"})
    assert (status, refused["code"]) == (501, "not_there_yet") and _made_today() == 0


def test_a_try_keeps_nothing_and_is_counted_without_a_word_of_it(start, caplog):
    client = start()
    who = _join(client, "ann")

    def kept() -> Dict[str, List[Any]]:
        with get_engine().connect() as db:
            return {t.name: db.execute(select(t)).all() for t in Base.metadata.sorted_tables if t.name != "rate_limits"}

    before = kept()
    with caplog.at_level("DEBUG"):
        assert _try(client, who, text="Zanzibar is where the treasure is. " * 30)[0] == 200
        _, refused = _try(client, who, text="Zanzibar. " * 30, cutting={"by": "headings"})
    after = kept()
    [counted] = after.pop("usage_events")[len(before.pop("usage_events")):]
    assert (counted.name, counted.kind, counted.n, counted.ms) == ("cut_tried", None, None, None)
    assert after == before and "Zanzibar" not in caplog.text and "Zanzibar" not in str(refused)
