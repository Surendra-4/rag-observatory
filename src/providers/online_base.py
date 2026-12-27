"""
Shared base for online (remote API) chat providers.

All online providers — OpenAI/Groq/OpenRouter (OpenAI-compatible), Anthropic,
Gemini — share the same shape: authenticated HTTP, a JSON chat call, an SSE
streaming variant, and a model-listing call. This base captures the common
plumbing (requests, error mapping, SSE line parsing, graceful generate) so the
concrete providers only declare the parts that actually differ.

No third-party SDKs: everything goes through ``requests`` (already a dep).
This keeps the dependency surface flat and the failure modes uniform.

Error mapping (consistent across providers):

* connection refused / timeout, or
  a stream that breaks partway, sends
  an error event or a damaged line,
  or stops before the API's own end  → ProviderUnavailableError (retriable)
* 401 / 403, or a 400 that says the
  key is not valid (Gemini)          → ProviderAuthError (not retriable)
* 404 (unknown model)               → ModelNotFoundError
* 429 / 5xx                          → ProviderUnavailableError (retriable)
* 402, or a 400 or 429 that says the
  account may spend no more          → UsedUpError, which is one too
* other 4xx, or a body not JSON      → ProviderError
* the model wrote nothing, or a
  safety check stopped it            → NoAnswerError

Models change faster than this code. A newer one may refuse a setting an older
one needs (a temperature, the old name of the output limit), or allow less room
for its answer than is asked for, and the provider's 400 says which. So each
provider lists the settings a model may refuse, and the request is changed the
way the 400 asks and sent again: see ``_post_chat``.

Error text reaches the person asking and the log, and it can hold the key
without anyone putting it there, so every message the base builds, logs or
returns goes through ``_scrub`` first.

The person asking is rarely the account's owner. A provider's words are passed
on without the ids of the account the key is on, how much it may use and how much
it has used, and shortened where a sentence or a word ends: cut mid-word, "Please
try again in 6s" lost the wait. An address the admin has chosen (a gateway of their
own) is not named either. All of it is in ``ProviderError.detail``, which the admin
reads where the connection is tested in Settings.
"""

from __future__ import annotations

import copy
import dataclasses
import json
import re
import time
from datetime import datetime
from typing import Any, Callable, Dict, FrozenSet, Iterator, List, Mapping, NamedTuple, Optional, Tuple
from urllib.parse import urlsplit

import requests

from src import where_offered
from src.logging_setup import get_logger
from src.prompting import Turns, messages
from src.providers.base import (
    SHORTER,
    ChatModelConfig,
    ChatNote,
    ConnectionStatus,
    CutShort,
    ModelNotFoundError,
    ModelProvider,
    NoAnswerError,
    ProviderAuthError,
    ProviderError,
    ProviderModel,
    ProviderUnavailableError,
    Trouble,
    Unanswered,
    UsedUpError,
    without_places,
)

logger = get_logger(__name__)

#: A setting a model may refuse: the words that name it in the provider's error,
#: and how to take it out of the request.
Refusable = Tuple[Tuple[str, ...], Callable[[Dict[str, Any]], None]]


@dataclasses.dataclass(frozen=True)
class _Changes:
    """What a request needed changing before a model would take it."""

    left_out: FrozenSet[str] = frozenset()  # settings taken out, by name
    limit_name: Optional[str] = None  # the output limit, under its other name
    limit_cap: Optional[int] = None  # the most room for the answer the model said it allows
    unfloored: bool = False  # only the room the caller asked for, without the floor

    def __str__(self) -> str:
        said = [f"without {name}" for name in sorted(self.left_out)]
        if self.limit_name:
            said.append(f"the output limit as {self.limit_name}")
        if self.limit_cap:
            said.append(f"at most {self.limit_cap} tokens")
        if self.unfloored:
            said.append("only the room asked for")
        return ", ".join(said) or "unchanged"


# What each model turned out to need changed, as ``(provider, base URL, model)
# -> changes``, kept once a request with them has worked, so only the first
# request to a model pays for finding out.
_LEARNED: Dict[Tuple[str, str, str], _Changes] = {}

# How an API says it does not take a setting at all, as opposed to a value of
# it: "Unsupported parameter: 'x'", "'x' is not supported with this model",
# "x: Extra inputs are not permitted", "Unknown name \"x\"", "Unrecognized
# request argument supplied: x", "property 'x' is unsupported", and OpenAI's
# "Unsupported value: 'x' does not support 0.7", which leaving x out answers.
_REFUSAL = (
    r"\b(?:not supported|no longer supported|unsupported|not allowed|not permitted|extra inputs"
    r"|unknown|unrecogni[sz]ed|does not support|cannot find field)"
)
_QUOTES = r"[\\'\"`]*"  # around a name, escaped or not
_NOUN = r"(?:\s+(?:request\s+)?(?:parameters?|values?|names?|fields?|arguments?|propert(?:y|ies))(?:\s+supplied)?)?"

# The names an API gives the output limit in its errors, and how it says the
# limit is more than the model allows.
_LIMIT_WORDS = re.compile(
    r"max_tokens|max_completion_tokens|maxoutputtokens|max_output_tokens|output tokens|completion tokens", re.I,
)
_TOO_LARGE = re.compile(
    r"too large|too high|too big|above (?:the )?max|exceeds? (?:the )?max|greater than (?:the )?max"
    r"|less than or equal to|at most|<=|≤|maximum allowed|supported range|\bdecrease\b|\breduce\b",
    re.I,
)
# The most it allows, where it says: "at most 4096 completion tokens", "less
# than or equal to `8192`", "<= 128000", "8192, which is the maximum allowed",
# "from 1 (inclusive) to 65537 (exclusive)".
_STATED_MAX = (
    re.compile(r"(?:at most|less than or equal to|<=|≤|no more than|maximum (?:allowed |value )?(?:is |of )?)"
               r"\s*[(`'\"]?\s*(\d[\d,]*)", re.I),
    re.compile(r"(\d[\d,]*)[`'\"]?,?\s+which is the maximum", re.I),
    re.compile(r"\bto\s+(\d[\d,]*)\s*\(inclusive\)", re.I),
)
_STATED_BOUND = re.compile(r"\bto\s+(\d[\d,]*)\s*\(exclusive\)", re.I)


