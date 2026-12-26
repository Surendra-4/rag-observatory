"""
E-mail addresses, phone numbers and card numbers are replaced in the passages (*masking*), each by a word that says what
stood there.

**It misses many.** It finds common forms by patterns and knows nothing of what a text means. It does not find names, streets
or dates of birth, nor "ann at example dot com", nor a number written in words, broken by the end of a page, or without
anything that marks it as a phone number ("call 555 1234"). The words for people have to say so.

**It hides nothing on the server.** The passages of a pipeline are made without these details. The text of the file and the
passages of the library stay as they are, and a question that goes through another pipeline finds them.
"""

from __future__ import annotations

import re
from bisect import bisect_left
from typing import Dict, List, Sequence, Set, Tuple

from src.pipelines.contracts import Edit
from src.pipelines.spec import Cleaning

#: What stands in the place of each.
INSTEAD: Dict[str, str] = {"email": "[e-mail address]", "phone": "[phone number]", "card": "[card number]"}

# Bounded everywhere, so that no text takes longer than its length.
_EMAIL = re.compile(r"(?<![\w.+%'-])[\w+%'][\w.+%'-]{0,63}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}")
_CARD = re.compile(r"(?<![\w.,-])\d(?:[ -]?\d){12,18}(?![\w-]|[.,]\d)")
_DIGITS = re.compile(r"(?<![\w.,/+-])(?:\+\s?|\()?\d[\d \u00a0\u202f()./\u2010\u2011\u2013-]{3,28}\d(?![\w]|[.,/-]\d)")
# What says that a phone number follows, in English, German and French.
_CALLED = re.compile(
    r"\b(?:tel|telephone|telefon|phone|fon|mobile|mobil|cell|fax|handy|t\u00e9l\u00e9phone|t\u00e9l)\b"
    r"[.:]?\s{0,3}(?:no\.?|number|nr\.?)?[:.]?\s{0,3}$", re.IGNORECASE,
)
_AS_IN_AMERICA = re.compile(r"(?:1[ .-])?(?:\(\d{3}\)\s?|\d{3}[ .-])\d{3}[ .-]\d{4}")
_A_DATE = re.compile(r"(?<!\d)(?:\d{1,2}([./-])\d{1,2}\1(?:19|20)\d\d|(?:19|20)\d\d-\d\d-\d\d)(?!\d)")
_A_FRACTION = re.compile(r"\d+[.,]\d+")


def clean(pages: Sequence[str], cleaning: Cleaning) -> List[List[Edit]]:
    return [_of_a_page(page, set(cleaning.hide)) for page in pages]


def _of_a_page(text: str, kinds: Set[str]) -> List[Edit]:
    mails = [one.span() for one in _EMAIL.finditer(text)] if "email" in kinds else []
    # Card numbers are looked for in any case, so that none is called a phone number.
    cards = [one.span() for one in _CARD.finditer(text) if _adds_up(one[0]) and not _meets(mails, *one.span())]
    taken = sorted(mails + cards)
    phones = [
        one.span() for one in _DIGITS.finditer(text)
        if _is_a_phone_number(one[0], text[max(one.start() - 24, 0):one.start()]) and not _meets(taken, *one.span())
    ] if "phone" in kinds else []
    found = [(mails, "email"), (cards if "card" in kinds else [], "card"), (phones, "phone")]
    return sorted(Edit(start, end, INSTEAD[kind]) for spans, kind in found for start, end in spans)


def _meets(taken: Sequence[Tuple[int, int]], start: int, end: int) -> bool:
    """Whether a stretch has anything in common with those in ``taken``, which are in order and apart from each other."""
    last = bisect_left(taken, (end, 0)) - 1
    return last >= 0 and taken[last][1] > start


def _adds_up(number: str) -> bool:
    """Whether the last digit is the one that the others ask for, as on every card (Luhn). One number in ten has it by chance."""
    digits = [int(digit) for digit in reversed(number) if digit.isdigit()]
    return len(set(digits)) > 1 and sum(digit if n % 2 == 0 else sum(divmod(2 * digit, 10)) for n, digit in enumerate(digits)) % 10 == 0


def _is_a_phone_number(number: str, before: str) -> bool:
    digits = "".join(digit for digit in number if digit.isdigit())
    if _A_DATE.search(number) or _A_FRACTION.fullmatch(number) or not 5 <= len(digits) <= 15:
        return False
    if _CALLED.search(before):
        return True
    return len(digits) >= 8 and (number.startswith(("+", "00", "0", "(0")) or _AS_IN_AMERICA.fullmatch(number) is not None)
