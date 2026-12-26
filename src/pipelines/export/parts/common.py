"""What an exported pipeline does by itself, whichever library it goes to. See the package for the lines that begin with ``#:``.

Each function here gives what the site gives: ``tests/test_pipelines_export.py`` holds the two together.
"""

from __future__ import annotations

import re
import sys
import unicodedata
import zlib
from bisect import bisect_left, bisect_right
from collections import Counter, defaultdict
from datetime import datetime, timezone
from functools import cached_property
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, FrozenSet, Iterator, List, NamedTuple, Optional, Pattern, Sequence, Set, Tuple

import bm25s
import numpy as np
import Stemmer
from pypdf import PdfReader

from src.forms import in_a_form, read_as
from src.pipelines.modes.files_first import find as best_files_first
from src.pipelines.modes.look_again import find as look_again
from src.pipelines.modes.model_decides import find as the_model_decides
from src.pipelines.modes.names import find as follow_the_names
from src.pipelines.modes.step_by_step import find as step_by_step
from src.pipelines.question.rephrase import _TEMPERATURE, _read, _request, _room, _Unfit
from src.pipelines.question.rules import _SMALL_TALK, _in_words, _is_named, abbreviations, clean_up, plain
from src.pipelines.rereading.chat import _FORM, READ_CHARS, _order
from src.pipelines.rereading.chat import messages as sorting_messages
from src.prompting import messages
from src.rag_pipeline import _REWRITE_ASK, HISTORY_ANSWER_CHARS, _earlier_turns, _pick_question

#: settings
REPEATED_LINES = 60  # cleaning.repeated_lines: a line goes if it is on more than so many per cent of the pages
HIDE = ["email"]  # cleaning.hide: what is replaced by a word that says what stood there
SIZE = 500  # cutting.size: characters in a passage
OVERLAP = 50  # cutting.overlap: characters that a passage repeats of the one before
DEEPEST_HEADING = 3  # cutting.deepest_heading: headings below this level begin no passage
JUMP = 95  # cutting.jump: a cut where the subject changes more than at so many of 100 places
LARGE_SIZE = 1500  # cutting.large.size: characters in a large piece, which is sent in the place of its passages
VECTOR_MODEL = "all-MiniLM-L6-v2"  # vectors.model: makes the vectors
NEAR_COPIES = 90  # copies.near: passages that are alike by so many per cent are searched once
FOLLOW_UP_TURNS = 4  # question.follow_up_turns: how many earlier questions a follow-up is restated from
ABBREVIATIONS: Dict[str, str] = {}  # question.abbreviations: written out before the search
WORDINGS = 3  # question.wordings: other wordings of the question, searched for too
IMAGINED = 1  # question.imagined: made-up answers, searched for by their meaning
PARTS = 3  # question.parts: questions that one is split into, at most
SHORTLIST = 10  # searching.shortlist: passages from each search
CONSTANT = 60  # searching.constant: of the merge by place. A larger one makes the first places count less
MEANING_WEIGHT = 0.5  # searching.meaning_weight: how much the search by meaning counts, from 0 to 1
SCALE = "range"  # searching.scale: how scores are made comparable
K1 = 1.5  # searching.k1: how much a word counts that stands in a passage again and again
B = 0.75  # searching.b: how much a long passage is held back
ONLY_FILES: List[str] = []  # searching.only.documents: only files with these names are searched
ONLY_KINDS: List[str] = []  # searching.only.kinds: only these kinds of files
ONLY_LABELS: List[str] = []  # searching.only.labels: only files with one of these labels. Say below which file has which
ONLY_AFTER = 0  # searching.only.added_after: only files changed after this moment, in Unix time
ONLY_YEAR = 2024  # searching.only.names_year: only passages that name this year
READS = 10  # second_reading.reads: passages that are read again
COUNT = 3  # sent.count: passages that are sent to the chat model
CHARACTERS = 3000  # sent.characters: how much is sent, in place of a number of passages
NOTHING_BELOW = 0.3  # sent.nothing_below: nothing is sent that is less like the question than this, from 0 to 1
VARIETY = 0.7  # sent.variety: 1 goes by how well a passage fits alone, less holds back what repeats
VARIETY_AMONG = 20  # sent.variety_among: so many of the best are looked at for that
NEIGHBOURS = 1  # sent.neighbours: passages before and after each one that are sent with it
ADDED = ""  # answer.add: goes with every question to the chat model
TEMPERATURE = 0.7  # answer.temperature: how much room there is for chance
MAX_TOKENS = 512  # answer.max_tokens: how long an answer can be, in word pieces
LEAST_ROOM = 4096  # site.least_room: how much room each reply gets, in word pieces, as on the site: this chat model may think before it writes
FILES = 3  # steps.files: so many files are looked for first
HOPS = 1  # steps.hops: steps from passage to passage by the names they share
GOOD_ENOUGH = 0.0  # steps.good_enough: how near the question the nearest passage has to be. Else it is searched for in other words
ROUNDS = 2  # steps.rounds: how often the chat model can ask for more, at most
QUESTION_PREFIX = ""  # site.question_prefix: what the model wants in front of a question
PASSAGE_PREFIX = ""  # site.passage_prefix: and in front of a passage
READER = "cross-encoder/ms-marco-MiniLM-L-6-v2"  # site.reader: reads the question together with each passage
STEMS = "english"  # site.stems: words are searched for by their stem in this language
PROVIDER = "groq"  # site.provider: whose chat model it is
CHAT_MODEL = "openai/gpt-oss-120b"  # site.chat_model: the one the site used when this file was made
MOST_CALLS = 6  # site.most_calls: how often one question asks the chat model at most, the answer included
MOST_SECONDS = 60.0  # site.most_seconds: how long the chat model can take to say what else to search for, all in all
#: end

#: if only.labels
#: The labels of your files, by their names: {"lease.pdf": ["contract"]}.
LABELS: Dict[str, List[str]] = {}
#: end


# ---- Your files ---- #

KINDS = {
    ".md": "markdown", ".markdown": "markdown", ".mdown": "markdown", ".txt": "text", ".text": "text", ".log": "text", ".pdf": "pdf",
}


class File(NamedTuple):
    name: str
    kind: str
    changed: float  # when, in Unix time
    pages: List[Tuple[Optional[int], str]]  # the number of a page, if there are pages, and its text


def read_folder(folder: str) -> List[File]:
    """The files of a folder that this file can read, in the order of their names: text, Markdown and PDF. The site reads
    more kinds; to add one here, give its suffix a kind in ``KINDS`` and its text below."""
    files = []
    for path in sorted(Path(folder).iterdir()):
        kind = KINDS.get(path.suffix.lower())
        if kind is None:
            continue
        pages: List[Tuple[Optional[int], str]]
        if kind == "pdf":
            pages = [(number, whole(page.extract_text() or "")) for number, page in enumerate(PdfReader(path).pages, 1)]
        else:
            pages = [(None, path.read_text(encoding="utf-8", errors="replace"))]
        files.append(File(path.name, kind, path.stat().st_mtime, [(number, text.replace("\x00", "")) for number, text in pages]))
    return files


def whole(text: str) -> str:
    """With the halves of a character joined, as they can come out of a PDF."""
    return text.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "replace")


def solid(text: str) -> str:
    """Without its white space. Places in a text are counted in this, since no way of cutting changes it."""
    return "".join(text.split())


# ---- Tidying ---- #


def cleaned(pages: List[str]) -> List[str]:
    """The pages of a file as they are cut."""
    pages = [nfc(page) for page in pages]
    #: if cleaning.repeated_lines
    pages = [nfc(page) for page in without_repeated_lines(pages, REPEATED_LINES)]
    #: end
    #: if cleaning.column_names
    pages = [nfc(with_column_names(page)) for page in pages]
    #: end
    #: if cleaning.tidy
    pages = [nfc(page) for page in tidied(pages)]
    #: end
    #: if cleaning.hide
    pages = [nfc(hidden(page, HIDE)) for page in pages]
    #: end
    return pages


def nfc(text: str) -> str:
    return unicodedata.normalize("NFC", text)


LETTER = r"[^\W\d_]"
HYPHEN = "[-\u2010\u00ad]"
# A letter in a second form: "fi" as one character, letters of full width, the joined forms of Arabic ones.
FORMS = (
    "\ufb00-\ufb06\ufb13-\ufb17\ufb1d-\ufb4f\ufb50-\ufbb1\ufbd3-\ufc5d\ufc64-\ufd3d\ufd50-\ufdcf"
    "\ufe80-\ufefc\uff10-\uff19\uff21-\uff3a\uff41-\uff5a\uff66-\uff9f"
)
LINE_BREAK = r"\r\n|[\n\r\x0b\x0c\x85\u2028\u2029]"
UNTIDY = re.compile(
    rf"(?P<broken>{HYPHEN}(?<={LETTER}{HYPHEN})[^\S\r\n]*(?:{LINE_BREAK})[^\S\r\n]*(?={LETTER}))"
    rf"|(?P<space>\s{{2,}}|[^\S \n]|\A\s|\s\Z)|(?P<unseen>[\u00ad\u200b\u2060\ufeff]+)|(?P<form>[{FORMS}]+)"
)
WORD_WITH_HYPHENS = re.compile(rf"{LETTER}+(?:[-\u2010]{LETTER}+)*")