def _refuses(text: str, word: str) -> bool:
    """Whether an error says a setting is not taken: it names ``word`` right
    next to a refusal, not in passing ("consider lowering the temperature")."""
    name = rf"(?<![\w.]){re.escape(word)}(?:\.\w+)*(?!\w)"
    named_then_refused = rf"{name}{_QUOTES}\s*:?\s*(?:(?:is|are|was)\s+)?{_REFUSAL}"
    refused_then_named = rf"{_REFUSAL}{_NOUN}\s*:?\s*{_QUOTES}{name}"
    return re.search(f"{named_then_refused}|{refused_then_named}", text, re.I) is not None


def _name_to_use(text: str, current: str, names: Tuple[str, ...]) -> Optional[str]:
    """The output limit's other name, when the error says to use it or refuses the current one."""
    others = [name for name in names if name != current]
    for name in others:  # "Use 'max_completion_tokens' instead."
        if re.search(rf"\buse\s+{_QUOTES}{re.escape(name)}{_QUOTES}\s+instead", text, re.I):
            return name
    return others[0] if len(others) == 1 and _refuses(text, current) else None


def _says_too_large(text: str) -> bool:
    """Whether the error says the output limit asked for is more than the model allows."""
    return _LIMIT_WORDS.search(text) is not None and _TOO_LARGE.search(text) is not None


def _stated_maximum(text: str) -> Optional[int]:
    """The most room the error says the model allows, if it says one number only."""
    found = {int(n.replace(",", "")) for pattern in _STATED_MAX for n in pattern.findall(text)}
    found |= {int(n.replace(",", "")) - 1 for n in _STATED_BOUND.findall(text)}
    return found.pop() if len(found) == 1 else None


def _error_message(error: Any) -> str:
    """``error.message`` from an error object, which every one of these APIs
    sends, in a whole response and in a stream; "" when there is none."""
    message = error.get("message") if isinstance(error, dict) else None
    return message.strip() if isinstance(message, str) else ""


def _provider_says(body: str) -> str:
    """The provider's own explanation in an error body, or "" if it gives none."""
    try:
        return _error_message(json.loads(body).get("error"))
    except (ValueError, AttributeError):  # not JSON, or not an object
        return ""


#: How much of a provider's explanation is passed on. Groq's and OpenAI's limit
#: messages, wait and all, run to about 250 characters.
SAID_LIMIT = 300

# Whose account the key is on, as OpenAI and Groq put it in their limit
# messages: "in organization `org_…`", "in project proj_… organization org-…".
_ACCOUNT_PHRASE = re.compile(
    r"\s+(?:in|for|of)\s+(?:(?:organization|project)\s+[`'\"]?(?:org|proj)[-_][A-Za-z0-9]{6,}[`'\"]?\s*)+", re.I,
)
# The same ids anywhere else. A digit and some length, so that no ordinary word is taken for one.
_ACCOUNT_ID = re.compile(r"[`'\"]?(?<![\w-])(?:org|proj)[-_](?=[A-Za-z0-9]*\d)[A-Za-z0-9]{12,}\b[`'\"]?")


def _without_account(text: str) -> str:
    """``text`` without the ids of the account the key is on."""

    def gap(match: "re.Match[str]") -> str:
        after = text[match.end():match.end() + 1]
        return "" if not after or after in ".,;:!?" else " "

    return _ACCOUNT_ID.sub("[account]", _ACCOUNT_PHRASE.sub(gap, text))


# Whether an error is about how much an account may use.
_ALLOWANCE = re.compile(r"\b(?:rate limit|quota|credits?|balance|per (?:min(?:ute)?|hour|day|month)|[TR]P[MD])\b", re.I)
_NUMBER = r"\$?\d+(?:[.,]\d+)*%?"
# "Limit 8000, Used 7431, Requested 1210", as Groq and OpenAI put it. Gemini: "limit: 20".
_COUNTS = re.compile(
    rf"(?::\s*|,\s*)?\b(?:limit|used|requested|remaining|current|available|balance)\b\s*[:=]?\s*{_NUMBER}"
    rf"(?:\s*[,;]\s*(?:limit|used|requested|remaining|current|available|balance)\b\s*[:=]?\s*{_NUMBER})*", re.I,
)
# "Please try again in 7m12.5s", "retry after 30 seconds".
_WAIT = re.compile(r"\b(?:in|after)\s+(?:\d+(?:\.\d+)?\s*(?:milliseconds?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|h|days?|d)(?![a-z])\s*)+", re.I)
# A number on its own, not one in a name (gpt-oss-120b, llama3.1:8b).
_LONE_NUMBER = re.compile(rf"(?<![\w./:-]){_NUMBER}(?![\w-]*[A-Za-z_])")
# A sentence that is for whoever pays for the account: where to read up on it, whom to ask for more, what to buy.
_FOR_THE_OWNER = re.compile(r"https?://|\b(?:upgrade|billing|sales|response headers|need more tokens)\b", re.I)


def _without_counts(text: str) -> str:
    """``text``, about how much an account may use, without how much that is, how much is gone, or how to
    get more. Sentences that go on about numbers are left out; one that says how long to wait stays."""

    def gap(match: "re.Match[str]") -> str:
        return ", " if re.match(r"\s*,?\s*\w", text[match.end():]) else ""

    text = re.sub(r"(?:\s*,){2,}", ",", _COUNTS.sub(gap, text))
    sentences = re.split(r"(?<=[.!?])\s+", text)
    kept = [said for said in sentences if not _LONE_NUMBER.search(_WAIT.sub("", said)) and not _FOR_THE_OWNER.search(said)]
    return " ".join(kept) or "The limit of the account that this server uses is reached."


