"""
Lines that stand on most pages of a file, such as a header or the number of the page, are left out.

A line counts as the same whatever the spaces in it. Two kinds go, if they are on more than ``cleaning.repeated_lines`` per
cent of the pages with text, and on three of them at least:

* a line that is word for word the same, wherever on the page it stands;
* one of the first or last three lines of a page in which a number goes up with the pages ("Page 4 of 12"). The other
  numbers in it have to stay the same: "Total: 340" at the foot of every page is no page number.

A row of a table stays, though it may be on every page: it is what names the columns. A file of one or two pages is left
alone, since there is no telling there.
"""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from typing import DefaultDict, Dict, List, NamedTuple, Sequence, Set, Tuple

from src.pipelines.contracts import Edit
from src.pipelines.spec import Cleaning

#: How many lines at each end of a page can hold its number.
EDGE = 3
#: On fewer pages than this nothing is called repeated.
FEWEST_PAGES = 3

_NUMBER = re.compile(r"\d{1,9}")
_LINE = re.compile(r"[^\r\n]*(?:\r\n|\r|\n|$)")


class _Line(NamedTuple):
    start: int
    end: int  # behind its line break
    said: str  # with single spaces


def clean(pages: Sequence[str], cleaning: Cleaning) -> List[List[Edit]]:
    assert cleaning.repeated_lines is not None
    lines = [_lines_of(page) for page in pages]
    with_text = sum(1 for on_page in lines if on_page)
    enough = max(FEWEST_PAGES, int(cleaning.repeated_lines * with_text / 100) + 1)  # more than so many per cent
    if with_text < enough:
        return [[] for _ in pages]
    same = {said for said, n in Counter(said for on_page in lines for said in {line.said for line in on_page}).items() if n >= enough}
    numbered = _with_the_number_of_the_page(lines, enough)
    return [
        [Edit(line.start, line.end, "") for n, line in enumerate(on_page)
         if (line.said in same or (page, n) in numbered) and not _is_a_row(on_page, n)]
        for page, on_page in enumerate(lines)
    ]


def _lines_of(page: str) -> List[_Line]:
    return [
        _Line(found.start(), found.end(), " ".join(found[0].split())) for found in _LINE.finditer(page) if found[0].strip()
    ]


def _with_the_number_of_the_page(lines: Sequence[Sequence[_Line]], enough: int) -> Set[Tuple[int, int]]:
    """The lines, by page and place on it, that are the same on ``enough`` pages but for one number that goes up with
    the pages."""
    alike: DefaultDict[str, List[Tuple[int, int, Tuple[int, ...]]]] = defaultdict(list)
    for page, on_page in enumerate(lines):
        for n in sorted({*range(min(EDGE, len(on_page))), *range(max(len(on_page) - EDGE, 0), len(on_page))}):
            numbers = tuple(int(number) for number in _NUMBER.findall(on_page[n].said))
            if numbers:
                alike[_NUMBER.sub("0", on_page[n].said)].append((page, n, numbers))
    found: Set[Tuple[int, int]] = set()
    for group in alike.values():
        for place in range(len(group[0][2])):  # the text is the same, so each has as many numbers
            # Of the page itself only the difference stays the same from page to page, and of all other numbers they themselves.
            in_step: Dict[Tuple[int, ...], List[Tuple[int, int]]] = defaultdict(list)
            for page, n, numbers in group:
                stays = (*numbers[:place], numbers[place] - page, *numbers[place + 1:])
                in_step[stays].append((page, n))
            for lines_in_step in in_step.values():
                if len({page for page, _ in lines_in_step}) >= enough:
                    found.update(lines_in_step)
    return found


def _is_a_row(on_page: Sequence[_Line], n: int) -> bool:
    """Whether the line is a row of a table: the one before it or after it has as many bars between its values."""
    bars = on_page[n].said.count(" | ")
    return bars > 0 and any(0 <= m < len(on_page) and on_page[m].said.count(" | ") == bars for m in (n - 1, n + 1))
