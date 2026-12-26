"""
One form of each character, single spaces, and words joined that the end of a line broke (*normalisation*).

* **Characters.** A letter that a font or an old keyboard had a second character for becomes the usual one: the "fi" that
  is one character in many PDF files, the letters of full width in Japanese texts, the joined forms of Arabic letters.
  Characters nobody can see (soft hyphens, spaces without width) go. No more than that: the full NFKC form would also
  make 5² into 52, and ½ into 1⁄2.
* **Spaces.** Any run of them becomes one. A line break stays one, and an empty line stays one empty line, because
  cutting at the largest break goes by them.
* **Words.** "exam-" at the end of a line and "ple" on the next become "example". Whether the hyphen belongs to the word
  ("well-known") is looked up in the rest of the file; where that does not say, it goes. A word broken by the end of a
  page stays as it is: every page is cut by itself.
"""

from __future__ import annotations

import re
import unicodedata
from typing import FrozenSet, List, Sequence

from src.pipelines.contracts import Edit
from src.pipelines.spec import Cleaning

_LETTER = r"[^\W\d_]"
#: What a hyphen at the end of a line can be: the usual one, the one that is always a hyphen, and the soft one.
_HYPHEN = "[-\u2010\u00ad]"
#: Characters that are another one in a special form. Those left out in between stand for whole words and signs.
_FORMS = "\ufb00-\ufb06\ufb13-\ufb17\ufb1d-\ufb4f\ufb50-\ufbb1\ufbd3-\ufc5d\ufc64-\ufd3d\ufd50-\ufdcf"
_FORMS += "\ufe80-\ufefc\uff10-\uff19\uff21-\uff3a\uff41-\uff5a\uff66-\uff9f"
#: Characters that take no room. Not the two joiners (U+200C and U+200D), which Persian words and emoji are spelled with.
_UNSEEN = "\u00ad\u200b\u2060\ufeff"

_BREAK = r"\r\n|[\n\r\x0b\x0c\x85\u2028\u2029]"
# A single space, and a single line break, are left out: they are tidy but at either end of the page.
_UNTIDY = re.compile(
    rf"(?P<broken>{_HYPHEN}(?<={_LETTER}{_HYPHEN})[^\S\r\n]*(?:{_BREAK})[^\S\r\n]*(?={_LETTER}))"
    rf"|(?P<space>\s{{2,}}|[^\S \n]|\A\s|\s\Z)|(?P<unseen>[{_UNSEEN}]+)|(?P<form>[{_FORMS}]+)"
)
# Two characters for one letter: Japanese of half width has the mark of a voiced one behind it.
_WITH_ITS_MARK = re.compile("(?s:.)[\uff9e\uff9f]?")
_LINE_BREAK = re.compile(_BREAK)
_WORD = re.compile(rf"{_LETTER}+(?:[-\u2010]{_LETTER}+)*")
_LAST_PART, _FIRST_PART = re.compile(rf"{_LETTER}{{1,40}}$"), re.compile(rf"{_LETTER}{{1,40}}")


def clean(pages: Sequence[str], cleaning: Cleaning) -> List[List[Edit]]:
    known = frozenset(word.casefold().replace("\u2010", "-") for page in pages for word in _WORD.findall(page))
    return [_of_a_page(page, known) for page in pages]


def _of_a_page(text: str, known: FrozenSet[str]) -> List[Edit]:
    edits = []
    for found in _UNTIDY.finditer(text):
        start, end = found.span()
        if found["broken"]:
            instead = _joined(text, start, end, known)
        elif found["space"]:
            breaks = len(_LINE_BREAK.findall(found[0]))
            instead = "" if start == 0 or end == len(text) else "\n" * min(breaks, 2) or " "
        elif found["unseen"]:
            instead = ""
        else:
            edits += _usual(found[0], start)
            continue
        if instead != found[0]:
            edits.append(Edit(start, end, instead))
    return edits


def _usual(letters: str, start: int) -> List[Edit]:
    """The usual form of letters that stand from ``start`` on: all in one if each has one, else each by itself, so that a
    place among them is led back to the right one."""
    usual = unicodedata.normalize("NFKC", letters)
    if len(usual) == len(letters):
        return [Edit(start, start + len(letters), usual)]
    return [
        Edit(start + one.start(), start + one.end(), unicodedata.normalize("NFKC", one[0])) for one in _WITH_ITS_MARK.finditer(letters)
    ]


def _joined(text: str, start: int, end: int, known: FrozenSet[str]) -> str:
    """What stands between the two parts of a word that a line end broke: nothing, or its own hyphen."""
    if text[start] == "\u00ad":
        return ""  # it says itself that it is no part of the word
    before, after = _LAST_PART.search(text[max(start - 40, 0):start]), _FIRST_PART.match(text, end, end + 40)
    assert before is not None and after is not None
    if after[0][0].isupper() and not before[0].isupper():
        return "-"  # "Anti-" and "American": no word goes on with a capital
    one, two = before[0].casefold(), after[0].casefold()
    return "-" if f"{one}-{two}" in known and one + two not in known else ""
