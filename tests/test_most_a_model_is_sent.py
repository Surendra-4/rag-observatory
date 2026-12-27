"""The most that any call to the chat model can send, against what the smallest model that is offered can read.

A token is at least one byte of a text, whatever the script. So a message of so many bytes is never more tokens than
that, and what fits by its bytes fits. Each bound is taken from the code that holds it, so a larger one is seen here.
What cannot be bound this way (the largest pipelines, on a provider's smaller models) the provider refuses, and whoever
asked reads what to do about it: ``test_what_is_too_long_for_the_model_says_what_to_do_about_it`` in
tests/test_providers_online.py, and for Ollama, which would cut the text and say nothing, in tests/test_providers_ollama.py.
"""

from __future__ import annotations

import json
from typing import Any, Dict, List, Tuple

import pytest

from src.api.schemas import (
    HISTORY_ANSWER_CHARS,
    HISTORY_MAX_CHARS,
    HISTORY_MAX_TURNS,
    HISTORY_QUESTION_CHARS,
    HISTORY_TURNS,
    QUESTION_CHARS,
    AskRequest,
)
from src.chunker import TextChunker
from src.config import Settings
from src.evaluation import judge, suggest
from src.evaluation.contracts import ANSWER_CHARS
from src.pipelines.modes import asking
from src.pipelines.question import rephrase
from src.pipelines.registry import BY_ID
from src.pipelines.rereading import chat
from src.pipelines.spec import Answer, Cutting, LargePieces, Question, Sent
from src.prompting import PASSAGE_CHARS, messages, to_restate
from src.providers import ModelKind
from src.providers.anthropic import AnthropicProvider
from src.providers.gemini import GeminiProvider
from src.providers.openai_compat import GroqProvider, OpenAIProvider, OpenRouterProvider
from src.query_expansion import HyDEExpander, MultiQueryExpander
from src.rag_pipeline import _earlier_turns
from tests.test_chat_model_from_environment import ANTHROPIC, give, nothing_set, provider  # noqa: F401
from tests.test_study_api import API, _add, _people, start  # noqa: F401

ONLINE = (AnthropicProvider, GeminiProvider, GroqProvider, OpenAIProvider, OpenRouterProvider)
#: The least that a model on the built-in lists reads, less the room that is asked for its answer: 131,072 of Groq's.
LEAST = min(
    model.context_window - max(make.MIN_OUTPUT_TOKENS, 2048) for make in ONLINE for model in make.STATIC_MODELS
    if model.kind is ModelKind.CHAT and model.context_window
)
#: The same of the provider that the live site has.
LIVE = min(model.context_window or 0 for model in AnthropicProvider.STATIC_MODELS) - AnthropicProvider.MIN_OUTPUT_TOKENS
WIDE = "🐧"  # four bytes, the most that a character takes
LETTER = "ས"  # three, the most that a letter of a script in use does


def _bytes(*texts: Any) -> int:
    return sum(len((text or "").encode()) for text in texts)


def _most(field: Any, name: str) -> int:
    """The upper bound of a setting."""
    return next(limit.le for limit in type(field).model_fields[name].metadata if hasattr(limit, "le"))


def _history(answer_chars: int) -> List[Tuple[str, str]]:
    sent = AskRequest(query="?", history=[{"question": WIDE * QUESTION_CHARS, "answer": WIDE * 3000}] * 9)  # type: ignore[list-item]
    turns = _earlier_turns([(turn.question, turn.answer) for turn in sent.history or ()], answer_chars)
    assert len(turns) == HISTORY_TURNS and {len(asked) for asked, _ in turns} == {HISTORY_QUESTION_CHARS}
    return turns


def test_an_answer_as_the_site_does_it_fits_the_smallest_model_in_any_script():
    cut = Settings().chunker
    passage = WIDE * (cut.chunk_size + cut.overlap + 1)  # no chunk is longer: src/chunker.py
    most = next(limit.le for limit in AskRequest.model_fields["k_docs"].metadata if hasattr(limit, "le"))
    sent = _bytes(*messages(WIDE * QUESTION_CHARS, [passage] * most, _history(HISTORY_ANSWER_CHARS)))
    assert 100_000 < sent < LEAST


def test_everything_else_the_site_asks_fits_it_too():
    question = WIDE * QUESTION_CHARS
    reads = dict(BY_ID["second_reading.chat_model"].most_hosted)["second_reading.reads"]
    all_of_it = Question(wordings=5, imagined=3, wider=True, parts=4, route="model")
    shown = [WIDE * asking.SHOWN]
    made = [(WIDE * asking.LONGEST_SEARCH, "Passages found: 20.")] * 20

    class Hears:
        name = model = "none"
        heard: List[str] = []

        def complete(self, prompt: str, **_: Any) -> str:
            self.heard.append(prompt)
            return "Fish."

    for expander in (MultiQueryExpander(llm=Hears(), n_variants=5), HyDEExpander(llm=Hears())):
        expander.expand(question)
    asked: Dict[str, int] = {
        "a follow-up": _bytes(to_restate(question, _history(400))),
        "other wordings, as the admin sets it": _bytes(Hears.heard[0]),
        "an imagined answer, as the admin sets it": _bytes(Hears.heard[1]),
        "other words, in a pipeline": _bytes(*rephrase.messages(question, all_of_it)),
        "the order of the passages": _bytes(*chat.messages(question, [WIDE * chat.READ_CHARS] * reads)),
        "what to search for next": _bytes(asking.A_REPLY, asking.MATERIAL, asking.to_look_for(question, shown, made)),
        "suggested questions": _bytes(suggest.RULES) + 4 * suggest.MOST * suggest.MOST_CHARS,
    }
    assert {name: size for name, size in asked.items() if size >= LEAST} == {} and len(asked) == 7


