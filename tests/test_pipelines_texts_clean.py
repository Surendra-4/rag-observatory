"""From the pages of a file to its segments, without a server or a database: cleaning, places that lead back to the file,
headings, dividing, putting a file together from its passages; and the facts and the copies.

Whether a place leads back is asked of the file itself: the ink that stands there has to be the word it is the place of.
"""

from __future__ import annotations

import itertools
import random
import re
import unicodedata
from typing import Any, Dict, List, Sequence, Tuple

import numpy as np
import pytest

from src.chunker import TextChunker
from src.pipelines import copies, facts
from src.pipelines.contracts import SEGMENT_CHARS, Piece, Segment, in_place, ink
from src.pipelines.segments import Page, marks_in_markdown, put_together, segments
from src.pipelines.spec import Cleaning
from tests.pipelines.standins import FILES, MAY_READ, SET, SHARED, set_of
from tests.test_add_again import BOOK, _book

ALL = dict(tidy=True, repeated_lines=60, column_names=True, hide=["email", "phone", "card"])
#: Every way of cleaning alone, and every way of putting them together.
WAYS = [
    Cleaning(**{name: ALL[name] for name in names}) for n in range(1, 5) for names in itertools.combinations(ALL, n)  # type: ignore[arg-type]
]
named = lambda cleaning: "+".join(cleaning.model_dump(exclude_defaults=True))  # noqa: E731


def _segments(*pages: str, marks: Sequence[Sequence[int]] = (), kind: str = "pdf", **cleaning: Any) -> Tuple[Segment, ...]:
    return segments("doc", [Page(n, page, marks) for n, page in enumerate(pages, 1)], kind, Cleaning(**cleaning))


def _text(*pages: str, **cleaning: Any) -> str:
    return "|".join(segment.text for segment in _segments(*pages, **cleaning))


def _words(segment: Segment) -> List[Tuple[str, Piece]]:
    """Each word of a segment, as a cut would give it, with its places in the file."""
    found, at = [], 0
    for word in segment.text.split():
        end = at + len(ink(word))
        found.append((ink(word), in_place(segment, Piece(word, at, end))))
        at = end
    return found


def _ink_of(pages: Sequence[str]) -> str:
    return "".join(map(ink, pages))


# --------------------------------------------------------------------------- #
# What each way of cleaning does
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("before, after", [
    ("one  two\t three\u00a0four", "one two three four"),
    ("  a line  \nand the next \r\n\r\n\r\n  a paragraph\n", "a line\nand the next\n\na paragraph"),
    ("an exam-\nple of it", "an example of it"),
    ("an exam\u00ad\n  ple, and co\u00adop", "an example, and coop"),
    ("well-known. A well-\nknown fact", "well-known. A well-known fact"),  # the file says elsewhere how it is written
    ("the Anti-\nAmerican", "the Anti-American"),
    ("from 10-\n20 and a -\nb", "from 10-\n20 and a -\nb"),
    ("the \ufb01nal o\ufb03ce", "the final office"),
    ("e\u0301te\u0301", "\u00e9t\u00e9"),
    ("\uff21\uff22\uff11\uff12 \uff76\uff9e\uff7d", "AB12 \u30ac\u30b9"),
    ("\ufeb3\ufefc\ufee1", "\u0633\u0644\u0627\u0645"),  # joined Arabic letters, one of them for two
    ("5\u00b2 is 25 and \u00bd is half", "5\u00b2 is 25 and \u00bd is half"),
    ("die Lei-\ntung und \u043f\u0440\u0438-\n\u043c\u0435\u0440", "die Leitung und \u043f\u0440\u0438\u043c\u0435\u0440"),
    ("\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645 \U0001f468\u200d\U0001f469", "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645 \U0001f468\u200d\U0001f469"),
    ("a\u200bb\ufeffc", "abc"),
])
def test_tidy(before, after):
    assert _text(before, tidy=True) == after


