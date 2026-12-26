"""
What is done to a question by rules, without a model: ``clean_up``, ``abbreviations`` and ``route``.

Nothing is guessed. Where a rule could be wrong it does nothing, so a question may keep a "please" and never loses a word
that says what it is about. Words of courtesy go only from its beginning and its end; what is written in another form is
put in that form beside it, at the end, so that a passage with either is found. Doing any of the three twice changes no more
than doing it once.

The words of courtesy and the names of months are English. A greeting is known in seven languages.
"""

from __future__ import annotations

import calendar
import re
import unicodedata
from typing import Dict, List, Optional, Tuple

import numpy as np

from src.pipelines.contracts import PassageSet, Route
from src.pipelines.spec import Question

# --------------------------------------------------------------------------- #
# Characters and words
# --------------------------------------------------------------------------- #

#: Characters that nobody sees, and halves of characters. The two joiners (U+200C, U+200D) stay: Persian is written with them.
_UNSEEN = re.compile("[\x00\u200b\u200e\u200f\ufeff\u202a-\u202e\u2066-\u2069\ud800-\udfff]")
_CONTROL = re.compile("[\x01-\x1f\x7f-\x9f]")
#: A character that makes a longer word of the one beside it. Not those of scripts that put no space between words.
_JOINS = re.compile(r"[^\W\u0e00-\u0e7f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]")


def plain(text: str) -> str:
    """``text`` in one line: one form of each character, single spaces, and nothing that cannot be seen."""
    return " ".join(unicodedata.normalize("NFC", _CONTROL.sub(" ", _UNSEEN.sub("", text))).split())


def _found(pattern: str, text: str, *, any_case: bool = True) -> List[Tuple[int, int]]:
    """Where ``pattern`` stands in ``text`` as words of its own. What is beside it is looked at afterwards: as a part of the
    pattern it would take Python longer to make than all the rest here takes to run."""
    looked, found, at = re.compile(pattern, re.IGNORECASE if any_case else 0), [], 0
    while match := looked.search(text, at):
        start, end = match.span()
        if (start and _JOINS.match(text, start - 1)) or _JOINS.match(text, end):
            at = start + 1
        else:
            found.append((start, end))
            at = end
    return found


def _stands_in(words: str, text: str) -> bool:
    """Whether ``words`` stand in ``text``, both of them plain."""
    return words.casefold() in text.casefold() and bool(_found(re.escape(words), text))


def _with_beside(question: str, added: List[str]) -> str:
    return f"{question} ({'; '.join(added)})" if added else question


# --------------------------------------------------------------------------- #
# Cleaning up
# --------------------------------------------------------------------------- #

_ASKING = r"(?:what|when|where|who|whom|whose|why|how|which|if|whether)(?:['’]s)?"
_BEGINS = (
    rf"(?:{_ASKING}|is|are|was|were|do|does|did|can|could|would|will|should|has|have|please|tell|let|i|i['’]d|i['’]m|so|um|uh)\b"
)
_THANKS = r"(?:please|cheers|(?:thanks|thank\ you)(?:\ (?:a\ lot|so\ much|very\ much|in\ advance))?)"
#: Each of them goes only before a word that a question or a request begins with, so that "Hello, World!" stays. A greeting
#: without a comma may be what the question is about ("Hi is a word in which language?"), so what follows it is held to less.
_OPENING = re.compile(rf"""
    (?:hi|hello|hey|good\ (?:morning|afternoon|evening))(?:\ there)?
    (?: \s*[,.!]+\s* (?= {_BEGINS} ) | \s+ (?= (?:{_ASKING}|(?:can|could|would|will)\ you|please|tell\ me|i|i['’]d|i['’]m)\b ) )
  | (?:um+|uh+m?|erm|hmm+|so|well|ok|okay|right) \s*(?:,|…|\.\.+)\s* (?= {_BEGINS} )
  | please,?\s+ (?= (?:{_ASKING}|is|are|do|does|can|could|tell|let|i|list|show|find|give|explain|compare|summari[sz]e
                      |describe|look|search|name|count)\b )
  | (?: (?:(?:can|could|would|will)\ you\ (?:please\ |kindly\ )?)?tell\ me
      | i\ (?:want|need|would\ like)\ to\ know | i['’]d\ like\ to\ know )
    (?:,?\ please)?,?\s+ (?= (?:{_ASKING}|about|more|the|this|that|these|those|my|our|your|their)\b )
  | (?: (?:(?:can|could|would|will)\ you\ (?:please\ |kindly\ )?)?let\ me\ know | do\ you\ (?:happen\ to\ )?know
      | i\ wonder | i\ (?:am|was)\ wondering | i['’]m\ wondering )
    (?:,?\ please)?,?\s+ (?= {_ASKING}\b )
""", re.IGNORECASE | re.VERBOSE)
_CLOSING = re.compile(rf"(?:\s*,\s*{_THANKS}|(?<=[.?!…])\s*{_THANKS}(?=\s*[.?!]*$))+\s*([.?!]*)$", re.IGNORECASE)
#: "Which word is polite: sorry, thanks, please?" After a colon or a quotation mark the last words may be what it is about.
_NAMES_WORDS = re.compile("[:\"“”„«»]")