def tidied(pages: List[str]) -> List[str]:
    """One form of each character, single spaces, and words joined that the end of a line broke."""
    known = {word.casefold().replace("\u2010", "-") for page in pages for word in WORD_WITH_HYPHENS.findall(page)}

    def instead(found: re.Match[str]) -> str:
        text, (start, end) = found.string, found.span()
        if found["broken"]:
            return hyphen(text, start, end, known)
        if found["space"]:
            breaks = len(re.findall(LINE_BREAK, found[0]))
            return "" if start == 0 or end == len(text) else "\n" * min(breaks, 2) or " "
        return "" if found["unseen"] else unicodedata.normalize("NFKC", found[0])

    return [UNTIDY.sub(instead, page) for page in pages]


def hyphen(text: str, start: int, end: int, known: Set[str]) -> str:
    """What stays between the two parts of a broken word: nothing, or its own hyphen."""
    before, after = re.search(rf"{LETTER}{{1,40}}$", text[max(start - 40, 0):start]), re.match(rf"{LETTER}{{1,40}}", text[end:end + 40])
    if text[start] == "\u00ad" or before is None or after is None:
        return ""
    if after[0][0].isupper() and not before[0].isupper():
        return "-"
    one, two = before[0].casefold(), after[0].casefold()
    return "-" if f"{one}-{two}" in known and one + two not in known else ""


def without_repeated_lines(pages: List[str], per_cent: int) -> List[str]:
    """Without the lines that stand on most pages: the same words, or a page number that goes up with the pages. Rows of a
    table stay, and so does everything in a file of one or two pages."""
    lines = [[found[0] for found in re.finditer(r"[^\r\n]*(?:\r\n|\r|\n|$)", page) if found[0]] for page in pages]
    said = [[" ".join(line.split()) for line in on_page if line.strip()] for on_page in lines]
    with_text = sum(1 for on_page in said if on_page)
    enough = max(3, int(per_cent * with_text / 100) + 1)
    if with_text < enough:
        return pages
    same = {line for line, n in Counter(line for on_page in said for line in set(on_page)).items() if n >= enough}
    numbered = page_numbers(said, enough)
    found = []
    for page, on_page in enumerate(lines):
        kept, n = [], -1
        for line in on_page:
            if line.strip():
                n += 1
                if (said[page][n] in same or (page, n) in numbered) and not is_a_row(said[page], n):
                    continue
            kept.append(line)
        found.append("".join(kept))
    return found


def page_numbers(said: List[List[str]], enough: int) -> Set[Tuple[int, int]]:
    """The lines among the first and last three of a page that are the same on many pages but for one number that goes up
    with them, by page and place."""
    alike = defaultdict(list)
    for page, lines in enumerate(said):
        for n in sorted({*range(min(3, len(lines))), *range(max(len(lines) - 3, 0), len(lines))}):
            numbers = tuple(int(number) for number in re.findall(r"\d{1,9}", lines[n]))
            if numbers:
                alike[re.sub(r"\d{1,9}", "0", lines[n])].append((page, n, numbers))
    found: Set[Tuple[int, int]] = set()
    for group in alike.values():
        for place in range(len(group[0][2])):
            in_step = defaultdict(list)
            for page, n, numbers in group:
                stays = (*numbers[:place], numbers[place] - page, *numbers[place + 1:])
                in_step[stays].append((page, n))
            for places in in_step.values():
                if len({page for page, _ in places}) >= enough:
                    found.update(places)
    return found


def is_a_row(lines: List[str], n: int) -> bool:
    bars = lines[n].count(" | ")
    return bars > 0 and any(0 <= m < len(lines) and lines[m].count(" | ") == bars for m in (n - 1, n + 1))


def with_column_names(text: str) -> str:
    """With the name of its column before each value of a table: "ann | 34" under "name | age" becomes "name: ann | age: 34"."""
    put_in: List[Tuple[int, str]] = []
    names: Optional[List[str]] = None
    fills_the_page = False
    lines = [line for line in re.finditer(r"[^\n]+", text) if line[0].strip()]
    for n, line in enumerate(lines):
        if n and names is not None and not fills_the_page and text.count("\n", lines[n - 1].end(), line.start()) > 1:
            names = None  # an empty line ends a table
        values = values_of(line[0], line.start())
        if len(values) < 2 or all(re.fullmatch(r"\s*:?-+:?\s*", value) for _, value in values):
            continue
        if names is not None and len(values) == len(names):
            if [value for _, value in values] != names:
                put_in += [(at, f"{name}: ") for name, (at, value) in zip(names, values) if name and value]
        elif are_names([value for _, value in values if value], len(values)) and any(
            len(values_of(row[0], 0)) == len(values) for row in lines[n + 1:n + 6]
        ):
            names, fills_the_page = [value for _, value in values], n == 0
    parts, end = [], 0
    for at, name in put_in:
        parts += [text[end:at], name]
        end = at
    return "".join([*parts, text[end:]])


def values_of(line: str, start: int) -> List[Tuple[int, str]]:
    """The values of a row of a table, and where each begins."""
    if line.lstrip().startswith("|") and not (line.startswith(" | ") and not line.rstrip().endswith("|")):
        bars = [found.start() for found in re.finditer(r"(?<!\\)\|", line)]
        if line[bars[-1] + 1:].strip():
            bars.append(len(line))
        pieces = [(before + 1, line[before + 1:after]) for before, after in zip(bars, bars[1:])]
    else:
        pieces, at = [], 0
        for piece in line.split(" | "):
            pieces.append((at, piece))
            at += len(piece) + 3
    return [(start + at + len(piece) - len(piece.lstrip()), piece.strip()) for at, piece in pieces]


def are_names(names: List[str], of: int) -> bool:
    return (
        2 * len(names) > of and len(set(names)) == len(names)
        and all(len(name) <= 60 and not re.fullmatch(r"[\W\d_]+", name) for name in names)
    )


EMAIL = re.compile(r"(?<![\w.+%'-])[\w+%'][\w.+%'-]{0,63}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}")
CARD = re.compile(r"(?<![\w.,-])\d(?:[ -]?\d){12,18}(?![\w-]|[.,]\d)")
DIGITS = re.compile(r"(?<![\w.,/+-])(?:\+\s?|\()?\d[\d \u00a0\u202f()./\u2010\u2011\u2013-]{3,28}\d(?![\w]|[.,/-]\d)")
CALLED = re.compile(
    r"\b(?:tel|telephone|telefon|phone|fon|mobile|mobil|cell|fax|handy|t\u00e9l\u00e9phone|t\u00e9l)\b"
    r"[.:]?\s{0,3}(?:no\.?|number|nr\.?)?[:.]?\s{0,3}$", re.IGNORECASE,
)
AS_IN_AMERICA = re.compile(r"(?:1[ .-])?(?:\(\d{3}\)\s?|\d{3}[ .-])\d{3}[ .-]\d{4}")
A_DATE = re.compile(r"(?<!\d)(?:\d{1,2}([./-])\d{1,2}\1(?:19|20)\d\d|(?:19|20)\d\d-\d\d-\d\d)(?!\d)")


def hidden(text: str, kinds: Sequence[str]) -> str:
    """With e-mail addresses, phone numbers and card numbers replaced. It finds common forms only, and misses many."""
    mails = [found.span() for found in EMAIL.finditer(text)] if "email" in kinds else []
    cards = [found.span() for found in CARD.finditer(text) if adds_up(found[0]) and not meets(mails, *found.span())]
    taken = sorted(mails + cards)
    phones = [
        found.span() for found in DIGITS.finditer(text)
        if is_a_phone_number(found[0], text[max(found.start() - 24, 0):found.start()]) and not meets(taken, *found.span())
    ] if "phone" in kinds else []
    replaced = sorted(
        [(*span, "[e-mail address]") for span in mails] + [(*span, "[phone number]") for span in phones]
        + [(*span, "[card number]") for span in cards if "card" in kinds]
    )
    parts, at = [], 0
    for start, end, instead in replaced:
        parts += [text[at:start], instead]
        at = end
    return "".join([*parts, text[at:]])


