"""Follow-up questions that hold up against chatty models and long answers.

A follow-up is restated on its own before it is searched for. Small models dress
the restatement up, so the question is picked out of the reply, and anything
that is not one falls back to the previous question with the follow-up after it.
The earlier turns a browser sends are cut to what the server reads, not refused.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from src.api import schemas
from src.api.app import create_app
from src.config import reset_settings_cache
from src.db.session import reset_engine
from src.prompting import messages
from src.rag_pipeline import HISTORY_ANSWER_CHARS, HISTORY_TURNS, RAGPipeline

API = "/api/v1"
PENGUINS = "Penguins live in Antarctica and eat fish."
CAMELS = "Camels live in deserts and store fat in their humps."
FRONTEND_LIMITS = Path(__file__).resolve().parents[1] / "frontend" / "src" / "lib" / "ask" / "AskContext.tsx"


class _Scripted:
    """A chat model that says what it is told to and remembers what it was asked."""

    name, model, config = "scripted", "scripted", None

    def __init__(self, *replies):
        self.replies, self.prompts = list(replies), []

    def stream_generate(self, prompt, context=None, max_tokens=512, temperature=0.7, *, history=()):
        self.prompts.append((messages(prompt, context, history)[1], context))
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        yield from re.findall(r"\s*\S+|\s+$", reply)  # word by word, nothing lost

    def generate(self, prompt, context=None, max_tokens=512, temperature=0.7, *, history=()):
        return "".join(self.stream_generate(prompt, context, max_tokens, temperature, history=history))


@pytest.fixture(scope="module")
def rag(tmp_path_factory):
    pipeline = RAGPipeline(index_dir=str(tmp_path_factory.mktemp("idx")))
    pipeline.ingest_documents([PENGUINS, CAMELS], metadatas=[{"document_name": "Penguins"}, {"document_name": "Camels"}])
    return pipeline


# --------------------------------------------------------------------------- #
# Picking the question out of what the model says
# --------------------------------------------------------------------------- #

EN = ([("Where do penguins live?", "In Antarctica [1].")], "And what do they eat?")
FALLBACK = None  # the previous question, then the follow-up
Q = "What do penguins eat?"

REPLIES = [
    # (id, conversation, model reply, search query or FALLBACK)
    ("plain", EN, Q, Q),
    ("preamble line", EN, "Sure! Here is the rewritten question:\nWhat do penguins eat?", Q),
    ("preamble line, blank line", EN, "Sure! Here is the rewritten question:\n\n  What do penguins eat?\n", Q),
    ("preamble on the same line", EN, "Sure! Here is the rewritten question: What do penguins eat?", Q),
    ("lead-in without a colon", EN, "Sure, here's the standalone version of your question.\n\nWhat do penguins eat?", Q),
    ("opener on the same line", EN, "Okay. What do penguins eat?", Q),
    ("exclamation in front", EN, "Great question! What do penguins eat?", Q),
    ("exclamation inside the question", EN, "What does the error 'Access denied!' mean?", "What does the error 'Access denied!' mean?"),
    ("a name with an exclamation mark", EN, "What does Yahoo! charge for mail?", "What does Yahoo! charge for mail?"),
    ("a name with an exclamation mark, then a capital", EN, "Is Yahoo! Mail free to use?", "Is Yahoo! Mail free to use?"),
    ("a long sentence ending in an exclamation mark first", EN,
     "The penguins of the southern ocean are remarkable birds indeed! What do penguins eat?",
     "The penguins of the southern ocean are remarkable birds indeed! What do penguins eat?"),
    ("exclamation in front, Spanish", EN, "¡Claro! ¿Qué comen los pingüinos?", "¿Qué comen los pingüinos?"),
    ("exclamation in front, Chinese", EN, "好的！企鹅吃什么？", "企鹅吃什么？"),
    ("label", EN, "Rewritten question: What do penguins eat?", Q),
    ("label in capitals", EN, "REWRITTEN QUESTION: What do penguins eat?", Q),
    ("standalone label", EN, "standalone question: What do penguins eat?", Q),
    ("question label", EN, "Question: What do penguins eat?", Q),
    ("Q label", EN, "Q: What do penguins eat?", Q),
    ("q label, lower case", EN, "q: what do penguins eat?", "what do penguins eat?"),
    ("label line", EN, "Rewritten question:\nWhat do penguins eat?", Q),
    ("bold label", EN, "**Rewritten question:** What do penguins eat?", Q),
    ("long preamble ending in a colon", EN,
     "Of course! Here is the question rewritten so that it can be understood on its own:\n\n\"What do penguins eat?\"", Q),
    ("straight quotes", EN, '"What do penguins eat?"', Q),
    ("curly quotes", EN, "“What do penguins eat?”", Q),
    ("single quotes", EN, "'What do penguins eat?'", Q),
    ("backticks", EN, "`What do penguins eat?`", Q),
    ("bold", EN, "**What do penguins eat?**", Q),
    ("italic", EN, "*What do penguins eat?*", Q),
    ("code block", EN, "```\nWhat do penguins eat?\n```", Q),
    ("code block with a language", EN, "```text\nWhat do penguins eat?\n```", Q),
    ("okay, so", EN, "Okay, so what do penguins eat?", "what do penguins eat?"),
    ("a refusal-like phrase inside the question", ([("How much is the rent?", "900 euros a month [1].")], "And if I can't pay?"),
     "What happens if I can't pay the rent?", "What happens if I can't pay the rent?"),
    ("dash list", EN, "- What do penguins eat?", Q),
    ("star list", EN, "* What do penguins eat?", Q),
    ("numbered", EN, "1. What do penguins eat?", Q),
    ("heading", EN, "### What do penguins eat?", Q),
    ("quoted after other words", EN, 'The rewritten question is "What do penguins eat?"', Q),
    ("quoted after the follow-up", EN, 'The question "And what do they eat?" becomes "What do penguins eat?"', Q),
    ("explanation after", EN, 'What do penguins eat? I replaced "they" with "penguins".', Q),
    ("explanation below", EN, "What do penguins eat?\n\nThis makes it clear that \"they\" means penguins.", Q),
    ("label, then explanation", EN, "Rewritten question: What do penguins eat?\nExplanation: \"they\" refers to penguins.", Q),
    ("several questions", EN, "What do penguins eat? What do they hunt?", Q),
    ("several numbered questions", EN, "1. What do penguins eat?\n2. What do penguins hunt?", Q),
    ("question with a time in it", EN, "What do penguins eat at 10:30?", "What do penguins eat at 10:30?"),
    ("extra spaces", EN, "What   do penguins\teat?", Q),
    ("repeats the follow-up", EN, "And what do they eat?", "And what do they eat?"),
    ("an answer", EN, "Penguins eat fish [1].", FALLBACK),
    ("an answer, then a question to the person", EN,
     "Penguins mainly eat fish, krill and squid.\nIs there anything else you would like to know?", FALLBACK),
    ("cut off before the question mark", EN, "What do penguins eat in the wild and", FALLBACK),
    ("apology", EN, "I'm sorry, I can't rewrite that question without more context.", FALLBACK),
    ("apology with a question to the person", EN, "I’m sorry, but could you tell me who \"they\" are?", FALLBACK),
    ("as an AI", EN, "As an AI language model, I cannot rewrite questions.", FALLBACK),
    ("the prompt echoed", EN,
     "Rewrite the last question so that it can be understood without the conversation.\n\n"
     "Question: Where do penguins live?\nAnswer: In Antarctica.\n\nLast question: And what do they eat?\nRewritten question:",
     FALLBACK),
    ("the last line echoed", EN, "Last question: And what do they eat?\nRewritten question: What do penguins eat?", FALLBACK),
    ("the conversation echoed", EN, "Question: Where do penguins live?\nAnswer: In Antarctica.", FALLBACK),
    ("empty", EN, "", FALLBACK),
    ("only blank lines", EN, "  \n\n \t\n", FALLBACK),
    ("only a preamble", EN, "Sure! Here is the rewritten question:", FALLBACK),
    ("too short", EN, "?", FALLBACK),
    ("absurdly long", EN, "What " * 300 + "do penguins eat?", FALLBACK),
    ("a long ramble", EN, "Well " * 2000, FALLBACK),
    # In the language of the conversation.
    ("German, with a label", ([("Wo leben Pinguine?", "In der Antarktis [1].")], "Und was fressen sie?"),
     "Umformulierte Frage: Was fressen Pinguine?", "Was fressen Pinguine?"),
    ("Spanish", ([("¿Dónde viven los pingüinos?", "En la Antártida [1].")], "¿Y qué comen?"),
     "¿Qué comen los pingüinos?", "¿Qué comen los pingüinos?"),
    ("French, in guillemets", ([("Où vivent les manchots ?", "En Antarctique [1].")], "Et que mangent-ils ?"),
     "La question reformulée est « Que mangent les manchots ? »", "Que mangent les manchots ?"),
    ("Chinese, full-width marks", ([("企鹅住在哪里？", "南极洲[1]。")], "它们吃什么？"),
     "改写后的问题：企鹅吃什么？", "企鹅吃什么？"),
    ("Chinese, explanation after", ([("企鹅住在哪里？", "南极洲[1]。")], "它们吃什么？"),
     "企鹅吃什么？这样问题就清楚了。", "企鹅吃什么？"),
    ("Arabic question mark", ([("أين تعيش طيور البطريق؟", "في القارة القطبية الجنوبية [1].")], "وماذا تأكل؟"),
     "ماذا تأكل طيور البطريق؟", "ماذا تأكل طيور البطريق؟"),
    ("Arabic, answered instead", ([("أين تعيش طيور البطريق؟", "في القارة القطبية الجنوبية [1].")], "وماذا تأكل؟"),
     "تأكل طيور البطريق الأسماك.", FALLBACK),
    # A follow-up written without a question mark asks for none in the rewrite.
    ("Japanese, no question mark", ([("ペンギンはどこに住んでいますか", "南極です[1]。")], "何を食べますか"),
     "ペンギンは何を食べますか", "ペンギンは何を食べますか"),
    ("Japanese, label and explanation", ([("ペンギンはどこに住んでいますか", "南極です[1]。")], "何を食べますか"),
     "書き直した質問：ペンギンは何を食べますか\n説明：「それら」をペンギンにしました。", "ペンギンは何を食べますか"),
    ("Japanese, earlier question echoed", ([("ペンギンはどこに住んでいますか", "南極です[1]。")], "何を食べますか"),
     "質問: ペンギンはどこに住んでいますか", FALLBACK),
    ("a request, not a question", ([("Where do penguins live?", "In Antarctica [1].")], "tell me more about their food"),
     "Tell me more about the food of penguins.", "Tell me more about the food of penguins."),
    ("a request, refused", ([("Where do penguins live?", "In Antarctica [1].")], "tell me more about their food"),
     "I'm sorry, I cannot help with that.", FALLBACK),
    ("a request, instruction echoed", ([("Where do penguins live?", "In Antarctica [1].")], "tell me more about their food"),
     "Sure! Rewrite the last question so that it can be understood without the conversation.", FALLBACK),
]


@pytest.mark.parametrize(("conversation", "reply", "expected"), [r[1:] for r in REPLIES], ids=[r[0] for r in REPLIES])
def test_the_question_is_picked_out_of_what_the_model_says(rag, conversation, reply, expected):
    history, follow_up = conversation
    rag.llm = _Scripted(reply)
    query = rag.standalone_question(follow_up, history)
    assert query == (expected if expected is not FALLBACK else f"{history[-1][0]} {follow_up}")
    assert len(query) <= 600 or expected is FALLBACK


def test_the_rewrite_prompt_asks_for_the_question_alone_in_its_language(rag):
    rag.llm = _Scripted(Q)
    rag.standalone_question("And what do they eat?", EN[0])
    prompt = rag.llm.prompts[0][0].lower()
    assert "language" in prompt and "one line" in prompt and "not answer" in prompt
    mark = re.search(r"=== (\w+) last question begin ===", prompt)[1]
    assert prompt.endswith(f"=== {mark} last question begin ===\nand what do they eat?\n=== {mark} last question end ===\n\nrewritten question:")


# --------------------------------------------------------------------------- #
# What the browser sends: forgiving about length, strict about type
# --------------------------------------------------------------------------- #


@pytest.fixture
def client(rag, tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path}/accounts.db")
    reset_settings_cache()
    reset_engine()
    app = create_app(init_pipeline=False)
    try:
        with TestClient(app) as c:
            app.state.pipeline = rag
            yield c
    finally:
        reset_engine()
        reset_settings_cache()


def _events(response):
    return [
        (block.split("\n")[0].removeprefix("event: "), json.loads(block.split("\n")[1].removeprefix("data: ")))
        for block in response.text.strip().split("\n\n")
    ]


LONG = "Penguins live in Antarctica [1]. " + "They huddle together to keep warm. " * 1500  # about 50,000 characters


def test_a_long_earlier_answer_does_not_block_the_follow_up(client, rag):
    assert len(LONG) >= 50_000
    body = {"query": "And what do they eat?", "k_docs": 1, "history": [{"question": "Where do penguins live?", "answer": LONG}]}

    rag.llm = _Scripted("Sure! Here is the rewritten question:\n\"What do penguins eat?\"", "Fish [1].")
    r = client.post(f"{API}/ask", json=body)
    assert r.status_code == 200, r.text
    assert (r.json()["search_query"], r.json()["answer"]) == ("What do penguins eat?", "Fish [1].")
    assert [s["document_name"] for s in r.json()["sources"]] == ["Penguins"]
    (rewrite, _), (question, _) = rag.llm.prompts
    # Only the start of the answer is read, so only that reaches the model.
    assert len(rewrite) < 1_500 and len(question) < HISTORY_ANSWER_CHARS + 500
    assert "Answer: Penguins live in Antarctica. They huddle" in question

    rag.llm = _Scripted("What do penguins eat?", "Fish [1].")
    events = _events(client.post(f"{API}/ask", json={**body, "stream": True}))
    assert events[0][0] == "sources" and events[0][1]["search_query"] == "What do penguins eat?"
    assert events[-1][0] == "done" and events[-1][1]["answer"] == "Fish [1]."


@pytest.mark.parametrize("turns", [13, schemas.HISTORY_MAX_TURNS])
def test_more_turns_than_are_read_drop_the_oldest(client, rag, turns):
    history = [{"question": f"Question {i}?", "answer": f"Answer {i}."} for i in range(1, turns + 1)]
    rag.llm = _Scripted("What do penguins eat?", "Fish [1].")
    r = client.post(f"{API}/ask", json={"query": "And what do they eat?", "k_docs": 1, "history": history})
    assert r.status_code == 200, r.text
    rewrite = rag.llm.prompts[0][0]
    kept = [i for i in range(1, turns + 1) if f"Question {i}?" in rewrite]
    assert kept == list(range(turns - HISTORY_TURNS + 1, turns + 1))


def test_an_over_long_earlier_question_is_cut_not_refused(client, rag):
    history = [{"question": "Where do penguins live? " + "x" * 10_000, "answer": "In Antarctica."}]
    rag.llm = _Scripted("What do penguins eat?", "Fish [1].")
    r = client.post(f"{API}/ask", json={"query": "And what do they eat?", "k_docs": 1, "history": history})
    assert r.status_code == 200, r.text
    assert "x" * schemas.HISTORY_QUESTION_CHARS not in rag.llm.prompts[0][0]


@pytest.mark.parametrize(
    "history",
    [
        "Where do penguins live?",
        ["Where do penguins live?"],
        [{"question": 42, "answer": "In Antarctica."}],
        [{"question": "Where do penguins live?", "answer": None}],
        [{"question": "Where do penguins live?"}],
        [{"question": "", "answer": "In Antarctica."}],
        [{"question": "x", "answer": "y"}] * (schemas.HISTORY_MAX_TURNS + 1),
        [{"question": "x", "answer": "y" * (schemas.HISTORY_MAX_CHARS // 2)}] * 3,
    ],
    ids=["a string", "strings", "a number", "no answer", "answer missing", "empty question", "absurdly many turns",
         "too much text"],
)
def test_a_history_that_is_wrong_is_still_refused(client, rag, history):
    rag.llm = _Scripted()  # never asked
    r = client.post(f"{API}/ask", json={"query": "And what do they eat?", "history": history})
    assert r.status_code == 422


def test_the_limits_agree_across_server_and_browser():
    """The schema, the pipeline and the browser read the same amount of a conversation."""
    assert (schemas.HISTORY_TURNS, schemas.HISTORY_ANSWER_CHARS) == (HISTORY_TURNS, HISTORY_ANSWER_CHARS)
    # An earlier question is cut to what a question may be.
    asked = schemas.AskRequest.model_json_schema()["properties"]["query"]
    assert schemas.HISTORY_QUESTION_CHARS == schemas.QUESTION_CHARS == asked["maxLength"]
    source = FRONTEND_LIMITS.read_text(encoding="utf-8")
    question = re.search(r"\bQUESTION_CHARS = ([\d_]+);", (FRONTEND_LIMITS.parent / "question.ts").read_text(encoding="utf-8"))
    assert question is not None
    source = source.replace("questionChars: QUESTION_CHARS", f"questionChars: {question[1]}")
    browser = {k: int(v.replace("_", "")) for k, v in re.findall(r"\b(turns|questionChars|answerChars):\s*([\d_]+)", source)}
    assert browser == {"turns": HISTORY_TURNS, "questionChars": schemas.HISTORY_QUESTION_CHARS, "answerChars": HISTORY_ANSWER_CHARS}