def clean_up(question: str, how: Question) -> str:
    """The question without words of courtesy around it, and with its dates in one form: "1 March 2024". A date in numbers
    alone stays, since a table may hold it so, and gets that form beside it, if it can be read in one way only."""
    text = plain(question)
    if not re.search(r"\w", text):
        return question
    before = None
    while text != before:
        before = text
        opening = _OPENING.match(text)
        text = text[opening.end():] if opening else text
        closed = text if _NAMES_WORDS.search(text) else _CLOSING.sub(_ending, text)
        text = closed if re.search(r"\w", closed) else text  # thanks alone stay
    text = _in_words(text)
    dates = dict.fromkeys(date for date in map(_of_numbers, _NUMBERS.finditer(text)) if date)
    return _with_beside(text, [date for date in dates if not _stands_in(date, text)])


def _ending(match: re.Match[str]) -> str:
    """The question keeps the mark it ends with."""
    return "" if match.string[:match.start()].endswith((".", "?", "!", "…")) else match.group(1)


# ---- Dates ---- #

_MONTH = (
    r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?"
    r"|nov(?:ember)?|dec(?:ember)?)"
)
_NUMBER_OF = {name[:3].lower(): number for number, name in enumerate(calendar.month_name) if number}
_THE = r"(?:the\s+(?=\d+(?:st|nd|rd|th)))?"
#: "1st of March, 2024" or "March 1st, 2024", in one pattern, so that each month belongs to one date. A day and a month
#: without a year count only with "1st" or "of": "May 5 people live here?" has no date in it.
_WRITTEN = re.compile(
    rf"(?<![\w./–-])(?:{_THE}(\d{{1,2}})(st|nd|rd|th)?\s+(of\s+)?({_MONTH})\b(?:\.(?=\s+[12]\d{{3}}))?"
    rf"|({_MONTH})\b\.?\s+{_THE}(\d{{1,2}})(st|nd|rd|th)?(?!\w))(?:,?\s+([12]\d{{3}}))?(?![\w-])", re.IGNORECASE,
)
#: Not in a larger number, a name such as INV-2024-03-01-7, or that of a file.
_NUMBERS = re.compile(
    r"(?<![\w./-])(?:(?P<y>[12]\d{3})([-/.])(?P<m>\d{1,2})\2(?P<d>\d{1,2})"
    r"|(?P<one>\d{1,2})([-/.])(?P<two>\d{1,2})\6(?P<year>[12]\d{3}))(?![\w/-]|\.\w)"
)


def _date(day: int, month: int, year: Optional[int]) -> Optional[str]:
    if not (1 <= month <= 12 and 1 <= day <= calendar.monthrange(year or 2000, month)[1]):
        return None
    return f"{day} {calendar.month_name[month]}" + (f" {year}" if year else "")


def _in_words(text: str) -> str:
    """``text`` with every date that names its month as "1 March 2024"."""
    def one_form(match: re.Match[str]) -> str:
        day, th, of, month, month_first, day_after, th_after, year = match.groups()
        if not (th or of or th_after or year):
            return match.group()
        number = _NUMBER_OF[(month or month_first)[:3].lower()]
        return _date(int(day or day_after), number, int(year) if year else None) or match.group()

    return _WRITTEN.sub(one_form, text)


def _of_numbers(match: re.Match[str]) -> Optional[str]:
    if match["y"]:
        return _date(int(match["d"]), int(match["m"]), int(match["y"]))
    one, two, year = int(match["one"]), int(match["two"]), int(match["year"])
    if one <= 12 and two <= 12 and one != two:
        return None  # the third of April to some, and the fourth of March to others
    return _date(max(one, two), min(one, two), year)


# --------------------------------------------------------------------------- #
# Abbreviations
# --------------------------------------------------------------------------- #