# How a provider says that the account may spend no more, by its own code or in words. Anthropic: a 429 with the first code at
# the cap of the account's tier, a 400 with the words at a limit its owner has set
# (https://platform.claude.com/docs/en/api/rate-limits), and a 400 where credit was paid for ahead and is gone. OpenAI: a 429
# with the second code (https://platform.openai.com/docs/guides/error-codes).
_USED_UP_CODES = {"enforced_spend_limit_reached", "insufficient_quota"}
_USED_UP = re.compile(r"\breached your (?:specified )?(?:workspace )?API usage limits\b|\bcredit balance is too low\b", re.I)
# "You will regain access on 2026-09-01 at 00:00 UTC."
_BACK_ON = re.compile(r"\baccess on (\d{4}-\d{2}-\d{2})(?: at (\d{2}:\d{2}) UTC)?")


def _is_used_up(status_code: Optional[int], body: str, said: str) -> bool:
    """Whether an error says that no question will be answered until the account may spend again."""
    try:
        error = json.loads(body).get("error")
    except (ValueError, AttributeError):
        error = None
    codes = [dig(error, "code"), dig(error, "details", "error_code")]
    by_code = any(isinstance(code, str) and code in _USED_UP_CODES for code in codes)
    return status_code == 402 or status_code in (400, 429) and (by_code or _USED_UP.search(said) is not None)


def _back_on(said: str) -> Optional[datetime]:
    """The day it says it answers again, or None if it names none that is still to come."""
    found = _BACK_ON.search(said)
    try:
        day = datetime.fromisoformat(f"{found[1]}T{found[2] or '00:00'}+00:00") if found else None
    except ValueError:  # no day there is
        return None
    return day if day is not None and day.timestamp() > _now() else None


# How a provider says that what it was sent is longer than its model reads.
_TOO_LONG = re.compile(
    r"\b(?:prompt|input|messages?) (?:is|are) too long\b|\bcontext[_ ](?:length|window)\b"
    r"|\bexceeds? the maximum number of tokens\b|\breduce the length of the messages\b", re.I,
)


def _brief(text: str, limit: int = SAID_LIMIT) -> str:
    """``text`` on one line and at most ``limit`` characters long: up to the
    last sentence that fits, or else the last word, with a mark that there was more."""
    text = " ".join(text.split())
    if len(text) <= limit:
        return text
    # One character more: a sentence may end exactly at the limit.
    ends = [found.end() for found in re.finditer(r"[.!?](?=\s)", text[: limit + 1])]
    if ends and ends[-1] > limit // 3:  # not down to a few words when a long sentence follows
        return text[: ends[-1]]
    cut = text.rfind(" ", 0, limit)
    return text[: cut if cut > 0 else limit - 1].rstrip(",;:") + "…"

# Why a model stopped short of an answer, in each provider's own words.
_DECLINED = {"refusal", "content_filter", "safety", "prohibited_content", "blocklist", "recitation", "spii"}
_OUT_OF_ROOM = {"max_tokens", "length", "model_context_window_exceeded"}


def _declined(reason: Optional[str]) -> bool:
    """Whether the model stopped because a safety check turned the answer away."""
    return (reason or "").lower() in _DECLINED


def _ran_out(reason: Optional[str]) -> bool:
    """Whether the model stopped because it had no room left to write in."""
    return (reason or "").lower() in _OUT_OF_ROOM

#: How long a provider that could not be reached is taken to be out of reach still, until it is asked again.
OUT_OF_REACH_S = 300.0

# How Gemini says, with a 400, that a key is not one of its own.
_KEY_NOT_VALID = '"API_KEY_INVALID"'

#: What stands in for a provider's API key in any text that leaves it.
KEY_PLACEHOLDER = "[key removed]"

# How a provider takes out the middle of a key that it quotes: "sk-proj-****wxyz", "sk-p...wxyz".
_MASK = r"[*•#]{2,}|\.{3,}|…|[xX]{4,}"
_MASKED = re.compile(rf"(?<![\w*•#.…-])[\w*•#.…-]*(?:{_MASK})[\w*•#.…-]*")
_PART_OF_A_KEY = 3  # characters: fewer say nothing
_SHARED_WITH_A_KEY = 4  # characters in a row that the key has too, anywhere in what is masked: hardly a word has them

#: The line an OpenAI-style stream closes with, after its last event.
STREAM_DONE = "[DONE]"


def dig(data: Any, *keys: str) -> Any:
    """``data[key][key]...``, or None where a reply does not have it."""
    for key in keys:
        data = data.get(key) if isinstance(data, dict) else None
    return data


class Allowed(NamedTuple):
    """How much a provider says it allows, as it says beside each reply. Numbers and nothing else."""

    at: float  # when it said so, in Unix time
    calls_per_day: Optional[int] = None
    calls_left: Optional[int] = None  # of those
    calls_full_in_s: Optional[float] = None  # until all of them are there again
    tokens_per_minute: Optional[int] = None
    retry_after_s: Optional[float] = None  # with a refusal: when to come back


# Where a provider says it. No other header of a reply is ever read: some hold keys and accounts. Groq alone says what its
# numbers are of, requests a day and tokens a minute (https://console.groq.com/docs/rate-limits, read on 2026-12-25).
_SAID_IN: Dict[str, Dict[str, str]] = {
    "groq": {
        "calls_per_day": "x-ratelimit-limit-requests",
        "calls_left": "x-ratelimit-remaining-requests",
        "calls_full_in_s": "x-ratelimit-reset-requests",
        "tokens_per_minute": "x-ratelimit-limit-tokens",
        "retry_after_s": "retry-after",
    },
}
_A_COUNT = re.compile(r"\d{1,9}", re.A)
# "2m59.56s", "7.66ms", "1d2h".
_A_WAIT = re.compile(r"(?:(\d{1,3})d)?(?:(\d{1,3})h)?(?:(\d{1,4})m)?(?:(\d{1,6}(?:\.\d{1,9})?)s)?(?:(\d{1,6}(?:\.\d{1,9})?)ms)?", re.A)


