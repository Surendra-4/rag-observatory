"""
List prices of chat models, each with the page it was read on and the day.

They serve for an estimate under an answer. A list price leaves out what makes a call cheaper (a provider that has
the beginning of the prompt still at hand) or free (its free plan). A model that is not here has no price, and none is
guessed. To change one, read it on its page and change the day with it.

OpenRouter's are missing: nobody has read them. A model that runs on one's own machine has no list price.
"""

from __future__ import annotations

import re
from typing import Dict, NamedTuple, Optional, Tuple

_READ_ON = "2026-12-25"
_GROQ = "https://console.groq.com/docs/model/"
_OPENAI = "https://developers.openai.com/api/docs/pricing"
_ANTHROPIC = "https://platform.claude.com/docs/en/about-claude/pricing"
_GEMINI = "https://aistudio.google.com/docs/pricing"


class Price(NamedTuple):
    """In US dollars for a million tokens. What a model writes includes its thinking."""

    read: float
    wrote: float
    page: str
    up_to: Optional[int] = None  # the longest prompt, in tokens, that it holds for: a longer one costs more
    day: str = _READ_ON


PRICES: Dict[str, Dict[str, Price]] = {
    "groq": {
        "openai/gpt-oss-120b": Price(0.33, 0.71, _GROQ + "openai/gpt-oss-120b"),
        "openai/gpt-oss-20b": Price(0.17, 0.36, _GROQ + "openai/gpt-oss-20b"),
    },
    "openai": {
        "gpt-6.3-astra": Price(8.00, 40.00, _OPENAI, up_to=272_000),
        "gpt-6.2-sol": Price(2.00, 10.00, _OPENAI, up_to=272_000),
        "gpt-6.1-terra": Price(1.00, 5.00, _OPENAI, up_to=272_000),
        "gpt-6-luna": Price(0.10, 0.50, _OPENAI, up_to=272_000),
    },
    "anthropic": {
        "claude-fable-5-2": Price(8.00, 40.00, _ANTHROPIC),
        "claude-opus-5-6": Price(4.00, 20.00, _ANTHROPIC),
        "claude-opus-5-5": Price(4.00, 20.00, _ANTHROPIC),
        "claude-sonnet-5-6": Price(2.00, 10.00, _ANTHROPIC),
        "claude-sonnet-5-5": Price(2.00, 10.00, _ANTHROPIC),
        "claude-haiku-5-5": Price(0.10, 0.50, _ANTHROPIC, up_to=100_000),
    },
    "gemini": {
        "gemini-4-carbon": Price(4.00, 20.00, _GEMINI),
        "gemini-4-neon": Price(3.00, 15.00, _GEMINI),
        "gemini-4-hydrogen": Price(1.50, 7.50, _GEMINI),
        "gemini-3.5-flash-lite": Price(0.30, 2.50, _GEMINI),
    },
}

# "gpt-6.2-sol-2026-11-05" is how a provider names the version of "gpt-6.2-sol" that answered.
_DATED = re.compile(r"-(?:\d{4}-\d{2}-\d{2}|\d{8})$")


def cost(provider: str, model: Optional[str], read: int, wrote: int) -> Optional[Tuple[float, str]]:
    """What a call cost by the list, in US dollars, and the day the price was read. None: it is not known."""
    listed = PRICES.get(provider, {})
    price = listed.get(model or "") or listed.get(_DATED.sub("", model or ""))
    if price is None or (price.up_to is not None and read > price.up_to):
        return None
    return (read * price.read + wrote * price.wrote) / 1_000_000, price.day