def abbreviations(question: str, how: Question) -> str:
    """The question with what its abbreviations stand for beside it, by the pipeline's own list alone. One that is listed
    with a capital letter is found only as it is written there, since "who" is not WHO; one in small letters either way."""
    listed = {plain(short): plain(full) for short, full in how.abbreviations.items()}
    # The longest first, and what it is found in is not looked at again: "C++" has no C in it.
    short_ones = sorted((short for short in listed if short and listed[short]), key=len, reverse=True)
    added: List[str] = []
    to_read = [plain(question)]
    whole = list(to_read)
    while to_read:  # what one stands for can hold another
        text = to_read.pop(0)
        for short in short_ones:
            if short.casefold() not in text.casefold():
                continue
            places, full = _found(re.escape(short), text, any_case=short == short.lower()), listed[short]
            for start, end in reversed(places):
                text = f"{text[:start]}\x00{text[end:]}"
            if places and not any(_stands_in(full, said) for said in whole):
                added.append(full)
                whole.append(full)
                to_read.append(full)
    return _with_beside(question, added)


# --------------------------------------------------------------------------- #
# Whether to search, and where
# --------------------------------------------------------------------------- #

_SMALL_TALK = re.compile(r"\W*(?:(?:" + "|".join([
    # English
    r"(?:hi|hello|hey|hiya)(?: there)?", r"greetings", r"good (?:morning|afternoon|evening|night|day)",
    r"how are you(?: doing)?(?: today)?", r"how(?: is|['’]s) it going", r"what['’]s up", r"many thanks", r"cheers",
    r"(?:thanks|thank you)(?: a lot| so much| very much| again| in advance)?", r"(?:good)?bye",
    r"see you(?: later| soon| tomorrow)?", r"ok", r"okay",
    # German, French, Spanish, Italian, Portuguese, Dutch
    r"hallo", r"guten (?:morgen|tag|abend)", r"gute nacht", r"wie geht['’]?s", r"wie geht es (?:dir|ihnen)",
    r"danke(?: schön| sehr)?", r"vielen dank", r"tschüss", r"auf wiedersehen",
    r"bonjour", r"bonsoir", r"salut", r"ça va", r"comment (?:ça va|allez-vous|vas-tu)", r"merci(?: beaucoup)?", r"au revoir",
    r"hola", r"buenos días", r"buenas (?:tardes|noches)", r"qué tal", r"cómo estás", r"(?:muchas )?gracias", r"adiós",
    r"hasta luego", r"ciao", r"buongiorno", r"buonasera", r"come stai", r"grazie(?: mille)?", r"arrivederci",
    r"olá", r"oi", r"bom dia", r"boa (?:tarde|noite)", r"tudo bem", r"(?:muito )?obrigad[oa]", r"tchau",
    r"goede(?:morgen|middag|navond)", r"hoe gaat het", r"dank (?:je|u)(?: wel)?", r"bedankt", r"tot ziens",
]) + r")\b\W*)*", re.IGNORECASE)
_QUOTES = "\"'“”„‘’‚«»"
_KIND = r"(?:file|document|doc|pdf|spreadsheet)"
_ENDING = re.compile(r"\.[A-Za-z]\w{0,7}$")
_PARTS = re.compile(r"[\s_-]+")


def route(question: str, passages: PassageSet, rows: np.ndarray) -> Route:
    """No search for a greeting or thanks and nothing else, nor where there is no word at all. If the question names files,
    those alone: by the name with its ending, or by the name or title in quotation marks or next to "file" or "document".
    Not by the words of a name: "When does the lease begin?" may be answered in the notes.

    Only the passages in ``rows`` count, so a file that the asker may not read is as one that is not there."""
    said = _in_words(plain(question))
    if _SMALL_TALK.fullmatch(said):
        return Route(search=False)
    names: Dict[str, List[str]] = {}
    for row in np.flatnonzero(rows):
        if passages.documents[row] not in names:
            facts = passages.facts[row]
            names[passages.documents[row]] = [_in_words(plain(facts.get(key) or "")) for key in ("name", "title")]
    named = frozenset(doc for doc, (name, title) in names.items() if _is_named(said, name, title))
    return Route(documents=named or None)


def _is_named(question: str, name: str, title: str) -> bool:
    asked = question.casefold()
    without = _ENDING.sub("", name)
    for one in filter(None, (without, title)):
        if not all(part.casefold() in asked for part in _PARTS.split(one)):
            continue
        if one is without and without != name and _found(_loosely(name), question):
            return True
        words = _loosely(one)
        marked = rf"[{_QUOTES}]\s*{words}\s*[{_QUOTES}]"
        beside = rf"{words}\s+{_KIND}|{_KIND}\s+(?:(?:called|named)\s+)?{words}"
        if re.search(marked, question, re.IGNORECASE) or _found(beside, question):
            return True
    return False


def _loosely(name: str) -> str:
    """A name with spaces, hyphens and underscores all alike: "house-rules.txt" is also "house rules.txt"."""
    return r"[\s_-]+".join(map(re.escape, filter(None, _PARTS.split(name))))
