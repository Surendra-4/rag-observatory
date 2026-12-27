"""
An answer that is written to be measured, and what can be told of one without a judge.

It is asked for with the very words that Ask sends for the same question through the same pipeline
(``src/pipelines/run.py``), or something else would be measured than what a person gets.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Any, List, Optional, Tuple

from src.evaluation.judge import without_citations
from src.pipelines import registry
from src.pipelines.contracts import Outcome
from src.pipelines.spec import Pipeline
from src.prompting import PASSAGE_CHARS, messages
from src.providers import prices

#: What a question gets whose search sent nothing: the chat model is not asked then, in Ask as here.
NOTHING_SENT = "Nothing was found that this pipeline sends to the chat model, so there is no answer from your files."


def passages(pipeline: Pipeline, outcome: Outcome) -> List[str]:
    """The passages as the chat model gets them: each with where it is from in front, if the pipeline says so."""
    texts = [result["text"][:PASSAGE_CHARS] for result in outcome.results]
    if not pipeline.answer.say_where_from:
        return texts
    say = registry.BY_ID["answer.say_where_from"].load()
    places = [say(outcome.passages, sending) for sending in outcome.found.sending]
    return [f"{place}\n{text}" if place else text for place, text in zip(places, texts)]


def prompt(pipeline: Pipeline, question: str, sent: List[str]) -> Tuple[str, str]:
    """The system part and the user part."""
    added = registry.BY_ID["answer.instructions"].load()(pipeline.answer) if pipeline.answer.add else ""
    system, user = messages(f"{question}\n\n{added}" if added else question, sent)
    return system or "", user


def cost(llm: Any, model: Optional[str], read: int, wrote: int) -> Optional[float]:
    """In US dollars. None: the price is not known, as that of a model behind another address than its provider's own."""
    own = getattr(llm, "base_url", None) == getattr(llm, "DEFAULT_BASE_URL", "")
    known = prices.cost(llm.name, model, read, wrote) if own and read + wrote else None
    return None if known is None else float(known[0])


# --------------------------------------------------------------------------- #
# Whether it says that the files do not have it
# --------------------------------------------------------------------------- #

_SOURCES = r"(?:passages?|files?|documents?|texts?|sources?|context|excerpts?|information|materials?)"
_SAYS = (
    r"(?:say|state|mention|contain|include|specify|provide|give|answer|address|describe|indicate|explain|cover|have|hold|tell|"
    r"offer|discuss|list|reveal|show|refer|name)"
)
_NOT = r"(?:\s+not|n['’]t)(?:\s+\w+ly)?(?:\s+(?:seem|appear)\s+to)?"
_NOT_THERE = re.compile("|".join([
    rf"\b{_SOURCES}\b[^.!?\n]{{0,60}}?\b(?:do|does|did){_NOT}\s+{_SAYS}\b",
    rf"\b(?:is|are|was|were){_NOT}\s+(?:\w+\s+)?(?:in|by|from)\s+(?:any\s+of\s+)?(?:the|your|these|those)\s+(?:\w+\s+)?{_SOURCES}\b",
    rf"\bno\s+(?:information|mention|answer|details?|reference|indication|statement|{_SOURCES})\b",
    r"\b(?:not\s+enough|insufficient)\s+information\b",
    r"\b(?:cannot|can\s*not|can['’]t|could\s+not|couldn['’]t|unable\s+to)\s+(?:be\s+)?(?:answer|find|found|determine|tell|say)",
    r"\bi\s+(?:do\s+not|don['’]t)\s+know\b",
    # As the rules have a model turn down what is no question about the passages.
    rf"\bi\s+can\s+only\s+answer\s+(?:\w+\s+){{0,2}}?(?:from|about)\s+(?:the|your|these)\s+(?:\w+\s+)?{_SOURCES}\b",
]), re.IGNORECASE)
#: Between two sentences. The number of a passage behind a full stop belongs to the sentence before it.
_BETWEEN = re.compile(r"(?<=[.!?])\s+(?![\[【［])")
#: Words that show a text to be English. Of the second kind other languages have some too, so it takes two.
_ENGLISH = frozenset("the are were and with that this from has have which not it does".split())
_PERHAPS_ENGLISH = frozenset("is of in a to for on by at per".split())
_FEW_WORDS = 5


def declines(answer: str) -> Optional[bool]:
    """Whether an answer says that the files do not have what was asked for: by its first sentence, or by any other if the rest
    of it cites nothing. By rules, for English alone, so it can be wrong. None where the words are not English: then it cannot
    be told."""
    sentences = _BETWEEN.split(answer.strip())
    says = [bool(_NOT_THERE.search(without_citations(sentence))) for sentence in sentences]
    if any(says):
        return says[0] or not any(without_citations(one) != " ".join(one.split()) for one, no in zip(sentences, says) if not no)
    return False if _is_english(without_citations(answer)) else None


def _is_english(text: str) -> bool:
    letters = [sign for sign in text if sign.isalpha()]
    if sum("LATIN" in unicodedata.name(sign, "") for sign in letters) < len(letters):
        return False
    words = re.findall(r"[^\W\d_]+", text.lower())
    return len(words) < _FEW_WORDS or bool(_ENGLISH & set(words)) or len(_PERHAPS_ENGLISH & set(words)) > 1