def meets(taken: List[Tuple[int, int]], start: int, end: int) -> bool:
    last = bisect_left(taken, (end, 0)) - 1
    return last >= 0 and taken[last][1] > start


def adds_up(number: str) -> bool:
    """Whether the last digit is the one that the others ask for, as on every card."""
    digits = [int(digit) for digit in reversed(number) if digit.isdigit()]
    return len(set(digits)) > 1 and sum(digit if n % 2 == 0 else sum(divmod(2 * digit, 10)) for n, digit in enumerate(digits)) % 10 == 0


def is_a_phone_number(number: str, before: str) -> bool:
    digits = "".join(digit for digit in number if digit.isdigit())
    if A_DATE.search(number) or re.fullmatch(r"\d+[.,]\d+", number) or not 5 <= len(digits) <= 15:
        return False
    if CALLED.search(before):
        return True
    return len(digits) >= 8 and (number.startswith(("+", "00", "0", "(0")) or AS_IN_AMERICA.fullmatch(number) is not None)


# ---- Headings ---- #


class Heading(NamedTuple):
    at: int  # where its line begins
    level: int  # 1 is the highest
    title: str


# Characters that no text holds stand around the words of a heading while its page is tidied.
OPENS, CLOSES = "\ufdd0\ufdd1\ufdd2\ufdd3\ufdd4\ufdd5\ufdd6", "\ufdd7"


def with_headings_marked(text: str) -> str:
    """A Markdown text with its headings marked: lines with # in front, and lines that are underlined. Not in a block of code,
    nor in the lines about the file that can stand at its beginning."""
    parts: List[str] = []
    about = re.match(r"---\n(?:[^\n]*\n){0,200}?(?:---|\.\.\.)[ \t]*(?:\n|$)", text)
    fence, paragraph = "", False  # what ends the block of code, and whether the line before can be underlined
    for line in text[about.end() if about else 0:].split("\n"):
        bare, before, paragraph = line.rstrip(), paragraph, False
        if len(bare) <= 1000:
            opened = re.match(r" {0,3}(`{3,}|~{3,})", bare)
            hashes = re.match(r" {0,3}(#{1,6})[ \t]+(\S.*?)(?:[ \t]+#+)?[ \t]*$", bare)
            under = re.match(r" {0,3}(=+|-{2,})[ \t]*$", bare)
            if fence:
                if opened and opened[1].startswith(fence) and not bare.strip(" `~"):
                    fence = ""
            elif opened:
                fence = opened[1]
            elif hashes:
                line = f"{line[:hashes.start(2)]}{OPENS[len(hashes[1])]}{hashes[2]}{CLOSES}{line[hashes.end(2):]}"
            elif under and before:
                above = parts[-1].rstrip()
                words = above.lstrip()
                level = 1 if under[1][0] == "=" else 2
                parts[-1] = f"{above[:len(above) - len(words)]}{OPENS[level]}{words}{CLOSES}{parts[-1][len(above):]}"
            else:
                paragraph = not re.match(r"\s*(?:[-*+>|#]|\d{1,9}[.)]\s|$)|\s{4}", bare)
        parts.append(line)
    return (about[0] if about else "") + "\n".join(parts)


def headings_in(text: str) -> Tuple[str, List[Heading]]:
    """The text without those marks, and its headings."""
    found, plain, line_begins, at = [], [], 0, 0
    for piece in re.split(rf"([{OPENS}][^{CLOSES}]*{CLOSES})", text):
        level = OPENS.find(piece[0]) if piece else -1
        if level > 0:
            piece = piece[1:-1]
            title = " ".join(piece.split()).strip(" \t*_`")[:255]
            if title:
                found.append(Heading(line_begins, level, title))
        elif "\n" in piece:
            line_begins = at + piece.rindex("\n") + 1
        plain.append(piece)
        at += len(piece)
    return "".join(plain), found


class Line(NamedTuple):
    """The line of a heading in the text that is cut."""

    start: int
    end: int
    after: int  # the next character behind it that is no white space
    level: int
    under: Tuple[str, ...]  # what follows it stands under these: the last is this one


def lines_of(text: str, headings: Sequence[Heading], above: Sequence[str]) -> List[Line]:
    path, lines = list(enumerate(above, 1)), []
    for at, level, title in headings:
        start = next_solid(text, at)
        line = re.compile(r"[^\n]*(?:\n[ \t]*(?:=+|-{2,})[ \t\r]*(?![^\n]))?").match(text, start)
        end = start + len(line[0].rstrip() if line else "")
        path = [(n, name) for n, name in path if n < level] + [(level, title)]
        lines.append(Line(start, end, next_solid(text, end), level, tuple(name for _, name in path)))
    return lines


def next_solid(text: str, at: int) -> int:
    found = re.compile(r"\S").search(text, at)
    return found.start() if found else len(text)


def headings_above(lines: Sequence[Line], above: Tuple[str, ...], at: int, end: int) -> Tuple[str, ...]:
    """The headings that a passage up to ``end`` stands under, whose own text begins at ``at``."""
    n = bisect_right([line.start for line in lines], at) - 1
    if n < 0:
        return above
    while at < lines[n].end and n + 1 < len(lines) and lines[n].after >= lines[n + 1].start < end:
        n += 1
        at = lines[n].start
    return lines[n].under


# ---- From a file to its passages ---- #


class Passage(NamedTuple):
    number: int  # its place among all passages, from 0
    text: str
    file: str
    kind: str  # of its file
    changed: float  # when its file was, in Unix time
    page: Optional[int]
    repeats: int = 0  # so many characters at its start, without white space, the passage before ends with
    headings: Tuple[str, ...] = ()  # those it stands under, the highest first
    large: int = -1  # the number of the large piece that it was cut from


def long_pages_divided(text: str, headings: Sequence[Heading], most: int = 20_000) -> Iterator[Tuple[int, int]]:
    """From where to where a long page is cut at once: divided at a heading, a paragraph, a line or a sentence, as the site
    does, since that is where some passages of a long file begin."""
    breaks = (r"\n[^\S\n]*\n\s*", r"\n\s*", r"(?<=[.!?])\s+|(?<=[。！？])\s*", r"\s+")
    start = 0
    while len(text) - start > most:
        least, end = start + most // 2, start + most
        window = text[least:end]
        kinds = [[heading.at for heading in headings if least <= heading.at <= end]]
        kinds += [[least + found.end() for found in re.finditer(kind, window) if found.end() < len(window)] for kind in breaks]
        places = next((places for places in kinds if places), None)
        if places:
            end = min(places, key=lambda at: (zlib.crc32(text[at:at + 40].encode("utf-8", "surrogatepass")), at))
        else:
            while end > least and unicodedata.combining(text[end]):
                end -= 1
        yield start, end
        start = end
    if start < len(text):
        yield start, len(text)


def placed(text: str, pieces: Sequence[str], overlap: int) -> List[Tuple[int, int]]:
    """From where to where each passage goes in the text, both without white space. Each begins where the one before ended,
    or up to ``overlap`` characters earlier."""
    solid_text, found, end = solid(text), [], 0
    for piece in pieces:
        words = solid(piece)
        start = solid_text.find(words, max(end - overlap, 0))
        start = end if start < 0 else start
        found.append((start, start + len(words)))
        end = start + len(words)
    return found


def cut_whole_sentences(text: str, size: int, overlap: int) -> List[str]:
    """As many whole sentences as fit into a passage, each beginning with the end of the one before from a whole word on. A
    sentence longer than a passage is cut between lines, else between words."""
    passages: List[str] = []
    now = ""
    parts = re.split(r"((?<=[.!?])\s+|(?<=[。！？])\s*)", text)  # a sentence, the space behind it, the next sentence, ...
    for gap, sentence in zip(["", *parts[1::2]], parts[::2]):
        joint, pieces = " ", [sentence] if sentence else []
        if len(sentence.strip()) > size:
            joint = "\n" if "\n" in gap else gap[:1]
            pieces = [found[0] for found in re.finditer(r"\S(?:[^\r\n]{0,%d}(?!\S)|\S{%d})\s*" % (size - 1, size - 1), sentence)]
        for piece in pieces:
            if len(now) + len(piece) > size and now:
                passages.append(now.strip())
                now = end_of(now, overlap)
            now += joint + piece
            joint = "" if len(sentence.strip()) > size else joint
    return [*passages, now.strip()] if now.strip() else passages


def end_of(passage: str, overlap: int) -> str:
    """The last characters of a passage, less the word that they begin inside of."""
    end = passage[-overlap:] if overlap else ""
    words = end.split(None, 1)
    inside = len(end) < len(passage) and not passage[-len(end) - 1].isspace() and not end[:1].isspace()
    return words[1] if inside and len(words) == 2 else end


