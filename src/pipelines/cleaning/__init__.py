"""
Tidying the text of a file before it is cut: a file for each way, with a function ``clean`` (``contracts.Clean``).

Each gives edits and not a new text, so that every place in the cleaned text can be led back to the file
(``segments.py`` keeps the map). It is given all pages of the file, in NFC, as the way before it left them.
"""

from __future__ import annotations

from typing import List

from src.pipelines.cleaning import column_names, hide, repeated_lines, tidy
from src.pipelines.contracts import Clean
from src.pipelines.spec import Cleaning


def chosen(cleaning: Cleaning) -> List[Clean]:
    """The ways that ``cleaning`` asks for, in the order they are done in.

    The first two go by lines, and by the bars between the values of a table, so they come before the spaces are tidied.
    Personal details are looked for last: a number is found more often once an odd space in it is a plain one."""
    ways: List[Clean] = []
    if cleaning.repeated_lines is not None:
        ways.append(repeated_lines.clean)
    if cleaning.column_names:
        ways.append(column_names.clean)
    if cleaning.tidy:
        ways.append(tidy.clean)
    if cleaning.hide:
        ways.append(hide.clean)
    return ways