def _now() -> float:
    """Tests replace it."""
    return time.time()


def _seconds(said: str) -> Optional[float]:
    if _A_COUNT.fullmatch(said):
        return float(said)
    found = _A_WAIT.fullmatch(said)
    if found is None or not said:
        return None
    return float(sum(float(part) * each for part, each in zip(found.groups(), (86_400, 3_600, 60, 1, 0.001)) if part))


def allowed_by(provider: str, headers: Optional[Mapping[str, Any]]) -> Optional[Allowed]:
    """What the named headers of a reply say, and only where what they hold is a number: anything else is passed over."""
    numbers: Dict[str, Any] = {}
    for name, header in _SAID_IN.get(provider, {}).items():
        said = headers.get(header) if headers else None
        if isinstance(said, str):
            numbers[name] = _seconds(said) if name.endswith("_s") else int(said) if _A_COUNT.fullmatch(said) else None
    return Allowed(at=_now(), **numbers) if any(number is not None for number in numbers.values()) else None


def forget_what_models_need() -> None:
    """Start finding out again what each model needs changed (for tests)."""
    _LEARNED.clear()


class HTTPChatProvider(ModelProvider):
    """Base class for remote chat providers driven over HTTP.

    Subclasses set ``capabilities``, ``DEFAULT_BASE_URL``, ``STATIC_MODELS``
    and implement the small set of provider-specific hooks below.
    """

    DEFAULT_BASE_URL: str = ""
    #: A short list of current models: what is offered before a key is saved,
    #: what comes first once the provider's own list is read, and where labels
    #: and descriptions come from. It goes out of date; the live list does not.
    STATIC_MODELS: List[ProviderModel] = []
    #: The least room ever asked for. Models that think before they answer
    #: spend it on both, so the few hundred tokens a short answer needs would
    #: leave them cut off, or with nothing written at all.
    MIN_OUTPUT_TOKENS: int = 4096
    #: The names the API takes for the output limit, where it takes more than
    #: one and a model may refuse either.
    LIMIT_NAMES: Tuple[str, ...] = ()
    #: The parts of a chat request a note keeps apart from its settings.
    NOT_SETTINGS: FrozenSet[str] = frozenset({"model", "messages"})
    #: What gets a streamed answer's tokens counted, where that has to be asked for.
    COUNT_TOKENS: Dict[str, Any] = {}

    def __init__(self, config: ChatModelConfig, *, api_key: Optional[str] = None):
        super().__init__(config, api_key=api_key)
        self.base_url = (config.base_url or self.DEFAULT_BASE_URL).rstrip("/")
        self.request_timeout_s = config.request_timeout_s
        #: What the provider said last of how much it allows. The chat desk goes by it (src/chat_desk.py).
        self.allowed: Optional[Allowed] = None

    # -- provider-specific hooks (override) ---------------------------------- #

    def _auth_headers(self) -> Dict[str, str]:
        raise NotImplementedError

    def _chat_url(self, stream: bool = False) -> str:
        """The chat endpoint URL. ``stream`` is honored by providers (e.g.
        Gemini) that use a different path for streaming."""
        raise NotImplementedError

    def _models_url(self) -> str:
        raise NotImplementedError

    def _build_chat_payload(
        self, system: Optional[str], user: str,
        max_tokens: int, temperature: float, stream: bool,
    ) -> Dict[str, Any]:
        raise NotImplementedError

    def _messages_in(self, request: Dict[str, Any]) -> List[Dict[str, str]]:
        """The messages of a chat request, in order, each with its ``role`` and ``content``."""
        raise NotImplementedError

    def _extract_nonstream_text(self, data: Dict[str, Any]) -> str:
        raise NotImplementedError

    def _extract_stream_delta(self, event: Dict[str, Any]) -> str:
        """Return the text delta from one parsed SSE JSON event ("" if none)."""
        raise NotImplementedError

    def _parse_models(self, data: Dict[str, Any]) -> List[ProviderModel]:
        raise NotImplementedError

    def _hold_to(self, payload: Dict[str, Any], form: Mapping[str, Any]) -> None:
        """Have the API itself see to it that the reply fits ``form``, a JSON schema, where it can."""

    def _refusable(self) -> Dict[str, Refusable]:
        """Settings in the chat payload that some models refuse, by name."""
        return {}

    def _limit_slot(self, payload: Dict[str, Any]) -> Optional[Tuple[Dict[str, Any], str]]:
        """Where the chat payload keeps the output limit: the dict holding it, and its key."""
        for name in ("max_completion_tokens", "max_tokens"):
            if isinstance(payload.get(name), int):
                return payload, name
        return None

    def _chat_headers(self, payload: Dict[str, Any]) -> Dict[str, str]:
        """Headers for a chat request; some settings need one of their own."""
        return self._auth_headers()

    def _finish_reason(self, data: Dict[str, Any]) -> Optional[str]:
        """Why the model stopped, read from a response or one stream event."""
        return None

    def _answered_by(self, data: Any) -> Any:
        """Which model wrote the answer, where a response or stream event says."""
        return None

    def _token_counts(self, data: Any) -> Dict[str, Any]:
        """What a response or stream event says for ``ChatNote.tokens``, None where it does not."""
        return {}

    def _stream_ends(self, event: Any) -> bool:
        """Whether ``event`` is how this API marks a stream as complete: by
        default, an event that says why the model stopped. A stream that stops
        after some words without one was cut off."""
        return isinstance(event, dict) and self._finish_reason(event) is not None

    # -- shared HTTP plumbing ------------------------------------------------ #

    def _scrub(self, text: str) -> str:
        """``text`` with this provider's API key taken out.

        The key gets into error text without anyone putting it there: in a URL
        or header value that ``requests`` quotes, or in an error body that
        repeats the request. ``requests`` quotes a header value with its escapes,
        so a key saved with a stray newline is only found without it. Of a key
        that is hidden whole (``hides_all_of_its_key``) no part is left either.
        """
        key = self._api_key
        if not key or not text:
            return text
        for secret in (key, key.strip()):
            if secret:  # replacing "" would put the placeholder between every letter
                text = text.replace(secret, KEY_PLACEHOLDER)
        return self._without_parts_of(key, text) if self.hides_all_of_its_key else text

    @staticmethod
    def _without_parts_of(key: str, text: str) -> str:
        """``text`` without ``key`` as an error quotes it, escapes and all, and without what a masked one leaves of it."""

        def unless_part_of_it(found: "re.Match[str]") -> str:
            left = [piece.strip(".") for piece in re.split(_MASK, found[0])]
            if any(len(piece) >= _PART_OF_A_KEY and piece in key for piece in left):
                return KEY_PLACEHOLDER
            # A mask of x takes the x that the key begins or ends with to itself, and can leave too little to know it by.
            masked = found[0]
            shared = any(masked[at:at + _SHARED_WITH_A_KEY] in key for at in range(len(masked) - _SHARED_WITH_A_KEY + 1))
            return KEY_PLACEHOLDER if shared else masked

        return _MASKED.sub(unless_part_of_it, text.replace(repr(key)[1:-1], KEY_PLACEHOLDER))

    def _for_whoever_asked(self, text: str, status_code: Optional[int] = None) -> str:
        """The provider's words without what is the admin's business: the account's
        limits, and the address of a server of their own."""
        if status_code in (402, 413, 429) or _ALLOWANCE.search(text):
            counts = "; ".join(found.strip(":, ") for found in _COUNTS.findall(text))
            if counts:  # only these words and numbers: the rest of an error can repeat the prompt
                logger.warning("%s refused a request over a limit of the server's account: %s", self.capabilities.label, counts)
            text = _without_counts(text)
        if self._own_address:
            text = without_places(text)
            for place in filter(None, (urlsplit(self.base_url).netloc, urlsplit(self.base_url).hostname)):
                text = text.replace(place, "[address]")
        return text

    @property
    def _own_address(self) -> bool:
        """Whether requests go to an address the admin has chosen, and not to the provider's own."""
        return self.base_url != self.DEFAULT_BASE_URL.rstrip("/")

    def _out_of_reach(self, exc: Exception, before: str = "") -> ProviderUnavailableError:
        """The error for a request that failed on the way. What ``requests`` says of it names the address."""
        label = self.capabilities.label
        if isinstance(exc, ValueError):  # requests would not send it: a key or an address that cannot be one
            why = f"{label} is not set up right on this server. The admin can test the connection in Settings."
        elif isinstance(exc, requests.exceptions.Timeout):
            why = f"{label} took too long to answer."
        else:
            why = f"{label} cannot be reached right now."
        error = ProviderUnavailableError(f"{before}." if before else why, provider=self.name)
        error.detail = f"{before or f'{label} unreachable'}: {self._scrub(str(exc))}"
        return error

    def _map_status_error(self, status_code: int, body: str) -> ProviderError:
        # Before the message quotes the start of the body: a key cut in two
        # there would no longer match.
        body = self._scrub(body)
        # A 403 or a 429 has more than one cause, and they call for different
        # things: a 403 can be a region the API does not serve or a moderation
        # flag, and a 429 an account out of credit or over its spending limit,
        # which waiting does not fix. The provider's own words say which.
        # Once more: what is read out of the JSON can hold what was written in another way there.
        whole = _without_account(self._scrub(_provider_says(body)))
        said = _brief(self._for_whoever_asked(whole, status_code)) if whole else ""
        refused = f"{self.capabilities.label} refused the request (HTTP {status_code}): {said}"
        error: ProviderError
        if status_code in (401, 403) or (status_code == 400 and _KEY_NOT_VALID in body):
            error = ProviderAuthError(
                refused if status_code == 403 and said
                else f"{self.capabilities.label} rejected the API key (HTTP {status_code}).",
                provider=self.name,
            )
        elif _is_used_up(status_code, body, whole):
            # Whose account, and what it may spend, is the admin's business: they read the provider's words.
            day = _back_on(whole)
            when = f" It says it will answer again on {day.day} {day:%B %Y}, {day:%H:%M} UTC." if day else ""
            error = UsedUpError(
                f"{self.capabilities.label} does not answer this server for now, because what its account may spend is used up.{when}",
                provider=self.name, until=day.timestamp() if day else None,
            )
        elif status_code == 404:
            error = ModelNotFoundError(
                f"{self.capabilities.label}: model {self.config.model!r} not found (HTTP 404).",
                provider=self.name,
            )
        elif status_code == 429 or status_code >= 500:
            error = ProviderUnavailableError(
                refused if status_code == 429 and said
                else f"{self.capabilities.label} temporarily unavailable (HTTP {status_code}).",
                provider=self.name,
            )
        else:
            # The provider's words where it gives any, else the start of what it sent.
            failed = f"{self.capabilities.label} request failed (HTTP {status_code})"
            whole = whole or _without_account(body)
            if not said and not self._own_address:
                said = _brief(whole, 200)
            message = f"{failed}: {said}" if said else f"{failed}."
            if status_code == 400 and _TOO_LONG.search(whole):
                message = f"{message}{'' if message[-1] in '.!?…' else '.'} {SHORTER}"
            error = ProviderError(message, provider=self.name)
        error.status_code, error.body = status_code, body
        if whole and _brief(whole) not in error.message:
            error.detail = f"{error.message} All that it said: {_brief(whole, 1000)}"
        return error

    def _request(self, method: str, url: str, *, json_body=None, stream=False, timeout=None, headers=None):
        if method == "POST":  # every question goes to the model this way: see src/where_offered.py
            where_offered.check()
        headers = headers if headers is not None else self._auth_headers()
        try:
            resp = requests.request(
                method, url, headers=headers, json=json_body, stream=stream,
                timeout=timeout or self.request_timeout_s,
            )
        except requests.exceptions.RequestException as exc:
            # Not chained: a traceback would print the original text, key and all.
            raise self._out_of_reach(exc) from None
        if method == "POST":
            self.allowed = allowed_by(self.name, getattr(resp, "headers", None)) or self.allowed
        if resp.status_code >= 400:
            body = ""
            try:
                body = resp.text
            except Exception:  # pragma: no cover - defensive
                pass
            raise self._map_status_error(resp.status_code, body)
        return resp

    def _trouble_in(self, error: ProviderError) -> Optional[Trouble]:
        """What ``error`` says of the questions to come, or None. A 403 with an explanation and a 400 can be about
        this one question, and a 429 is over in a minute or so."""
        label, status = self.capabilities.label, error.status_code
        if isinstance(error, ProviderAuthError) and status != 403:
            return Trouble(error.message, "Remove the key and save another one, or choose another model.")
        if isinstance(error, UsedUpError):  # not in its own words, which can go on about the request
            what = f"{label} wants to be paid before it answers (HTTP 402)." if status == 402 else error.message
            until = None if error.until is None else time.monotonic() + error.until - _now()
            return Trouble(what, "Add credit, or raise the limit, in the account of its key.", until=until, at_the_provider=True)
        if status == 404:
            return Trouble(error.message, "Choose another model.")
        if isinstance(error, ProviderUnavailableError) and status != 429:
            return Trouble(error.message, "The next question tries it again.", until=time.monotonic() + OUT_OF_REACH_S)
        return None

    def _post_chat(self, payload: Dict[str, Any], *, stream: bool, asked: int, note: Optional[ChatNote] = None):
        """Send a chat request (see :meth:`_send_chat`), and keep in mind whether the provider can be asked at all."""
        try:
            response = self._send_chat(payload, stream=stream, asked=asked, note=note)
        except ProviderError as exc:
            self._trouble = self._trouble_in(exc)
            if note is not None:
                note.error = exc  # the provider did not take the call: the chat desk gives it back
            raise
        self._trouble = None
        return response

    def _send_chat(self, payload: Dict[str, Any], *, stream: bool, asked: int, note: Optional[ChatNote] = None):
        """Send a chat request, changed as far as this model needs.

        A 400 that says in so many words that the model does not take a setting,
        or not under that name, or not that much room for the answer, is
        answered by changing the request that way and asking again. ``asked`` is
        the room the caller asked for, before the floor: what is asked for when
        the model's own maximum cannot be read from the error.

        Each kind of change is made once at most, so a request goes out at most
        two times more than there are kinds of change: as the caller made it,
        once more if the first was built from memory, and once per change. Kinds
        of change: leaving out each setting in ``_refusable``, the limit's other
        name if ``LIMIT_NAMES`` has one, and a lower limit. For the
        OpenAI-compatible providers that is at most 6 requests (7 with a
        ``note``), for Anthropic 5, for Gemini 3. A change is
        remembered for the model only once a request with it has worked, and a
        request built from memory that gets a 400 starts over from the caller's,
        so a wrong lesson does not last.

        When nothing works, the first error is raised: a later one may be about
        our own change, and would mislead. If the last one names nothing we
        changed, though, it is about the request itself, and it is raised. Any
        failure but a 400 says nothing about the request and is raised as it is.

        A ``note`` holds what went out last.
        """
        key = (self.name, self.base_url, self.config.model)
        remembered = _LEARNED.get(key)
        changes = remembered or _Changes()
        first: Optional[ProviderError] = None
        while True:
            request = self._changed(payload, changes, asked)
            if note is not None:
                note.messages = self._messages_in(request)
                note.settings = {name: value for name, value in request.items() if name not in self.NOT_SETTINGS}
            try:
                response = self._request(
                    "POST", self._chat_url(stream=stream), json_body=request, stream=stream,
                    headers=self._chat_headers(request),
                )
            except ProviderError as exc:
                if exc.status_code != 400:
                    raise
                if remembered is not None:
                    logger.info("%s refused %s for %s; starting over without it",
                                self.capabilities.label, remembered, self.config.model)
                    _LEARNED.pop(key, None)
                    remembered, changes = None, _Changes()
                    continue
                first = first or exc
                more = self._answer(exc.body, request, changes, asked)
                if more is None:
                    raise first if self._names_a_change(exc.body, changes) else exc
                changes = more
                continue
            if changes != _Changes() and changes != _LEARNED.get(key):
                _LEARNED[key] = changes
                logger.info("%s takes requests for %s %s; remembered", self.capabilities.label, self.config.model, changes)
            return response

    def _changed(self, payload: Dict[str, Any], changes: _Changes, asked: int) -> Dict[str, Any]:
        """A copy of the caller's request with ``changes`` made."""
        request = copy.deepcopy(payload)
        refusable = self._refusable()
        for name in changes.left_out & set(refusable):
            refusable[name][1](request)
        slot = self._limit_slot(request)
        if slot is not None:
            holder, name = slot
            if changes.limit_name and changes.limit_name != name:
                holder[changes.limit_name] = holder.pop(name)
                name = changes.limit_name
            if changes.unfloored:
                holder[name] = min(holder[name], asked)
            if changes.limit_cap:
                holder[name] = min(holder[name], changes.limit_cap)
        return request

    def _answer(self, said: str, request: Dict[str, Any], changes: _Changes, asked: int) -> Optional[_Changes]:
        """``changes`` plus what a 400 asks for; None if it asks for nothing not yet done."""
        more = changes
        refused = set()
        for name, (words, leave_out) in self._refusable().items():
            if name in changes.left_out or not any(_refuses(said, word) for word in words):
                continue
            trial = copy.deepcopy(request)
            leave_out(trial)
            if trial != request:  # only what the request holds
                refused.add(name)
        if refused:
            more = dataclasses.replace(more, left_out=changes.left_out | refused)
        slot = self._limit_slot(request)
        if slot is not None:
            holder, name = slot
            other = None if changes.limit_name else _name_to_use(said, name, self.LIMIT_NAMES)
            if other:
                more = dataclasses.replace(more, limit_name=other)
            lowered = changes.limit_cap is not None or changes.unfloored
            if not lowered and _says_too_large(said):
                cap = _stated_maximum(said)
                if cap is not None and 0 < cap < holder[name]:
                    more = dataclasses.replace(more, limit_cap=cap)
                elif asked < holder[name]:
                    more = dataclasses.replace(more, unfloored=True)
        if more == changes:
            return None
        logger.info("%s asks again for %s: %s", self.capabilities.label, self.config.model, more)
        return more

    def _names_a_change(self, said: str, changes: _Changes) -> bool:
        """Whether an error names a setting ``changes`` touched."""
        refusable = self._refusable()
        words = [word for name in changes.left_out if name in refusable for word in refusable[name][0]]
        if any(re.search(rf"(?<![\w.]){re.escape(word)}(?!\w)", said, re.I) for word in words):
            return True
        limit_changed = changes.limit_name is not None or changes.limit_cap is not None or changes.unfloored
        return limit_changed and _LIMIT_WORDS.search(said) is not None

    def _json(self, response) -> Any:
        """The response's JSON. A body that is not JSON, such as a proxy's page or
        whatever the wrong base URL serves, is a ``ProviderError``."""
        try:
            return response.json()
        except ValueError:  # requests' JSONDecodeError is one
            raise ProviderError(
                f"{self.capabilities.label} answered with something that is not JSON. Is the base URL right?",
                provider=self.name,
            ) from None

    def _note_reply(self, note: Optional[ChatNote], data: Any) -> None:
        """Keep what a response, or one event of a stream, says about the answer."""
        if note is None:
            return
        reason, model = self._finish_reason(data), self._answered_by(data)
        if isinstance(reason, str) and reason:
            note.stop_reason = self._scrub(reason)
        if isinstance(model, str) and model:
            note.model = self._scrub(model)
        note.tokens.update({name: count for name, count in self._token_counts(data).items() if isinstance(count, int)})

    def _nothing_written(self, reason: Optional[str]) -> NoAnswerError:
        """What to tell someone when the model stopped without an answer."""
        label, declined = self.capabilities.label, _declined(reason)
        if declined:
            message = f"{label} declined to answer this question."
        elif _ran_out(reason):
            message = f"{label} ran out of room before it wrote an answer. Try a shorter question or fewer passages."
        else:
            message = f"{label} returned an empty answer."
        return NoAnswerError(message, provider=self.name, declined=declined)

    def _iter_sse_json(self, response) -> Iterator[Any]:
        """Yield the JSON of each ``data:`` SSE line, and ``STREAM_DONE`` for
        the ``[DONE]`` line, where the stream ends.

        Comment lines (``:``), ``event:`` names and blank lines carry no data
        and are passed over; APIs send them to keep a slow stream open. Every
        event these APIs document is one line of JSON, so a ``data:`` line that
        is not means the stream was damaged and words may be missing: that, and
        a connection that breaks partway, is a ``ProviderUnavailableError``, so
        the stream's caller gets a plain error, not whatever ``requests`` raised.
        """
        partway = f"{self.capabilities.label} stopped sending partway through the answer"
        try:
            for raw in response.iter_lines():
                if not raw:
                    continue
                line = raw.decode("utf-8") if isinstance(raw, (bytes, bytearray)) else raw
                if not line.startswith("data:"):
                    continue
                payload = line[len("data:"):].strip()
                if payload == STREAM_DONE:
                    yield STREAM_DONE
                    return
                if not payload:
                    continue
                try:
                    event = json.loads(payload)
                except json.JSONDecodeError:
                    raise ProviderUnavailableError(f"{partway}: part of it could not be read.", provider=self.name) from None
                yield event
        except requests.exceptions.RequestException as exc:
            # Not chained, as in _request: the original text may hold the key.
            raise self._out_of_reach(exc, partway) from None

    # -- public interface ---------------------------------------------------- #

    def validate_connection(self) -> ConnectionStatus:
        import time

        if not self._api_key:
            return ConnectionStatus(
                ok=False, provider=self.name,
                message=f"No API key configured for {self.capabilities.label}.",
            )
        t0 = time.perf_counter()
        try:
            resp = self._request("GET", self._models_url(), timeout=10)
            models = self._parse_models(self._json(resp))
            return ConnectionStatus(
                ok=True, provider=self.name,
                message=f"Connected to {self.capabilities.label}" if models else self._lists_none(),
                models_available=len(models),
                latency_ms=(time.perf_counter() - t0) * 1000,
            )
        except ProviderError as exc:
            return ConnectionStatus(ok=False, provider=self.name, message=self._scrub(exc.for_admin))

    def _lists_none(self) -> str:
        """What to say of a server that answered, but with no model in its list."""
        return f"{self.capabilities.label} answered, but listed no chat models. Is the base URL right?"

    def list_models(self) -> List[ProviderModel]:
        """Live models when a key is set; otherwise the static curated catalog.

        When a key is present we hit the API and enrich each live id with any
        static metadata (context window, multilingual flag) we know about. The
        ones on the static list come first, in its order; the rest follow by
        name, so a long list still opens on a sensible choice. Where the API gives
        none, ``list_problem`` says why.
        """
        self.list_problem = None
        if not self._api_key:
            return list(self.STATIC_MODELS)
        try:
            resp = self._request("GET", self._models_url(), timeout=15)
            live = self._parse_models(self._json(resp))
        except ProviderError as exc:
            why = self._scrub(exc.for_admin)
            logger.warning(
                "list_models for %s failed, using static catalog (%s, HTTP %s)", self.name, type(exc).__name__, exc.status_code,
            )
            self.list_problem = f"This is the list this version came with, because the current one could not be fetched. {why}"
            return list(self.STATIC_MODELS)
        if not live:
            self.list_problem = self._lists_none()
        place = {m.id: i for i, m in enumerate(self.STATIC_MODELS)}
        return sorted(self._merge_static_metadata(live), key=lambda m: (place.get(m.id, len(place)), m.id))

    def _merge_static_metadata(self, live: List[ProviderModel]) -> List[ProviderModel]:
        static_by_id = {m.id: m for m in self.STATIC_MODELS}
        merged: List[ProviderModel] = []
        for m in live:
            ref = static_by_id.get(m.id)
            if ref is None:
                merged.append(m)
                continue
            merged.append(dataclasses.replace(
                m,
                label=m.label or ref.label,
                context_window=m.context_window or ref.context_window,
                supports_tools=ref.supports_tools,
                multilingual=ref.multilingual,
                description=ref.description,
            ))
        return merged

    def complete(
        self,
        prompt: str,
        context: Optional[List[str]] = None,
        max_tokens: int = 512,
        temperature: float = 0.7,
        *,
        history: Turns = (),
        note: Optional[ChatNote] = None,
    ) -> str:
        """The model's answer. Raises ``ProviderError`` on any failure, and
        ``NoAnswerError`` when the model wrote nothing or was declined partway."""
        self._require_api_key()
        payload = self._build_chat_payload(*messages(prompt, context, history), max_tokens, temperature, stream=False)
        return self._whole(payload, max_tokens, note)

    def reply(
        self, system: str, user: str, *, form: Optional[Mapping[str, Any]] = None,
        max_tokens: int = 512, temperature: float = 0.2, note: Optional[ChatNote] = None,
    ) -> str:
        """The model's reply to a system part and a user part of the caller's own: what the chat desk asks with
        (src/chat_desk.py). ``form`` is a JSON schema, and whether the reply fits it is for the caller to see: not every
        API and model can be held to one. Raises as :meth:`complete` does."""
        self._require_api_key()
        payload = self._build_chat_payload(system, user, max_tokens, temperature, stream=False)
        if form is not None:
            self._hold_to(payload, form)
        return self._whole(payload, max_tokens, note)

    def _whole(self, payload: Dict[str, Any], max_tokens: int, note: Optional[ChatNote]) -> str:
        data = self._json(self._post_chat(payload, stream=False, asked=max_tokens, note=note))
        self._note_reply(note, data)
        text = self._extract_nonstream_text(data).strip()
        reason = self._finish_reason(data)
        # A model stopped by a safety check partway leaves a fragment, and
        # the providers say to discard it.
        if not text or _declined(reason):
            raise self._nothing_written(reason)
        return CutShort(text) if _ran_out(reason) else text

    def generate(
        self,
        prompt: str,
        context: Optional[List[str]] = None,
        max_tokens: int = 512,
        temperature: float = 0.7,
        *,
        history: Turns = (),
        note: Optional[ChatNote] = None,
    ) -> str:
        """Complete answer for the answer box. Never raises, so /ask never 500s:
        a model that wrote nothing gets its reason, a failure an error string."""
        try:
            return self.complete(prompt, context, max_tokens, temperature, history=history, note=note)
        except ProviderError as exc:
            if note is not None:
                note.error = exc
            if isinstance(exc, NoAnswerError):
                return Unanswered(exc.message, exc)
            message = self._scrub(exc.message)
            # Not the message: it can quote the provider's reply, which may repeat the prompt.
            logger.error("%s generate failed (%s, HTTP %s)", self.name, type(exc).__name__, exc.status_code)
            return Unanswered(f"[Error communicating with {self.capabilities.label}: {message}]", exc)

    def stream_generate(
        self,
        prompt: str,
        context: Optional[List[str]] = None,
        max_tokens: int = 512,
        temperature: float = 0.7,
        *,
        history: Turns = (),
        note: Optional[ChatNote] = None,
    ) -> Iterator[str]:
        """Yield tokens as they arrive, and an empty ``CutShort`` at the end if
        the model ran out of room. Raises ProviderError on failure (callers
        emit an error event), including a stream that stops after some words
        without the API's own end, and NoAnswerError when the model stops with
        nothing written (declined, or out of room) or is declined partway."""
        self._require_api_key()
        payload = self._build_chat_payload(*messages(prompt, context, history), max_tokens, temperature, stream=True)
        if note is not None:
            payload.update(self.COUNT_TOKENS)
        resp = self._post_chat(payload, stream=True, asked=max_tokens, note=note)
        if note is not None:
            yield ""
        wrote, finished, reason = False, False, None
        for event in self._iter_sse_json(resp):
            finished = finished or self._stream_ends(event)
            if not isinstance(event, dict):
                continue
            self._note_reply(note, event)
            # Once a stream has begun, a failure comes as an event holding an
            # error object, not as a status.
            if isinstance(event.get("error"), dict):
                whole = _without_account(self._scrub(_error_message(event["error"])))
                said = _brief(self._for_whoever_asked(whole)) if whole else "no reason given"
                raise ProviderUnavailableError(
                    f"{self.capabilities.label} stopped partway through the answer: {said}", provider=self.name,
                )
            reason = self._finish_reason(event) or reason
            delta = self._extract_stream_delta(event)
            if delta:
                wrote = True
                yield delta
        # Stopped by a safety check after some words: the caller shows the
        # reason in place of the fragment.
        if not wrote or _declined(reason):
            raise self._nothing_written(reason)
        # The connection closed before the API's own end of the stream (a
        # proxy's time limit, say, or a server restarting): the words so far
        # are not the whole answer.
        if not finished:
            raise ProviderUnavailableError(
                f"{self.capabilities.label} stopped sending partway through the answer.", provider=self.name,
            )
        if _ran_out(reason):
            yield CutShort()