def cut_by_length(text: str, size: int, overlap: int) -> List[str]:
    """After so many characters, wherever that is. Only a letter is never cut apart from its accents."""
    spans, start, own, held = [], 0, 0, joined(text)
    while own < len(text):
        end = min(start + size, len(text))
        whole_letter = end
        while whole_letter in held and whole_letter > end - min(32, size // 4):
            whole_letter -= 1
        end = end if whole_letter in held else whole_letter
        spans.append(Span(start, end, own))
        own, start = end, end - overlap
        while start in held and start < end:
            start += 1
    return [text[a:b] for a, b, _ in trimmed(text, spans)]


def joined(text: str) -> Set[int]:
    """The places of the characters that belong to the letter before them."""
    marks = {n for n, c in enumerate(text) if not c.isascii() and (c == "\u200d" or unicodedata.category(c)[0] == "M")}
    return marks | {n + 1 for n in marks if text[n] == "\u200d" and n + 1 < len(text) and not text[n + 1].isspace()}


class Span(NamedTuple):
    start: int
    end: int
    own: int  # what stands before this is repeated from the passage before


def trimmed(text: str, spans: Sequence[Span]) -> List[Span]:
    """Without the white space at the ends, and without those that only repeat."""
    found = []
    for start, end, own in spans:
        stretch = text[start:end]
        if text[own:end].strip():
            start, end = start + len(stretch) - len(stretch.lstrip()), start + len(stretch.rstrip())
            found.append(Span(start, end, max(own, start)))
    return found


def cut_by_headings(text: str, lines: Sequence[Line], size: int, overlap: int, deepest: int) -> List[str]:
    """Each section is a passage and begins with its heading. A longer section is cut between paragraphs, else sentences."""
    starts = [line.start for before, line in zip([None, *lines], lines)
              if line.level <= deepest and not (before and before.after >= line.start)]
    held = kept_together(lines, size)
    spans: List[Span] = []
    for start, end in zip([0, *starts], [*starts, len(text)]):
        if len(text[start:end].strip()) <= size:
            spans.append(Span(start, end, start))
        else:
            spans += in_whole_sentences(text, start, end, size, overlap, held)
    return [text[a:b] for a, b, _ in trimmed(text, spans)]


def kept_together(lines: Sequence[Line], size: int) -> FrozenSet[int]:
    """Where no cut is made: in a heading, and between it and what stands under it."""
    held: Set[int] = set()
    n = 0
    while n < len(lines):
        last = n
        while last + 1 < len(lines) and lines[last].after >= lines[last + 1].start:
            last += 1
        for line in lines[n:last + 1]:
            if lines[last].after - line.start <= size // 2:
                held.update(range(line.start + 1, line.after + 1))
        n = last + 1
    return frozenset(held)


# The largest first; None is between any two letters.
BREAKS: Tuple[Optional[Pattern[str]], ...] = (
    re.compile("\n\n"), re.compile(r"(?<=[.!?])(?<!\n\d\.)(?<!\n\d\d\.)\s|(?<=[。！？])"), re.compile("\n"), re.compile(" "), None,
)


def in_whole_sentences(
    text: str, start: int, end: int, size: int, overlap: int, held: FrozenSet[int] = frozenset(),
) -> List[Span]:
    """A long stretch in passages of at most ``size``, each as full as it can be. A paragraph that fits into one is not cut,
    and a sentence only if it is longer than a passage."""
    spans: List[Span] = []
    parts = list(between_breaks(text, start, end, size, BREAKS, held))
    first = length = own = 0
    for n, (begin, stop) in enumerate(parts):
        if length + stop - begin > size:
            spans.append(Span(parts[first][0], begin, parts[own][0]))
            own = n
            while length > overlap or (length + stop - begin > size and length > 0):
                length -= parts[first][1] - parts[first][0]
                first += 1
        length += stop - begin
    return [*spans, Span(parts[first][0], parts[-1][1], parts[own][0])] if parts else spans


def between_breaks(
    text: str, start: int, end: int, size: int, breaks: Sequence[Optional[Pattern[str]]], held: FrozenSet[int],
) -> Iterator[Tuple[int, int]]:
    """What lies between the largest breaks of a stretch. What is still too long is taken apart at the smaller ones."""
    n = next(n for n, each in enumerate(breaks) if each is None or each.search(text, start, end))
    each, at = breaks[n], start
    if each is not None:
        places = [found.start() for found in each.finditer(text, start, end) if found.start() not in held]
    else:
        places, last, letters = [], start, {start + n for n in joined(text[start:end])}
        for place in range(start + 1, end):
            if place not in held and (place not in letters or place - last >= 32):
                places.append(place)
                last = place
    for place in [*places, end]:
        if place > at:
            if place - at <= size or not breaks[n + 1:]:
                yield at, place
            else:
                yield from between_breaks(text, at, place, size, breaks[n + 1:], held)
            at = place


def cut_by_meaning(text: str, size: int, jump: int, vectors_of: Any) -> List[str]:
    """A cut where the two sentences before are much less like the two after than elsewhere in the text. ``vectors_of`` gives
    a vector for each of a list of texts."""
    sentences, shortest = sentences_of(text, size), min(200, size // 2)
    if not sentences or sentences[-1].end - sentences[0].start < 2 * shortest:
        return [text.strip()] if text.strip() else []
    jumps = np.zeros(0)
    if len(sentences) > 1:
        vectors = np.asarray(vectors_of([text[one.start:one.end] for one in sentences]), dtype=np.float32)
        pairs = vectors[:-1] + vectors[1:]
        before, after = np.vstack([vectors[:1], pairs[:-1]]), np.vstack([pairs[1:], vectors[-1:]])
        lengths = np.linalg.norm(before, axis=1) * np.linalg.norm(after, axis=1)
        jumps = 1 - (before * after).sum(axis=1) / np.maximum(lengths, 1e-12)
    spans: List[Span] = []
    for start, end in cut_at_jumps(jumps, sentences, jump, size, shortest):
        spans += [Span(start, end, start)] if end - start <= size else in_whole_sentences(text, start, end, size, 0)
    return [text[a:b] for a, b, _ in trimmed(text, spans)]


def cut_at_jumps(
    jumps: np.ndarray, sentences: Sequence[Sentence], jump: int, size: int, shortest: int,
) -> List[Tuple[int, int]]:
    cuts = [0, len(sentences)]  # the numbers of the sentences that passages begin with, in order, and the end
    high = np.percentile(jumps, jump) if len(jumps) else 0.0
    for keep in (shortest, 0):
        for n in map(int, np.argsort(-jumps, kind="stable")):
            place = bisect_right(cuts, n + 1)
            if cuts[place - 1] == n + 1:
                continue
            first, last = sentences[cuts[place - 1]].start, sentences[cuts[place] - 1].end
            too_long, sides = last - first > size, min(sentences[n].end - first, last - sentences[n + 1].start)
            if sides >= keep and (too_long or keep and jumps[n] > high):
                cuts.insert(place, n + 1)
    return [(sentences[a].start, sentences[b - 1].end) for a, b in zip(cuts, cuts[1:])]


class Sentence(NamedTuple):
    start: int
    end: int
    last: bool = False  # of its paragraph


def sentences_of(text: str, longest: int) -> List[Sentence]:
    """The sentences of a text. Short ones are taken together, up to 100 characters or more, with others of their paragraph
    if there are any; one that is longer than ``longest`` is taken in parts."""
    each_one: List[Sentence] = []
    start = next_solid(text, 0)
    ends = [(found.start(), found.end(), found[0].count("\n") > 1)
            for found in re.compile(r"(?<=[.!?])\s+|(?<=[。！？])\s*|\n[^\S\n]*\n\s*").finditer(text, start)]
    for end, after, last in [*ends, (len(text), len(text), True)]:
        length = len(text[start:end].rstrip())
        if length > longest:
            each_one += [Sentence(a, b) for a, b, _ in trimmed(text, in_whole_sentences(text, start, end, longest, 0))]
        elif length:
            each_one.append(Sentence(start, start + length))
        if each_one and last:
            each_one[-1] = each_one[-1]._replace(last=True)
        start = after

    found: List[Sentence] = []
    begun: Optional[int] = None
    beside, end = False, 0  # whether the last one found stands in the same paragraph
    for each in each_one:
        if begun is not None and found and each.end - begun > longest >= end - found[-1].start:
            found[-1], begun = Sentence(found[-1].start, end), None
        begun = each.start if begun is None else begun
        if each.end - begun >= 100:
            found.append(Sentence(begun, each.end))
            begun, beside = None, not each.last
        elif each.last and beside:
            found[-1] = Sentence(found[-1].start, each.end)
            begun, beside = None, False
        end = each.end
    if begun is not None:
        found.append(Sentence(found.pop().start if found else begun, end))
    return found


def large_pieces(text: str, places: Sequence[Tuple[int, int]], size: int) -> Tuple[List[str], List[int]]:
    """Neighbouring passages together, as many as fit into a large piece, and for each passage the number of its own."""
    at = [n for n, c in enumerate(text) if not c.isspace()]
    spans: List[Tuple[int, int]] = []
    numbers = []
    for first, last in places:
        start, end = at[first], at[last - 1] + 1
        if spans and end - spans[-1][0] <= size:
            spans[-1] = (spans[-1][0], end)
        else:
            spans.append((start, end))
        numbers.append(len(spans) - 1)
    return [text[start:end] for start, end in spans], numbers


def as_read(passage: Passage) -> str:
    """What the model that makes the vectors reads of a passage: with the name of its file, or its headings, in front. What is
    sent to the chat model stays as it is."""
    lines, left = [], 200
    #: if vectors.name_in_front
    lines.append(shortened(" ".join(passage.file.split()), 100))
    left -= len(lines[0])
    #: end
    #: if vectors.heading_in_front
    begins = [line.strip().strip("#").strip() for line in passage.text.split("\n")[:2 * len(passage.headings)]]
    path = ""
    for title in reversed([title for title in passage.headings if title.strip() not in begins]):
        longer = shortened(" ".join(title.split()), left) + (f" > {path}" if path else "")
        if len(longer) > left:
            break
        path = longer
    if path:
        lines.append(path)
    #: end
    return "\n".join([*lines, passage.text])


def shortened(text: str, most: int) -> str:
    return text if len(text) <= most else f"{text[:most - 1].rstrip()}…"


# ---- Which passages are searched ---- #


def narrowed(passages: List[Passage]) -> List[Passage]:
    #: if only.files
    passages = [passage for passage in passages if passage.file in ONLY_FILES]
    #: end
    #: if only.kinds
    passages = [passage for passage in passages if passage.kind in ONLY_KINDS]
    #: end
    #: if only.labels
    passages = [passage for passage in passages if set(LABELS.get(passage.file, [])) & set(ONLY_LABELS)]
    #: end
    #: if only.added_after
    # The site goes by the day a file was added, and this by when it was last changed.
    passages = [passage for passage in passages if passage.changed > ONLY_AFTER]
    #: end
    #: if facts.in_the_text
    passages = [passage for passage in passages if ONLY_YEAR in years_in(passage.text)]
    #: end
    #: if copies.exact
    passages = without_exact_copies(passages)
    #: end
    #: if copies.near
    passages = without_near_copies(passages, NEAR_COPIES)
    #: end
    return passages


DAY_BEFORE = re.compile(r"(?:(?<!\d)\d{1,2}([./-])\s?\d{1,2}\1\s?|(?<![\d.,])(?:0[1-9]|1[0-2])[./])$")
DAY_AFTER = re.compile(r"([./-])\d{1,2}\1\d{1,2}(?!\d)")
AMOUNT_BEFORE = re.compile(r"\d[.,]$|[$€£¥]\s?$")
AMOUNT_AFTER = re.compile(
    r"[.,]\d|\s?(?:[$€£¥%°]|(?:euros?|eur|usd|gbp|dollars?|pounds?|km|kg|mm|cm|m|g|mb|gb|kb|ms|kwh?|people|times)\b)", re.IGNORECASE,
)
WHEN_BEFORE = re.compile(
    r"(?:\b(?:in|since|from|until|till|by|of|around|year|anno|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?"
    r"|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|jahre?|seit|um|bis|von|en|depuis|desde)[,.]?\s|[(–—-]\s?)$",
    re.IGNORECASE,
)


def years_in(text: str) -> Set[int]:
    """The years that a passage names: numbers of four digits that are no amounts."""
    years = set()
    for found in re.finditer(r"(?<!\d)\d{4}(?!\d)", text):
        year, before, after = int(found[0]), text[max(found.start() - 12, 0):found.start()], text[found.end():found.end() + 12]
        dated = DAY_BEFORE.search(before) or DAY_AFTER.match(after)
        amount = AMOUNT_BEFORE.search(before) or AMOUNT_AFTER.match(after)
        if 1000 <= year < 2100 and (dated or not amount) and (year >= 1900 or dated or WHEN_BEFORE.search(before)):
            years.add(year)
    return years


def without_exact_copies(passages: List[Passage]) -> List[Passage]:
    """Of passages with the very same words, whatever the spaces between them, only the first."""
    first: Dict[str, Passage] = {}
    for passage in passages:
        first.setdefault(re.sub(r"\s+", " ", nfc(passage.text)).strip(), passage)
    return list(first.values())


NO_SPACES = (  # the scripts that put none between words: there each character counts as one
    r"\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0003ffff"
)


def without_near_copies(passages: List[Passage], per_cent: int) -> List[Passage]:
    """Without the passages that share so many of their groups of three words with one before them. Two with other numbers in
    them are never copies: "900 euros" and "950 euros" are not the same."""
    kept: Dict[Tuple[str, ...], List[FrozenSet[Tuple[str, ...]]]] = {}
    found = []
    for passage in passages:
        text = nfc(passage.text).casefold()
        words = re.findall(rf"[{NO_SPACES}]|[^\W{NO_SPACES}]+", text)
        groups = frozenset(zip(words, words[1:], words[2:])) if len(words) >= 3 else frozenset([tuple(words)])
        alike = kept.setdefault(tuple(sorted(re.findall(r"\d+", text))), [])
        if not any(len(one & groups) / len(one | groups) >= per_cent / 100 for one in alike):
            alike.append(groups)
            found.append(passage)
    return found


# ---- Searching ---- #

Ranking = List[Tuple[Passage, float]]  # passages with their scores, the best first


class WordSearch:
    """Finds the passages that share words with a question, rare words counting more (BM25)."""

    def __init__(self, passages: List[Passage], k1: float, b: float) -> None:
        self.passages = passages
        self.stemmer = Stemmer.Stemmer(STEMS) if STEMS else None
        words = self.words_of([passage.text for passage in passages])
        self.index = bm25s.BM25(k1=k1, b=b) if words.vocab else None
        if self.index is not None:
            self.index.index(words, show_progress=False)

    def words_of(self, texts: List[str]) -> Any:
        skipped = "english" if self.stemmer else None  # words like "the"
        return bm25s.tokenize([nfc(text) for text in texts], stopwords=skipped, stemmer=self.stemmer, show_progress=False)

    def search(self, question: str, most: int) -> Ranking:
        if self.index is None:
            return []
        rows, scores = self.index.retrieve(self.words_of([question]), k=len(self.passages), show_progress=False)
        # Of equal scores the passage that stands first comes first. bm25s alone would leave that to the processor.
        best = sorted(zip(rows[0].tolist(), scores[0].tolist()), key=lambda one: (-one[1], one[0]))[:most]
        return [(self.passages[row], score) for row, score in best if score > 0]


def merged_by_place(by_meaning: Optional[Ranking], by_words: Optional[Ranking], constant: int, weight: float) -> Ranking:
    """One ranking out of two, by the places alone: 1 / (constant + place) for each list that a passage is in (RRF)."""
    return merged([
        ([(passage, 1 / (constant + place)) for place, (passage, _) in enumerate(ranking, 1)], counts)
        for ranking, counts in counted(by_meaning, by_words, weight)
    ])


def merged_by_score(by_meaning: Optional[Ranking], by_words: Optional[Ranking], scale: str, weight: float) -> Ranking:
    """One ranking out of two, by the scores, once those of each list go from 0 to 1."""
    lists = counted(by_meaning, by_words, weight)
    ranking = merged([(on_one_scale(ranking, scale), counts) for ranking, counts in lists])
    return [(passage, points / len(lists)) for passage, points in ranking]


def counted(by_meaning: Optional[Ranking], by_words: Optional[Ranking], weight: float) -> List[Tuple[Ranking, float]]:
    """The lists there are, each with how much it counts: 1 on average. One alone has nothing to be weighed against."""
    if by_meaning is None or by_words is None:
        return [(by_meaning or by_words or [], 1.0)]
    return [(by_meaning, 2 * weight), (by_words, 2 * (1 - weight))]


def on_one_scale(ranking: Ranking, scale: str) -> Ranking:
    """"range" puts the lowest score at 0 and the highest at 1, "spread" three standard deviations below and above the mean."""
    if not ranking:
        return []
    scores = [score for _, score in ranking]
    low, high = min(scores), max(scores)
    if low == high:
        return [(passage, 1.0) for passage, _ in ranking]
    if scale == "spread":
        mean = sum(scores) / len(scores)
        deviation = (sum((score - mean) ** 2 for score in scores) / len(scores)) ** 0.5
        low, high = mean - 3 * deviation, mean + 3 * deviation
    return [(passage, (score - low) / (high - low)) for passage, score in ranking]


def merged(rankings: Sequence[Tuple[Ranking, float]]) -> Ranking:
    """The points of each passage in all rankings, each times what its ranking counts for. Of equals the first stays first."""
    points: Dict[int, float] = {}
    known: Dict[int, Passage] = {}
    for ranking, counts in rankings:
        for passage, score in ranking:
            known[passage.number] = passage
            points[passage.number] = points.get(passage.number, 0.0) + counts * score
    return [(known[number], points[number]) for number in sorted(points, key=lambda number: -points[number])]


# ---- What is sent ---- #


class Sent(NamedTuple):
    """One numbered passage of what the chat model reads."""

    text: str
    passage: Passage  # the one that was found
    numbers: Tuple[int, ...]  # of all passages that are whole in the text
    score: float


def varied(ranking: Ranking, vectors: np.ndarray, variety: float) -> Ranking:
    """Always next the one that fits best and repeats least of those before it (MMR)."""
    if len(ranking) < 2:
        return ranking
    scores = np.array([score for _, score in ranking])
    span = scores.max() - scores.min()
    alone = (scores - scores.min()) / span if span else np.ones(len(ranking))
    exact = np.asarray(vectors, dtype=np.float64)
    alike = (exact @ exact.T).astype(np.float32)  # rounded, so that equal vectors are equally alike on every processor
    taken = [int(np.argmax(alone))]
    repeats = alike[taken[0]]
    while len(taken) < len(ranking):
        worth = variety * alone - (1 - variety) * repeats
        worth[taken] = -np.inf
        taken.append(int(np.argmax(worth)))
        repeats = np.maximum(repeats, alike[taken[-1]])
    return [ranking[n] for n in taken]


def with_neighbours(passage: Passage, passages: Sequence[Passage], most: int, said: Set[int]) -> Tuple[str, Tuple[int, ...]]:
    """The passage with up to ``most`` before and after it in its file, but none that is sent already."""
    together = [passage.number]
    for step in (-1, 1):
        for away in range(1, most + 1):
            other = passage.number + step * away
            if not 0 <= other < len(passages) or passages[other].file != passage.file or other in said:
                break
            together.insert(0 if step < 0 else len(together), other)
    text = passages[together[0]].text
    for number in together[1:]:
        following = passages[number]
        ends = [n for n in range(1, min(len(following.text), len(passages[number - 1].text)) + 1)
                if passages[number - 1].text.endswith(following.text[:n])] if following.repeats else []
        repeated = min(reversed(ends), key=lambda n: abs(len(solid(following.text[:n])) - following.repeats), default=0)
        text += following.text[repeated:] if repeated else "\n" + following.text
    return text, tuple(together)


def in_the_order_of_the_files(chosen: List[Sent]) -> List[Sent]:
    """The files in the order of their best passage, and in each its passages as they follow each other."""
    files: Dict[str, int] = {}
    for one in chosen:
        files.setdefault(one.passage.file, len(files))
    return sorted(chosen, key=lambda one: (files[one.passage.file], one.numbers[0]))


# ---- The answer ---- #


class Reply(NamedTuple):
    """What the chat model wrote, and what of it could be read as the form that was asked for."""

    text: str
    form: Optional[Dict[str, Any]]  # None: it did not fit


class Rephrased(NamedTuple):
    """What the chat model made of a question."""

    wordings: Tuple[str, ...] = ()
    imagined: Tuple[str, ...] = ()
    parts: Tuple[str, ...] = ()
    wider: Optional[str] = None
    search: bool = True  # False: it is a greeting, or thanks


class Answer(NamedTuple):
    text: str
    sent: List[Sent]  # [1] in the text is the first of these


NOTHING_FOUND = "Nothing in your files fits this question, so the chat model was not asked."
RULES_OF_THE_HELPFUL = (
    "\n\nWhere the passages leave a part of the question open, you may add what you know yourself. "
    "Begin each such sentence with \"Not from your files:\"."
)


def where_from(one: Sent, passages: Sequence[Passage]) -> str:
    """What stands before a passage, so that the chat model can tell an old file from a new one."""
    passage = one.passage
    known = [f"from {shortened_name(passage.file)}"]
    pages = [page for page in (passages[number].page for number in one.numbers) if page is not None]
    if pages:
        known.append(f"page {min(pages)}" if min(pages) == max(pages) else f"pages {min(pages)} to {max(pages)}")
    #: if headings
    if passage.headings:
        known.append(f"under {shortened_name(' > '.join(passage.headings))}")
    #: end
    known.append(f"added on {datetime.fromtimestamp(int(passage.changed), timezone.utc):%Y-%m-%d}")
    return f"({', '.join(known)})"


def shortened_name(name: str) -> str:
    text = " ".join(name.split())
    return text if len(text) <= 200 else text[:200] + "…"


#: if not steps.straight
# ---- More than one step ---- #


class Hit(NamedTuple):
    """A passage that a search found, by its number."""

    row: int
    score: float


class Sending(NamedTuple):
    """One that it would send, with all passages that are whole in the text."""

    row: int
    text: str
    rows: Tuple[int, ...]


class Round(NamedTuple):
    """One search: what was looked for, why, and how many passages it brought that none before it had."""

    question: str
    why: str
    new: int


class Found(NamedTuple):
    hits: List[Hit]
    sending: List[Sending]
    rounds: Tuple[Round, ...] = ()
    stopped: Optional[str] = None


class SideBySide:
    """All passages, as the code of the site for several steps reads them."""

    def __init__(self, passages: Sequence[Passage], vectors: Any) -> None:
        self.texts = [passage.text for passage in passages]
        self.documents = np.array([passage.file for passage in passages], dtype=object)
        self.headings = [passage.headings for passage in passages]
        self.facts = [{"name": passage.file, "index": passage.number} for passage in passages]
        self.vectors = vectors

    def __len__(self) -> int:
        return len(self.texts)


class Enough(Exception):
    """This question has asked the chat model as often as one may."""


class Refused(Exception):
    """The chat model cannot be asked."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


NO_REPLY = (Enough, Refused)


#: end
# ---- All of it ---- #


class Pipeline:
    """Reads a folder once, and then answers questions to it."""

    #: if never
    # What the file for each library adds. It stands here so that the types can be checked, and never in what a person gets.
    passages: List[Passage]
    searched: List[Passage]
    larges: List[str]
    words: WordSearch
    vectors: np.ndarray
    reader: Any

    def __init__(self, folder: str, embeddings: Any = None, model: Any = None, reader: Any = None) -> None:
        raise NotImplementedError

    def cut_at_breaks(self, text: str) -> List[str]:
        raise NotImplementedError

    def vectors_of(self, texts: List[str]) -> Any:
        raise NotImplementedError

    def vector_of(self, question: str) -> Any:
        raise NotImplementedError

    def likeness(self, question: str) -> Dict[int, float]:
        raise NotImplementedError

    def by_meaning(self, question: str, among: List[Passage], most: int) -> Ranking:
        raise NotImplementedError

    def both_merged(self, question: str, among: List[Passage], most: int) -> Ranking:
        raise NotImplementedError

    def chat(self, rules: Optional[str], asked: str, most: int, temperature: float) -> str:
        raise NotImplementedError
    #: end

    def passages_of(self, files: List[File]) -> List[Passage]:
        """All passages of the files, in the order of the files and of their text."""
        found: List[Passage] = []
        for file in files:
            #: if headings
            under: List[Tuple[int, str]] = []
            #: end
            texts = [text for _, text in file.pages]
            #: if headings
            if file.kind == "markdown":
                texts = [with_headings_marked(text) for text in texts]
            #: end
            #: if cleaning
            texts = cleaned(texts)
            #: end
            for (page, _), text in zip(file.pages, texts):
                #: if headings
                text, headings = headings_in(text)
                #: end
                #: if own_passages
                #: if headings
                for start, end in long_pages_divided(text, headings):
                    stretch, above = text[start:end], tuple(title for _, title in under)
                    inside = [heading._replace(at=heading.at - start) for heading in headings if start <= heading.at < end]
                    lines = lines_of(stretch, inside, above)
                    for heading in inside:
                        under = [one for one in under if one[0] < heading.level] + [(heading.level, heading.title)]
                #: end
                #: if not headings
                for start, end in long_pages_divided(text, []):
                    stretch = text[start:end]
                #: end
                #: end
                #: if not own_passages
                for stretch in [text]:  # whole, however long it is
                #: end
                    #: if cutting.length
                    pieces = cut_by_length(stretch, SIZE, OVERLAP)
                    #: end
                    #: if cutting.sentences
                    pieces = cut_whole_sentences(stretch, SIZE, OVERLAP)
                    #: end
                    #: if cutting.breaks
                    pieces = self.cut_at_breaks(stretch)
                    #: end
                    #: if cutting.headings
                    pieces = cut_by_headings(stretch, lines, SIZE, OVERLAP, DEEPEST_HEADING)
                    #: end
                    #: if cutting.meaning
                    pieces = cut_by_meaning(stretch, SIZE, JUMP, self.vectors_of)
                    #: end
                    #: if places
                    #: if not cutting.meaning
                    places = placed(stretch, pieces, OVERLAP)
                    #: end
                    #: if cutting.meaning
                    places = placed(stretch, pieces, 0)
                    #: end
                    #: end
                    #: if cutting.large
                    larges, large_of = large_pieces(stretch, places, LARGE_SIZE)
                    #: end
                    #: if headings
                    at = [n for n, c in enumerate(stretch) if not c.isspace()]
                    #: end
                    for n, piece in enumerate(pieces):
                        passage = Passage(len(found), piece, file.name, file.kind, file.changed, page)
                        #: if sent.neighbours or headings
                        before = places[n - 1][1] if n else 0  # where the one before it ended
                        #: end
                        #: if sent.neighbours
                        passage = passage._replace(repeats=before - places[n][0])
                        #: end
                        #: if headings
                        own = at[max(before, places[n][0])]
                        passage = passage._replace(headings=headings_above(lines, above, own, at[places[n][1] - 1] + 1))
                        #: end
                        #: if cutting.large
                        passage = passage._replace(large=len(self.larges) + large_of[n])
                        #: end
                        found.append(passage)
                    #: if cutting.large
                    self.larges += larges
                    #: end
        return found

    # ---- From a question to the passages that are sent ---- #

    def search(
        self, question: str,
        #: if asks
        calls: int = 0,  # how often this question has asked the chat model already
        #: end
    ) -> List[Sent]:
        """What is sent to the chat model for a question, in the order it is numbered."""
        #: if asks
        self.calls = calls
        #: end
        #: if other_words and not steps.straight
        self.said: Dict[str, Any] = {}
        #: end
        among, question = self.searched, self.tidied(question)
        #: if question.route_by_rules
        said = _in_words(plain(question))
        if _SMALL_TALK.fullmatch(said):  # it needs no search
            return []
        named = {file for file in {passage.file for passage in among} if _is_named(said, _in_words(plain(file)), "")}
        among = [passage for passage in among if passage.file in named] if named else among
        #: end
        #: if steps.straight
        ranking = self.ranking_of(question, among)
        #: if second_reading
        ranking = self.read_again(question, ranking)
        #: end
        return self.choose(question, ranking)
        #: end
        #: if not steps.straight
        return self.in_steps(question, among)
        #: end

    def tidied(self, question: str) -> str:
        """The question as it is searched for."""
        #: if question.clean_up
        question = clean_up(question, None)  # type: ignore[arg-type]
        #: end
        #: if question.abbreviations
        question = abbreviations(question, SimpleNamespace(abbreviations=ABBREVIATIONS))  # type: ignore[arg-type]
        #: end
        return question

    def ranking_of(
        self, question: str, among: List[Passage],
        #: if other_words and not steps.straight
        reword: bool = True,  # whether to search for other wordings too: not of a question that the chat model has worded itself
        #: end
    ) -> Ranking:
        """The passages that the searches find for a question, the best first."""
        if not among:
            return []
        #: if other_words and steps.straight
        said = self.other_words(question)
        #: end
        #: if other_words and not steps.straight
        if reword and question not in self.said:  # one call for one question, however often it is searched for
            self.said[question] = self.other_words(question)
        said = self.said[question] if reword else None
        #: end
        #: if other_words
        asked, imagined = [question], []
        if said is not None:
            if not said.search:  # a greeting, or thanks
                return []
            asked += [*said.wordings, *said.parts, *([said.wider] if said.wider else [])]
            imagined = said.imagined
        lists: List[Ranking] = []  # what each search found, to settle which of two equal ones comes first
        rankings = [(self.found(text, among, lists), 1.0) for text in asked]
        rankings += [(self.found_for_imagined(text, among, lists), 1.0) for text in imagined]
        first = list(dict.fromkeys(passage.number for ranking in lists for passage, _ in ranking))
        ranking = sorted(merged(rankings), key=lambda one: (-one[1], first.index(one[0].number)))
        #: end
        #: if not other_words
        ranking = self.found(question, among, [])
        #: end
        return ranking

    def found(self, question: str, among: List[Passage], lists: List[Ranking]) -> Ranking:
        """What the searches find for one text, as one ranking. What each finds by itself goes to ``lists``."""
        most = max(SHORTLIST, COUNT)
        #: if not own_merge
        return self.both_merged(question, among, most)
        #: end
        #: if own_merge
        by_meaning: Optional[Ranking] = None
        by_words: Optional[Ranking] = None
        #: if searching.both or searching.meaning
        by_meaning = self.by_meaning(question, among, most)
        lists.append(by_meaning)
        #: end
        #: if words
        by_words = self.by_words(question, among, most)
        lists.append(by_words)
        #: end
        #: if searching.by_place
        return merged_by_place(by_meaning, by_words, CONSTANT, MEANING_WEIGHT)
        #: end
        #: if searching.by_score
        return merged_by_score(by_meaning, by_words, SCALE, MEANING_WEIGHT)
        #: end
        #: end

    def found_for_imagined(self, text: str, among: List[Passage], lists: List[Ranking]) -> Ranking:
        """What an imagined answer finds. Its words are made up, so its meaning is searched for alone, if there is such a search."""
        most = max(SHORTLIST, COUNT)
        #: if searching.words
        found = self.by_words(text, among, most)
        #: end
        #: if not searching.words
        found = self.by_meaning(text, among, most)
        #: end
        lists.append(found)
        #: if searching.by_place
        return merged_by_place(found, None, CONSTANT, MEANING_WEIGHT)
        #: end
        #: if searching.by_score
        return merged_by_score(found, None, SCALE, MEANING_WEIGHT)
        #: end

    def by_words(self, question: str, among: List[Passage], most: int) -> Ranking:
        words = self.words if among is self.searched else WordSearch(among, K1, B)
        return words.search(question, most)

    def read_again(self, question: str, ranking: Ranking) -> Ranking:
        """The best of them in the order of a second reading. The others are not sent."""
        #: if second_reading.model
        best = ranking[:max(READS, COUNT)]
        if not best:
            return []
        scores = self.reader.predict([(question, passage.text) for passage, _ in best], show_progress_bar=False)
        return sorted(((passage, float(score)) for (passage, _), score in zip(best, scores)), key=lambda one: -one[1])
        #: end
        #: if second_reading.chat_model
        best = ranking[:max(READS, COUNT)]
        if len(best) < 2:
            return ranking
        rules, asked = sorting_messages(question, [passage.text[:READ_CHARS] for passage, _ in best])
        order = _order(self.ask_for_a_form(rules, asked, _FORM, 64 + 8 * len(best), 0.0), len(best))  # type: ignore[arg-type]
        if order is None:  # a reply that does not fit changes nothing
            return ranking
        return [(best[number - 1][0], 1 - place / len(best)) for place, number in enumerate(order)]
        #: end

    def choose(self, question: str, ranking: Ranking) -> List[Sent]:
        """What is sent of the passages that were found."""
        #: if sent.nothing_below
        alike = self.likeness(question)
        ranking = [one for one in ranking if alike[one[0].number] >= NOTHING_BELOW]
        #: end
        #: if large_when_most
        were_found = {passage.number for passage, _ in ranking}
        #: end
        #: if sent.variety
        best = ranking[:VARIETY_AMONG]
        ranking = varied(best, self.vectors[[passage.number for passage, _ in best]], VARIETY) + ranking[VARIETY_AMONG:]
        #: end
        chosen: List[Sent] = []
        #: if said
        said: Set[int] = set()  # nothing is sent twice
        #: end
        #: if sent.characters
        characters = 0
        #: end
        for passage, score in ranking:
            #: if said
            if passage.number in said:
                continue
            #: end
            #: if not sent.characters
            if len(chosen) == COUNT:
                break
            #: end
            #: if not sent.neighbours
            text = passage.text
            numbers: Tuple[int, ...] = (passage.number,)
            #: end
            #: if sent.neighbours
            text, numbers = with_neighbours(passage, self.passages, NEIGHBOURS, said)
            #: end
            #: if cutting.large
            together = tuple(one.number for one in self.passages if one.large == passage.large)
            swapped = said.isdisjoint(together)
            #: if large_when_most
            swapped = swapped and 2 * len(were_found & set(together)) > len(together)
            #: end
            if swapped:
                text, numbers = self.larges[passage.large], together
            #: end
            #: if sent.characters
            characters += len(text)
            if chosen and characters > CHARACTERS:  # whole passages only, but never none
                break
            #: end
            chosen.append(Sent(text, passage, numbers, score))
            #: if said
            said.update(numbers)
            #: end
        #: if both_ends
        chosen = chosen[::2] + chosen[1::2][::-1]  # the best at the start, the second at the end, and so on
        #: end
        #: if as_in_the_file
        chosen = in_the_order_of_the_files(chosen)
        #: end
        return chosen

    # ---- What the chat model does before the answer ---- #

    def other_words(self, question: str) -> Any:
        """One call to the chat model for all that the question is given in other words. None: it is searched for as it is."""
        how: Any = SimpleNamespace(wordings=0, imagined=0, parts=0, wider=False, route="off")
        #: if question.wordings
        how.wordings = WORDINGS
        #: end
        #: if question.imagined
        how.imagined = IMAGINED
        #: end
        #: if question.parts
        how.parts = PARTS
        #: end
        #: if question.wider
        how.wider = True
        #: end
        #: if question.route_by_model
        how.route = "model"
        #: end
        rules, asked, form = _request(question, how)
        if not form["properties"]:
            return None
        reply: Any = self.ask_for_a_form(rules, asked, form, _room(how), _TEMPERATURE)
        try:
            return _read(reply, question, how, set(form["properties"]))
        except _Unfit as why:
            print(why, file=sys.stderr)
            return None

    def ask_for_a_form(self, rules: str, asked: str, form: Any, most: int = 512, temperature: float = 0.2) -> Reply:
        """One call for a reply in JSON of this form. If the chat model fails, writes anything else, or was asked as often as one
        question may, the reply has none, and the search goes on without it."""
        text = ""
        if self.calls + 1 < MOST_CALLS:  # one is kept for the answer
            self.calls += 1
            try:
                text = self.chat(in_a_form(rules, form), asked, most, temperature)
            except Exception as problem:
                print(f"The chat model could not be asked ({type(problem).__name__}).", file=sys.stderr)
        return Reply(text, read_as(form, text))

    # ---- Several steps ---- #

    #: if not steps.straight
    @cached_property
    def side_by_side(self) -> SideBySide:
        #: if all_vectors
        return SideBySide(self.passages, self.vectors)
        #: end
        #: if not all_vectors
        return SideBySide(self.passages, None)
        #: end

    def in_steps(self, question: str, among: List[Passage]) -> List[Sent]:
        """The search in several steps. How they go on is code of the site itself, which stands further up. It gets one search, with
        every other choice of the pipeline, and calls it as often as it needs."""
        given: Dict[Tuple[int, str], Sent] = {}

        def search(text: str, rows: Any = None) -> Found:
            here = among if rows is None else [passage for passage in among if rows[passage.number]]
            text = text if text == question else self.tidied(text)
            #: if other_words
            everything = self.ranking_of(text, here, reword=text == question)
            #: end
            #: if not other_words
            everything = self.ranking_of(text, here)
            #: end
            #: if not second_reading
            read = everything
            #: end
            #: if second_reading
            read = self.read_again(text, everything)
            #: end
            first = {passage.number for passage, _ in read}
            hits = [Hit(one.number, score) for one, score in [*read, *(rest for rest in everything if rest[0].number not in first)]]
            sent = self.choose(text, read)
            given.update({(one.passage.number, one.text): one for one in sent})
            return Found(hits, [Sending(one.passage.number, one.text, one.numbers) for one in sent])

        straight: Any = search
        may_read = np.zeros(len(self.passages), dtype=bool)
        may_read[[passage.number for passage in among]] = True
        how = SimpleNamespace(
            question=SimpleNamespace(route="off"), searching=SimpleNamespace(shortlist=max(SHORTLIST, COUNT)),
            sent=SimpleNamespace(count=COUNT, characters=None, order="best_first"), steps=SimpleNamespace(),
        )
        #: if question.route_by_model
        how.question.route = "model"
        #: end
        #: if sent.characters
        how.sent.characters = CHARACTERS
        #: end
        #: if both_ends
        how.sent.order = "both_ends"
        #: end
        #: if as_in_the_file
        how.sent.order = "as_in_the_file"
        #: end
        #: if steps.files_first
        how.steps.files = FILES
        #: end
        #: if steps.names
        how.steps.hops = HOPS
        #: end
        #: if steps.look_again
        how.steps.good_enough = GOOD_ENOUGH
        #: end
        #: if steps.step_by_step or steps.model_decides
        how.steps.rounds = ROUNDS
        #: end
        asked: Any = SimpleNamespace(question=question, pipeline=how, passages=self.side_by_side, rows=may_read)
        #: if steps.files_first or steps.look_again
        asked.vectorise = lambda texts, of: [self.vector_of(text) for text in texts]
        #: end
        #: if steps.look_again or steps.step_by_step or steps.model_decides
        asked.desk = SimpleNamespace(ask=lambda _, rules, message, form: self.ask_for_a_form(rules, message, form))
        #: end
        #: if steps.files_first
        found = best_files_first(asked, straight)
        #: end
        #: if steps.names
        found = follow_the_names(asked, straight)
        #: end
        #: if steps.look_again
        found = look_again(asked, straight)
        #: end
        #: if steps.step_by_step
        found = step_by_step(asked, straight)
        #: end
        #: if steps.model_decides
        found = the_model_decides(asked, straight)
        #: end
        return [given[one.row, one.text] for one in found.sending]
    #: end

    # ---- The answer ---- #

    def ask(self, question: str, history: Sequence[Tuple[str, str]] = ()) -> Answer:
        """An answer from the files. ``history`` holds the earlier questions of a conversation, each with its answer."""
        searched_for = question
        #: if question.follow_up
        if history:
            searched_for = self.restated(question, history)
        #: end
        #: if not asks or not question.follow_up
        sent = self.search(searched_for)
        #: end
        #: if asks and question.follow_up
        sent = self.search(searched_for, calls=1 if history else 0)
        #: end
        if not sent:
            return Answer(NOTHING_FOUND, [])
        texts = [one.text for one in sent]
        #: if answer.say_where_from
        texts = [f"{where_from(one, self.passages)}\n{one.text}" for one in sent]
        #: end
        #: if answer.instructions
        question = f"{question}\n\nAbout the answer, whoever asks adds this: {ADDED}"
        #: end
        rules, asked = messages(question, texts, _earlier_turns(history, HISTORY_ANSWER_CHARS))
        #: if answer.helpful
        rules = f"{rules}{RULES_OF_THE_HELPFUL}"
        #: end
        #: if takes.length
        return Answer(self.chat(rules, asked, MAX_TOKENS, TEMPERATURE), sent)
        #: end
        #: if takes.temperature and not takes.length
        return Answer(self.chat(rules, asked, LEAST_ROOM, TEMPERATURE), sent)
        #: end
        #: if not takes.temperature
        return Answer(self.chat(rules, asked, LEAST_ROOM), sent)
        #: end

    def restated(self, question: str, history: Sequence[Tuple[str, str]]) -> str:
        """A follow-up such as "And for pets?" as a question that can be searched for by itself."""
        recent = _earlier_turns(list(history)[-FOLLOW_UP_TURNS:], 400)
        turns = "\n".join(f"Question: {asked}\nAnswer: {answer}" for asked, answer in recent)
        prompt = f"{_REWRITE_ASK}\n\n{turns}\n\nLast question: {question}\nRewritten question:"
        try:
            picked = _pick_question(self.chat(None, prompt, 120, 0.0), question, prompt)
        except Exception as problem:
            print(f"The chat model could not be asked ({type(problem).__name__}).", file=sys.stderr)
            picked = None
        return picked or f"{recent[-1][0]} {question}"  # the question before it at least says what it is about


def main() -> None:
    """Answers one question, or as many as are typed."""
    if len(sys.argv) < 2:
        sys.exit(f"Use: python {Path(sys.argv[0]).name} FOLDER [QUESTION]")
    pipeline = Pipeline(sys.argv[1])
    asked = " ".join(sys.argv[2:])
    history: List[Tuple[str, str]] = []
    while question := asked or input("\nQuestion (empty to stop): ").strip():
        answer = pipeline.ask(question, history)
        print(f"\n{answer.text}\n")
        for number, one in enumerate(answer.sent, 1):
            print(f"[{number}] {one.passage.file}" + (f", page {one.passage.page}" if one.passage.page else ""))
        if asked:
            break
        history.append((question, answer.text))


if __name__ == "__main__":
    main()