def test_the_largest_pipeline_and_its_judge_fit_the_model_of_the_live_site():
    """Twenty passages, each the largest there is with two neighbours on both sides, or the large piece it was cut from. On
    the smaller models of other providers such a prompt can be too long: they say so, and so does the answer."""
    cut, sent = Cutting(), Sent()
    piece = _most(cut, "size") + _most(cut, "overlap") + 1
    one = max((1 + 2 * _most(sent, "neighbours")) * piece, _most(LargePieces(), "size")) + 700  # and where it is from
    passages = [LETTER * one] * _most(sent, "count")
    assert one < PASSAGE_CHARS
    added = next(limit.max_length for limit in Answer.model_fields["add"].metadata if hasattr(limit, "max_length"))
    assert _bytes(*messages(LETTER * (QUESTION_CHARS + added + 60), passages, _history(HISTORY_ANSWER_CHARS))) < LIVE
    # The judge reads the answer and the right one besides, and no earlier turns. An answer has 16,000 tokens at most, of about
    # four characters.
    asked = judge.ToJudge(LETTER * QUESTION_CHARS, passages, "a" * 4 * AnthropicProvider.MIN_OUTPUT_TOKENS, LETTER * ANSWER_CHARS)
    assert _bytes(judge.RULES, judge.shown(asked)) < LIVE


def test_a_passage_from_an_earlier_version_is_sent_only_so_far():
    """A text without sentence ends was kept as one passage once, however long."""
    system, user = messages("Who?", ["fish " * 1_000_000, "Terns fly."])
    assert len(user) < PASSAGE_CHARS + 500 and "[2] Terns fly." in user


# --------------------------------------------------------------------------- #
# The edges, against a whole server
# --------------------------------------------------------------------------- #


@pytest.fixture
def site(start, give):  # noqa: F811
    give(**ANTHROPIC)
    c = start(RAG_INGESTION__MAX_CHUNKS="200", RAG_INGESTION__MAX_CHUNKS_PER_USER="60")
    return c, _people(c)


def _sent(there: Any) -> List[int]:
    return [_bytes(there.body(one)["system"] if "system" in there.body(one) else "", there.body(one)["messages"][0]["content"]) for one in there.asked]


@pytest.mark.parametrize("name, text", [
    ("one line of a megabyte without a space", "x" * 1_000_000),
    ("one line of words", "penguins eat fish and krill " * 9_000),
    ("a script of many tokens and few characters", "ཀླུང་གི་ཉ། " * 9_000),
    ("signs of four bytes", WIDE * 60_000),
], ids=lambda given: given if len(given) < 60 else "")
def test_the_longest_question_over_the_longest_passages_and_the_longest_talk_goes_through(site, provider, name, text):  # noqa: F811
    c, people = site
    limits = c.get(f"{API}/study/setup", headers=people.ann).json()["limits"]
    pieces = TextChunker().cut(text)
    room = limits["passages_per_account"]
    if len(pieces) > room:  # there is no room for all of it: the file is refused as a whole, and in words
        r = c.post(f"{API}/ingest/files", headers=people.ann, files={"files": ("long.txt", text.encode())})
        assert r.status_code == 200 and r.json()["successes"] == [] and "60" in r.json()["failures"][0]["reason"]
        text = "".join(pieces[: room // 2])
    doc_id = _add(c, people.ann, "long.txt", text)
    assert c.get(f"{API}/documents/{doc_id}", headers=people.ann).json()["longest_passage"] <= 551
    turn = {"question": WIDE * 1500, "answer": WIDE * 500}
    history = [turn] * HISTORY_MAX_TURNS
    assert sum(len(one["question"]) + len(one["answer"]) for one in history) == HISTORY_MAX_CHARS
    question = (text[:20] + " " + WIDE * QUESTION_CHARS)[:QUESTION_CHARS]
    body = {"query": question, "k_docs": 20, "history": history, "stream": True, "return_steps": True}
    answer = c.post(f"{API}/ask", headers=people.ann, json=body)
    assert answer.status_code == 200 and "event: error" not in answer.text and len(answer.content) < 4_500_000
    done = json.loads(answer.text.strip().rpartition("data: ")[2])
    assert done["answer"] == "Fish [1]." and done["metrics"]["num_context_docs"] == 20
    assert max(_sent(provider)) < LEAST

    # One more of anything is refused, and says what.
    longer = c.post(f"{API}/ask", headers=people.ann, json={**body, "query": question + "x"})
    assert longer.status_code == 422 and "at most 2,000 characters" in longer.json()["message"]
    assert c.post(f"{API}/ask", headers=people.ann, json={**body, "k_docs": 21}).status_code == 422
    assert c.post(f"{API}/ask", headers=people.ann, json={**body, "history": [*history, turn]}).status_code == 422
    assert c.post(f"{API}/ask", headers=people.ann, json={**body, "history": [{**turn, "answer": WIDE * 501}, *history[1:]]}).status_code == 422