def test_tidy_alone_changes_no_text_that_is_tidy():
    tidy = "One line.\nAnother one.\n\nA paragraph, with a well-known word."
    [segment] = _segments(tidy, tidy=True)
    assert (segment.text, segment.moved, segment.start) == (tidy, (), 0)


LEASE = [
    f"The Lease   Office\n{first}\nIt goes on here.\nTotal: {total}\nPage {n} of 4"
    for n, (first, total) in enumerate([("Rent is due.", 900), ("Cats may stay.", 940), ("Repairs are paid.", 900), ("It ends in May.", 910)], 1)
]


def test_repeated_lines_go_and_a_total_stays():
    assert _text(*LEASE, repeated_lines=60) == "|".join(
        f"{first}\nTotal: {total}\n" for first, total in
        [("Rent is due.", 900), ("Cats may stay.", 940), ("Repairs are paid.", 900), ("It ends in May.", 910)]
    )


@pytest.mark.parametrize("on, per_cent, gone", [(6, 60, False), (7, 60, True), (9, 90, False), (10, 90, True), (4, 30, True), (3, 30, False)])
def test_a_line_goes_from_more_than_so_many_per_cent_on(on, per_cent, gone):
    pages = [f"{'HEADER' if n < on else f'Other {chr(97 + n)}'}\nText {chr(97 + n)}" for n in range(10)]
    assert ("HEADER" not in _text(*pages, repeated_lines=per_cent)) is gone


@pytest.mark.parametrize("pages", [
    ["Yes.\nOne", "Yes.\nTwo"],  # two pages say nothing yet
    ["Yes.\nOne"],
    ["name | age\nann | 34", "name | age\nbob | 5", "name | age\ncy | 7"],  # what names the columns
    [f"Text {word}\nRead on page 12" + " and more" * n for n, word in enumerate("abc")],
], ids=["two-pages", "one-page", "tables", "a-number-in-a-text"])
def test_what_is_no_header_stays(pages):
    assert _text(*pages, repeated_lines=30) == "|".join(pages)


@pytest.mark.parametrize("before, after", [
    ("name | age\nann | 34\nbob | ", "name | age\nname: ann | age: 34\nname: bob | "),
    (" | age | town\n0 | 34 | Ulm", " | age | town\n0 | age: 34 | town: Ulm"),  # a first column without a name
    ("TABLE t\nCOLUMNS: id UNSIGNED BIG INT, full name TEXT\n\n1 | ann\n2 | bob",
     "TABLE t\nCOLUMNS: id UNSIGNED BIG INT, full name TEXT\n\nid: 1 | full name: ann\nid: 2 | full name: bob"),
    ("Text.\n\n| name | age |\n|---|:-:|\n| ann | 34 |\n\nMore | or | less", "Text.\n\n| name | age |\n|---|:-:|\n| name: ann | age: 34 |\n\nMore | or | less"),
    ("1 | 2\n3 | 4", "1 | 2\n3 | 4"),  # no names
    ("name | age\nann | 34 | late\nbob | 5", "name | age\nann | 34 | late\nname: bob | age: 5"),
    ("name | note\nann | one\n\ntwo\nbob | b", "name | note\nname: ann | note: one\n\ntwo\nname: bob | note: b"),  # a value with an empty line in it
    ("name | age\nann | 34\nname | age\nbob | 5", "name | age\nname: ann | age: 34\nname | age\nname: bob | age: 5"),
    ("You can stay | or go\nas you like.", "You can stay | or go\nas you like."),
])
def test_column_names(before, after):
    assert _text(before, column_names=True) == after


def test_column_names_takes_two_tables_in_a_row_for_one():
    """What it cannot see, as its description says."""
    assert _text("name | age\nann | 34\nfruit | price\nfig | 2", column_names=True).splitlines()[3] == "name: fig | age: 2"


KINDS = ["email", "phone", "card"]


