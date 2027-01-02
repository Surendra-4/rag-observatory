"""
Where the chat model may be used, and so where answers and new accounts are offered.

The company of a chat model offers its service only in the places it lists, and whoever runs a server answers for who
uses it there. So whoever runs one may name the request header in which its host tells the country a visitor is in, and
list the countries where the chat model may be used (``RAG_LLM__COUNTRY_HEADER``, ``RAG_LLM__COUNTRIES``), and, for a
country where a part is left out, the header that tells the part and the parts that are left out
(``RAG_LLM__REGION_HEADER``, ``RAG_LLM__REGIONS_LEFT_OUT``). For a request from anywhere else no chat model is asked and
no account is made. All else stays open. With nothing set there is no check, and nothing is read from a request.

**One function decides**, :func:`offered_to`, from the headers of a request and nothing else. What it said is kept for as
long as the request is answered (:func:`decide_for`, called by ``src/api/middleware.py``), for code that has no request at
hand: every chat provider calls :func:`check` before it sends a question (``src/providers``), so no caller can reach a
model without it. Routes call it earlier, so that nothing is counted against a limit for a question that is refused. Where
the headers cannot be read, as where no request is being answered, the answer is no. A thread that a request starts has
to be given its context (``contextvars.copy_context``): else it is refused too.

**The header has to be one that the host itself sets**, over whatever the visitor sends. One that a visitor can set
would make the check worth nothing.

The country is used for this decision and is kept nowhere: not with an account or a question, and not in a log.
"""

from __future__ import annotations

import contextvars
import logging
import re
from typing import Optional, Tuple

from starlette.datastructures import Headers

from src.config import LLMSettings, get_settings
from src.refused import Refused

CODE = "not_offered_here"
#: "Unavailable For Legal Reasons": nothing is wrong with the request, and no account or permission changes the answer.
STATUS = 451
ANSWERS = (
    "Answers aren’t offered where you are, because the chat model’s company doesn’t offer its service there. "
    "How it works and Findings are still open."
)
ACCOUNTS = "Accounts aren’t offered where you are. How it works and Findings are still open."

_REGION = re.compile(r"[A-Z0-9]{1,3}")

#: What :func:`offered_to` said of the request that is being answered. None where no request is, or none was looked at.
_here: "contextvars.ContextVar[Optional[bool]]" = contextvars.ContextVar("where_offered", default=None)


class NotOffered(Refused):
    """The chat model is not to be asked, or an account not to be made, from where the request comes. A ``Refused``, so
    that a stage of a search that would have asked the model goes on without it, and says why."""

    def __init__(self, message: str = ANSWERS):
        super().__init__(message, code=CODE, status=STATUS)


def in_use(llm: Optional[LLMSettings] = None) -> bool:
    """Whether this server checks where a request comes from: the header's name and the countries are both set."""
    llm = llm or get_settings().llm
    return bool(llm.country_header and llm.countries)


def offered_to(headers: Headers) -> bool:
    """Whether a request with these headers comes from where the chat model may be used: the one decision."""
    llm = get_settings().llm
    if not in_use(llm):
        return True
    country = _only(headers, llm.country_header)
    if country not in llm.countries.split(","):
        return False
    left_out = {code for code in llm.regions_left_out.split(",") if code.startswith(f"{country}-")}
    if not left_out:
        return True
    region = _only(headers, llm.region_header)
    if region is None:
        return False
    region = region.removeprefix(f"{country}-")  # a host may tell the whole ISO 3166-2 code or its second part
    return _REGION.fullmatch(region) is not None and f"{country}-{region}" not in left_out


def _only(headers: Headers, name: Optional[str]) -> Optional[str]:
    """What the one header of this name holds, in upper case. None where there is none, or it is empty, or there are
    several: then the host has not written over what the visitor sent."""
    values = headers.getlist(name) if name else []
    value = values[0].strip().upper() if len(values) == 1 else ""
    return value or None


def decide_for(headers: Headers) -> "contextvars.Token[Optional[bool]]":
    """Decide for the request that begins, and keep the answer until :func:`forget` is given back what this gives."""
    return _here.set(offered_to(headers))


def forget(decided: "contextvars.Token[Optional[bool]]") -> None:
    _here.reset(decided)


def offered_here() -> bool:
    """Whether the chat model may be used for the request that is being answered."""
    return not in_use() or _here.get() is True


def check(message: str = ANSWERS) -> None:
    """Raise :class:`NotOffered` unless :func:`offered_here`."""
    if not offered_here():
        raise NotOffered(message)


# As dependencies of a route. Each comes before what counts the request, so that a refused one is not counted. Not
# ``def`` but ``async def``: FastAPI would take a thread for each of the former.
async def answers_here() -> None:
    check()


async def accounts_here() -> None:
    check(ACCOUNTS)


def to_say_at_the_start() -> Optional[Tuple[int, str]]:
    """What the log of a server that starts says about this, as a level and a sentence. No country is named."""
    llm = get_settings().llm
    if not in_use(llm):
        if not (llm.country_header or llm.countries or llm.regions_left_out):
            return None
        return logging.WARNING, (
            "Nobody is refused for where they are: that takes both RAG_LLM__COUNTRY_HEADER and RAG_LLM__COUNTRIES."
        )
    if llm.regions_left_out and not llm.region_header:
        return logging.WARNING, (
            "RAG_LLM__REGION_HEADER is not set, so whoever is in a country with a part left out "
            "(RAG_LLM__REGIONS_LEFT_OUT) is refused."
        )
    return logging.INFO, (
        "Answers and new accounts are offered only where the header that RAG_LLM__COUNTRY_HEADER names says one of "
        f"the {len(llm.countries.split(','))} countries in RAG_LLM__COUNTRIES."
    )