@pytest.mark.parametrize("before, after", [
    ("Write to ann.lee+x@mail.example.org.", "Write to [e-mail address]."),
    ("<\u00f6zil@b\u00fccher.example>", "<[e-mail address]>"),
    ("Call +49 30 1234 5678 or 030/1234567.", "Call [phone number] or [phone number]."),
    ("(555) 123-4567, 555-123-4567, Tel.: 55512", "[phone number], [phone number], Tel.: [phone number]"),
    ("Card 4111 1111 1111 1111, or 5500-0000-0000-0004", "Card [card number], or [card number]"),
])
def test_hide_finds_common_forms(before, after):
    assert _text(before, hide=KINDS) == after


@pytest.mark.parametrize("text", [
    "On 01.02.2024, 2024-03-01 and from 01.02.-03.02.2024.", "It costs 1 000 000 euros, or 1,234,567.89.", "0.12345678 of it",
    "ISBN 978-3-16-148410-0", "1999-2004", "Order 4111 1111 1111 1112",  # the last digit is not what a card would have
])
def test_hide_leaves_other_numbers(text):
    assert _text(text, hide=KINDS) == text


@pytest.mark.parametrize("missed", [
    "Zephyrine Quillfeather, 12 Orchard Lane, born 3 May 1970",
    "ann at example dot com", "call 555 1234", "my number is five five five one two three four", "IBAN DE89 3704 0044 0532 0130 00",
    "ann@localhost",
], ids=lambda text: text[:20])
def test_hide_misses_many_and_must_not_be_relied_on(missed):
    """This holds what the option does not promise. The words for people have to say that patterns miss things."""
    assert _text(missed, hide=KINDS) == missed


def test_hide_does_only_what_was_chosen_and_never_calls_a_card_a_phone_number():
    text = "ann@example.org, 0171 1234567, 4111 1111 1111 1111"
    assert _text(text, hide=["email"]) == "[e-mail address], 0171 1234567, 4111 1111 1111 1111"
    assert _text(text, hide=["phone"]) == "ann@example.org, [phone number], 4111 1111 1111 1111"
    assert _text(text, hide=["card"]) == "ann@example.org, 0171 1234567, [card number]"


def test_what_is_hidden_is_hidden_in_a_heading_too():
    text = "# Ask ann@example.org\nShe knows."
    [segment] = segments("doc", [Page(None, text, marks_in_markdown(text))], "markdown", Cleaning(hide=["email"]))
    assert "example.org" not in str(segment) and segment.inside[0].title == "Ask [e-mail address]"


@pytest.mark.parametrize("cleaning", [*WAYS[:4], WAYS[-1]], ids=named)
def test_no_text_takes_longer_than_its_length(cleaning):
    """Each of these once kept a pattern like the ones here busy for minutes. If one does again, the suite does not end."""
    for piece in ("a" * 9, "1 ", "1", " ", "\n", "a-\n", "a | ", "| ", "#", "a@", "a.", "-", "0-", "\u0301", "\uff76\uff9e", "# a  "):
        segments("doc", [Page(1, piece * (20_000 // len(piece)))], "markdown", cleaning)


# --------------------------------------------------------------------------- #
# Places lead back
# --------------------------------------------------------------------------- #

PAGES = [
    f"The Lease  Office \u2013 {town}\n{text}\nPage {n} of 5\n" for n, (town, text) in enumerate([
        ("Ulm", "The te-\nnant pays 900 euros.\n\nname | age | mail\nann | 34 | ann@example.org\nbob |  | bob@example.org"),
        ("Ulm", "\u0410\u0440\u0435\u043d\u0434\u0430\u0442\u043e\u0440 \u043f\u043b\u0430-\n\u0442\u0438\u0442   \u0432\u043e\u0432\u0440\u0435\u043c\u044f.\nCall +49 30 1234 5678, and o\ufb00er 4111 1111 1111 1111 now."),
        ("Ulm", "\u5bb6\u8cc3\u306f\u6708\u672b\u306b\u6255\u3046\u3002 \uff76\uff9e\uff7d \u3082\u3002\n\u0627\u0644\u0625\u064a\u062c\u0627\u0631 \ufeb3\ufefc\ufee1 e\u0301te\u0301"),
        ("Ulm", "| fruit | price |\n|---|---|\n| fig | 2 |\n\nA\u00ad-\nB  co\u00adop\u200b."),
        ("Ulm", "The end\u00a0of  it."),
    ], 1)
]
#: What stands in the cleaned text for something else in the file, or for nothing in it.
INSTEAD = {"[e-mail address]": r"\S+@example\.org", "[phone number]": r"\+49301234\d+", "[card number]": r"4111\d+"}


def _of_the_same_word(word: str, there: str) -> bool:
    """Whether ``there`` in the file is what ``word`` was made of."""
    usual = unicodedata.normalize("NFKC", re.sub("[\u00ad\u200b]", "", there))
    return word == there or word == usual or word == usual.replace("-", "", 1)


@pytest.mark.parametrize("cleaning", WAYS, ids=named)
def test_every_word_leads_back_to_itself_in_the_file(cleaning):
    whole = _ink_of(PAGES)
    checked = put_in = 0
    for segment in segments("doc", [Page(n, page) for n, page in enumerate(PAGES, 1)], "pdf", cleaning):
        text = segment.text
        for placeholder in INSTEAD:
            text = text.replace(placeholder, placeholder.replace(" ", "\u2423"))  # one word, as it is one stretch
        at = 0
        for word in text.split():
            end = at + len(word.replace("\u2423", ""))
            _, start_there, end_there, *_ = in_place(segment, Piece(word, at, end))
            there = whole[start_there:end_there]
            at = end
            shown = word.replace("\u2423", " ").rstrip(",.")
            if shown in INSTEAD:
                assert re.fullmatch(INSTEAD[shown] + "[,.]?", there), (word, there)
            elif there == "":
                assert word in ("name:", "age:", "mail:", "fruit:", "price:"), word  # what cleaning put in is nowhere
                put_in += 1
            else:
                assert _of_the_same_word(ink(word), there), (word, there)
            checked += 1
    assert checked > 50 and (put_in == 7) is cleaning.column_names


@pytest.mark.parametrize("cleaning", WAYS, ids=named)
def test_places_never_go_back_and_stay_in_their_page(cleaning):
    """Of any stretch, also one that begins in the midst of what was put in or taken out."""
    starts = np.cumsum([0, *(len(ink(page)) for page in PAGES)])
    for segment in segments("doc", [Page(n, page) for n, page in enumerate(PAGES)], "pdf", cleaning):
        long = len(ink(segment.text))
        there = [segment.in_the_file(at) for at in range(long + 1)]
        ends = [segment.in_the_file(at, end=True) for at in range(long + 1)]
        assert there == sorted(there) and ends == sorted(ends)
        assert all(starts[segment.page] <= place <= starts[segment.page + 1] for place in there + ends)
        assert all(start <= end for start, end in zip(there, ends[1:]))


@pytest.mark.parametrize("seed", range(8))
def test_places_lead_back_in_pages_made_up_at_random(seed):
    """Words that nobody changes, among all that somebody does."""
    dice = random.Random(seed)
    word = lambda: dice.choice("\u0430bc\u03b4\u4e2d")+ "".join(dice.choice("xyz\u0436\u00e9") for _ in range(dice.randrange(3, 9)))  # noqa: E731
    odd = ["  ", "\n", "\n\n\n", " \u00a0", " \ufb01x ", " e\u0301 ", "\u200b ", " a@b.example ", " +49 171 2345678 ", "\nHEAD\n", "\na | b\nc | d\n"]
    pages = []
    for _ in range(dice.randrange(3, 7)):
        body = "".join(word() + dice.choice(odd + [" "] * 12) for _ in range(300))
        pages.append(f"HEADER of it\n{body}\nPage {len(pages) + 1}")
    whole, cleaning = _ink_of(pages), Cleaning(**ALL)  # type: ignore[arg-type]
    plain = {word for page in pages for word in re.findall(r"(?<!\S)[\u0430bc\u03b4\u4e2d][xyz\u0436\u00e9]{3,8}(?!\S)", page)}
    found = [(text, piece) for segment in segments("doc", [Page(None, page) for page in pages], "pdf", cleaning)
             for text, piece in _words(segment) if text in plain]
    assert len(found) > 400
    assert all(whole[piece.start:piece.end] == text for text, piece in found)


def test_without_cleaning_the_text_is_as_it_was_read():
    pages = [page + "\r\n  \t" for page in PAGES]
    found = _segments(*pages)
    assert [segment.text for segment in found] == pages and not any(segment.moved for segment in found)
    assert [segment.start for segment in found] == np.cumsum([0, *(len(ink(page)) for page in pages)])[:-1].tolist()


def test_a_page_without_text_is_passed_over_and_the_places_go_on():
    found = _segments("one", " \n", "", "two")
    assert [(segment.page, segment.start, segment.text) for segment in found] == [(1, 0, "one"), (4, 3, "two")]
    assert _segments("", " ") == ()


# --------------------------------------------------------------------------- #
# Headings
# --------------------------------------------------------------------------- #

MARKDOWN = """---
title: no heading
---
# The lease #
Text.
## **Rent**
900 euros.

```sh
# a remark
```
Repairs
-------
Small ones.
- a list
---
Pets
====
    # code
####### seven
# """


def test_headings_of_markdown():
    [segment] = segments("doc", [Page(None, MARKDOWN, marks_in_markdown(MARKDOWN))], "markdown", Cleaning())
    assert [(at.level, at.title) for at in segment.inside] == [(1, "The lease"), (2, "Rent"), (2, "Repairs"), (1, "Pets")]
    assert [MARKDOWN[at.at:].split("\n")[0] for at in segment.inside] == ["# The lease #", "## **Rent**", "Repairs", "Pets"]
    assert segment.headings == ()


@pytest.mark.parametrize("cleaning", [Cleaning(), *WAYS], ids=lambda cleaning: named(cleaning) or "none")
def test_headings_are_where_their_line_begins_also_in_a_cleaned_text(cleaning):
    text = "Intro  \u00a0text.\n\n\n  ## The  \ufb01rst\nann@example.org and exam-\nples.\n\n### Second\nMore."
    [segment] = segments("doc", [Page(None, text, marks_in_markdown(text))], "markdown", cleaning)
    first, second = segment.inside
    assert segment.text[first.at:].lstrip().startswith("## The") and (first.at == 0 or segment.text[first.at - 1] == "\n")
    assert segment.text[second.at:].startswith("### Second\n")
    assert first.title == ("The first" if cleaning.tidy else "The \ufb01rst")


def test_a_header_that_is_marked_as_a_heading_goes_with_its_line():
    pages = [Page(n, f"ACME\nText {word}", [[0, 4, 1]]) for n, word in enumerate("abc")]
    assert [segment.inside for segment in segments("doc", pages, "docx", Cleaning(repeated_lines=60))] == [()] * 3


def test_each_segment_knows_what_it_stands_under():
    filler = "\n".join(f"Line {n} of the text, which goes on for a while." for n in range(1_000))
    text = f"# One\n{filler}\n## Two\n{filler}\n# Three\n{filler}"
    found = segments("doc", [Page(None, text, marks_in_markdown(text)), Page(2, "More.")], "markdown", Cleaning())
    under: List[Tuple[str, ...]] = []
    for segment in found:
        under.append(segment.headings)
        for heading in segment.inside:
            assert segment.text[heading.at:].startswith("#" * heading.level + " " + heading.title)
    assert set(under) == {(), ("One",), ("One", "Two"), ("Three",)} and under[-1] == ("Three",)


# --------------------------------------------------------------------------- #
# Dividing a long page
# --------------------------------------------------------------------------- #


def _long(paragraphs: int = 600, seed: int = 1) -> List[str]:
    dice = random.Random(seed)
    return [f"Paragraph {n}: " + " ".join(str(dice.randrange(10 ** 6)) for _ in range(40)) + "." for n in range(paragraphs)]


@pytest.mark.parametrize("text", [
    "\n\n".join(_long()), "\n".join(_long()), " ".join(_long()), "word " * 30_000, "x" * 70_000, "\u5bb6" * 50_000, "a\u0301" * 40_000,
], ids=["paragraphs", "lines", "sentences", "words", "one-word", "chinese", "accents"])
def test_a_long_page_is_divided_and_nothing_is_lost(text):
    found = _segments(text)
    assert "".join(segment.text for segment in found) == text
    assert all(SEGMENT_CHARS // 2 <= len(segment.text) <= SEGMENT_CHARS for segment in found[:-1]) and len(found) > 2
    whole = ink(text)
    for segment in found:
        assert whole[segment.start:segment.start + len(ink(segment.text))] == ink(segment.text)


@pytest.mark.parametrize("change", [
    lambda paragraphs: ["Something new at the very beginning.", *paragraphs],
    lambda paragraphs: [*paragraphs[:200], "Changed.", *paragraphs[201:]],
    lambda paragraphs: paragraphs[5:],
], ids=["added", "changed", "taken-out"])
@pytest.mark.parametrize("cleaning", [Cleaning(), Cleaning(tidy=True)], ids=["as-read", "tidied"])
def test_a_changed_file_keeps_its_unchanged_parts(change, cleaning):
    """All its text on one page, as with Word and Markdown."""
    before, after = _long(), change(_long())
    [old, new] = [segments("doc", [Page(None, "\n\n".join(text))], "", cleaning) for text in (before, after)]
    same = {segment.text for segment in old} & {segment.text for segment in new}
    assert len(old) > 9 and len(same) >= len(old) - 4
    moved = len(ink("".join(after))) - len(ink("".join(before)))
    assert old[-1].text == new[-1].text and new[-1].start - old[-1].start == moved


def test_a_page_that_changes_changes_no_other():
    before, after = _segments(*PAGES, tidy=True), _segments(PAGES[0], "Quite another page.", *PAGES[2:], tidy=True)
    assert [one.text == two.text for one, two in zip(before, after)] == [True, False, True, True, True]


# --------------------------------------------------------------------------- #
# Put together from passages
# --------------------------------------------------------------------------- #

RUSSIAN = " ".join(f"\u0413\u043b\u0430\u0432\u0430 {n}. \u041b\u043e\u0434\u043a\u0438 \u0432\u044b\u0445\u043e\u0434\u044f\u0442 \u0441 \u043f\u0440\u0438\u043b\u0438\u0432\u043e\u043c." for n in range(200))
CHINESE = "".join(f"\u7b2c{n}\u7ae0\u3002\u8239\u968f\u7740\u6f6e\u6c34\u79bb\u5f00\u6e2f\u53e3\uff01" for n in range(300))
TEXTS = {
    "book": BOOK, "table": "\n".join(f"{n} | row {n} | {n * n}" for n in range(400)), "russian": RUSSIAN, "chinese": CHINESE,
    "log": "\n\n".join(f"2024-01-{n % 28 + 1:02} ok   ok   ok" for n in range(300)), "one-word": "x1y2z3" * 700, "short": "Just this.",
    "again-and-again": "ha " * 1_500, "the-same-line": "the boat leaves the harbour\n" * 150, "the-same-sentence": "It is so. " * 400,
    "spaces": "one  two \n three   \n\n" * 300, "nul": " ".join(f"a\x00b {n} c." for n in range(300)),
}


def _stored(pages: Sequence[Tuple[Any, str]], cutter: TextChunker) -> List[Dict[str, Any]]:
    return [{"text": text, "metadata": {"page_number": number}} for number, page in pages for text in cutter.cut(page)]


@pytest.mark.parametrize("size, overlap", [(500, 50), (500, 0), (200, 20), (120, 60), (1000, 100), (500, 499)])
@pytest.mark.parametrize("name", TEXTS)
def test_a_file_put_together_has_every_character_once(name, size, overlap):
    """With the sizes the server uses now, and with others: those the file was cut with are not known."""
    text = TEXTS[name]
    stored = _stored([(1, text), (2, "Another page."), (3, text)], TextChunker(size, overlap))
    pages = put_together(stored, TextChunker(size, overlap))
    assert [page.number for page in pages] == [1, 2, 3]
    assert [ink(page.text) for page in pages] == [ink(text), "Anotherpage.", ink(text)]


@pytest.mark.parametrize("size, overlap", [(200, 20), (1000, 100), (500, 0), (800, 200)])
@pytest.mark.parametrize("name", ["book", "table", "russian", "chinese", "log", "short", "nul"])
def test_also_when_the_server_has_other_sizes_by_now(name, size, overlap):
    [page] = put_together(_stored([(None, TEXTS[name])], TextChunker(size, overlap)), TextChunker(500, 50))
    assert page.number is None and ink(page.text) == ink(TEXTS[name])


# --------------------------------------------------------------------------- #
# Facts
# --------------------------------------------------------------------------- #


def test_facts_of_a_file():
    metadata = {"document_name": "lease.pdf", "loader": "PDFLoader", "added_at": 1_700_000_000, "labels": "contract,  my flat ,contract,"}
    said = facts.said_by({"title": " The \n lease ", "author": "Ann" * 200, "modified": "2024-03-01 10:00:00+00:00", "created": "2020-01-01 00:00:00", "producer": "x"})
    assert said == {"title": "The lease", "author": ("Ann" * 200)[:255], "date": "2024-03-01"}
    assert facts.from_the_file(metadata, said) == {
        **said, "name": "lease.pdf", "kind": "pdf", "added_at": 1_700_000_000, "labels": ("contract", "my flat"),
    }
    assert facts.from_the_file({}) == {} == facts.said_by({"title": "", "author": None, "date": "\x00 "})
    assert facts.from_the_file({"title": "Sent along", "labels": 5}) == {"title": "Sent along"}


def test_the_kinds_are_the_names_of_the_loaders_that_are_there():
    from src.loaders import default_registry

    for loader in default_registry("eng")._loaders:
        assert facts.kind_of({"loader": type(loader).__name__}) == loader.name
    assert facts.kind_of({}) == ""


@pytest.mark.parametrize("text, years", [
    ("The lease begins on 1 March 2024 and runs until 2026.", (2024, 2026)), ("In 2025, 2025 and 2024/25", (2025, 2024)),
    ("01.03.2024, 2024-03-01, 03/2023, 1990s", (2024, 2023, 1990)), ("Mozart (1756\u20131791), born in 1756", (1756, 1791)),
    ("It costs 2000 euros, $1999, 2,024 or 2024.50, 2000 kg", ()), ("1500 people in room 1234, call 5552024", ()), ("", ()), ("5 of 12", ()),
])
def test_years_that_a_passage_names(text, years):
    assert facts.in_the_text(text) == ({"years": years} if years else {})


def test_the_years_of_the_stand_in_files_are_found():
    for file in FILES.values():
        for _, _, text in file["passages"]:
            assert facts.in_the_text(text).get("years", ()) == tuple(dict.fromkeys(int(year) for year in re.findall(r"\b20\d\d\b", text)))


# --------------------------------------------------------------------------- #
# Copies
# --------------------------------------------------------------------------- #


def _files(*texts: str) -> Any:
    return set_of({f"doc_{n}": {"name": "x", "kind": "text", "added_at": n, "labels": (), "passages": [(None, (), text)]} for n, text in enumerate(texts)})


def _left(mask: np.ndarray) -> List[int]:
    return np.flatnonzero(mask).tolist()


def test_the_sentence_that_stands_in_two_files_is_left_once():
    rent = [row for row, text in enumerate(SET.texts) if "900 euros" in text]
    everything = SET.rows(MAY_READ["ann"])
    for without in (copies.exact(SET, everything, 100), copies.near(SET, everything, 90)):
        assert _left(everything & ~without) == rent[1:] and len(rent) == 2
        assert without is not everything and everything.all()


def test_a_copy_in_a_file_that_may_not_be_read_hides_nothing():
    """Else a passage that is missing would say that somebody else has it too."""
    passages = _files("The secret of the old mill.", "The secret of the old mill.", "Another one.")
    mine = passages.rows(frozenset({"doc_1", "doc_2"}))
    for copied in (copies.exact, copies.near):
        assert _left(copied(passages, mine, 90)) == [1, 2]
        assert _left(copied(passages, passages.rows(None), 90)) == [0, 2]
        assert _left(copied(passages, mine, 90)) == [1, 2]  # also once the other was asked for
        assert not copied(SET, SET.rows(MAY_READ["bob"]), 90)[[row for row, doc in enumerate(SET.documents) if doc != SHARED]].any()


def test_near_goes_by_groups_of_words_and_never_across_other_numbers():
    words = [f"word{chr(97 + n // 26)}{chr(97 + n % 26)}" for n in range(80)]
    one, two = [*words], [*words]
    one[40], two[20], two[60] = "changed", "changed", "twice"
    texts = [" ".join(words), " ".join(one), " ".join(two), " ".join(words) + " 900", " ".join(words) + " 950", "  ".join(words).upper()]
    passages = _files(*texts)
    everything = passages.rows(None)
    assert _left(copies.near(passages, everything, 80)) == [0, 3, 4]
    assert _left(copies.near(passages, everything, 90)) == [0, 2, 3, 4]
    assert _left(copies.near(passages, everything, 99)) == [0, 1, 2, 3, 4]
    assert _left(copies.exact(passages, everything, 100)) == [0, 1, 2, 3, 4, 5]
    assert [round(pair.share, 2) for pair in copies.alike(texts, 0.8)] == [0.93, 0.86, 1.0]


@pytest.mark.parametrize("share", [0.8, 0.9, 0.99])
def test_near_finds_what_comparing_each_with_each_finds(share):
    dice = random.Random(3)
    base = [[dice.choice("abcdefghijklmnop") * 2 for _ in range(30)] for _ in range(12)]
    texts = []
    for _ in range(150):
        words = list(dice.choice(base))
        for _ in range(dice.randrange(4)):
            words[dice.randrange(30)] = "zz"
        texts.append(" ".join(words))
    said = [copies._said(text).groups for text in texts]
    left: List[int] = []
    gone = []
    for n, groups in enumerate(said):
        (gone if any(len(groups & said[m]) / len(groups | said[m]) >= share for m in left) else left).append(n)
    assert [pair.other for pair in copies.alike(texts, share)] == gone and gone and left


def test_what_was_worked_out_goes_with_the_set():
    passages = _files("One.", "One.")
    copies.near(passages, passages.rows(None), 90)
    key = id(passages)
    assert key in copies._known
    del passages
    import gc

    gc.collect()
    assert key not in copies._known


def test_a_text_in_a_script_without_spaces_is_compared_by_its_characters():
    text = "\u5bb6\u8cc3\u306f\u6bce\u6708\u672b\u65e5\u307e\u3067\u306b\u652f\u6255\u3046\u3082\u306e\u3068\u3059\u308b\u5951\u7d04\u671f\u9593\u306f\u4e8c\u5e74\u3067\u3042\u308b\u3002\u8ca1\u5e03\u3092\u5fd8\u308c\u305a\u6301\u3063\u3066\u6765\u3066\u4e0b\u3055\u3044"
    [pair] = copies.alike([text, text.replace("\u4e8c", "\u4e09"), "\u732b\u306f\u53ef"], 0.8)
    assert (pair.first, pair.other) == (0, 1) and 0.8 <= pair.share < 1


def test_the_book_has_no_copies_beside_itself():
    texts = TextChunker(500, 50).cut(_book("Tides"))
    assert copies.alike(texts, 0.8) == [] or all(pair.share < 1 for pair in copies.alike(texts, 0.8))
