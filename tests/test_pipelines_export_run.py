"""An exported file, run with the real LangChain and LlamaIndex, finds what the site finds.

Three small files go to the site and into a folder. The same questions go through a pipeline on the site, with every part as it is
there, and through the file that this pipeline leaves as. What the chat model is sent has to be the same, letter for letter. The models
are stand-ins, the same ones on both sides (``tests/pipelines/export_runner.py``), so what is only near because of a model has to come
out the same too, with the desk of the site between a stage and its chat model. Only "helpful" is not compared: the site has not
settled its words, and the file says so.

It needs the two libraries in an environment of their own (``requirements-export.txt``), and is skipped without:

    RAG_EXPORT_PYTHON=/path/to/bin/python pytest tests/test_pipelines_export_run.py

``RAG_EXPORT_PYTHON_LANGCHAIN`` and ``RAG_EXPORT_PYTHON_LLAMAINDEX`` name one for each, and ``RAG_EXPORT_PATHS`` folders of
packages that these lack, with colons between them. With ``RAG_EXPORT_REAL_MODEL`` the real model is tried too. ``RAG_EXPORT_RANDOM`` says how many pipelines are made up beside those by hand.
"""

from __future__ import annotations

import json
import os
import random
import subprocess
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, Iterator, List, Sequence, Tuple

import numpy as np
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from src.config import reset_settings_cache
from src.db.session import reset_engine
from src.pipelines import registry
from src.pipelines.export import code, mapping
from src.pipelines.spec import Pipeline
from src.providers import reset_secret_store
from tests.pipelines.export_runner import MADE_UP, NUMBERS, Reader, reply_to, vector_of
from tests.pipelines.made_up import one
from tests.pipelines.standins import put_in_place

RUNNER = Path(__file__).parent / "pipelines" / "export_runner.py"
PYTHON = {target: os.environ.get(f"RAG_EXPORT_PYTHON_{target.upper()}") or os.environ.get("RAG_EXPORT_PYTHON") for target in mapping.TARGETS}
PARTS = (registry.SEGMENTS_OF, registry.CUT_UP, registry.IN_FRONT, registry.VECTORISE, registry.WORD_INDEX, registry.THROUGH)
with_the_site = pytest.mark.skipif(any(part.if_there() is None for part in PARTS), reason="the other packages are not there yet")

API = "/api/v1"
#: As on the hosted site, so that some of the pipelines run out of calls.
MOST_CALLS = 3
WORD = "-".join(["made", "up", "word"])
LEASE = """# The lease

It begins on 1 March 2024 and runs for two years. Either side can end it with three months' notice, in writing.

## Rent

The rent is 900 euros. It is due on the first day of each month and goes to the account named below. If it comes late three
times in a row, the landlord may end the lease.

| month | rent | paid |
|---|---|---|
| March | 900 | yes |
| April | 900 | no |

## Animals

Cats are allowed. Dogs need the consent of the landlord, who may not refuse it without a rea-
son. Snakes, spiders and other animals that can hurt people are not allowed at all.

### Fish

An aquarium of up to 100 litres is allowed. Call Maria Keller on +49 30 1234567 or write to maria@example.com first.

## Repairs

Small repairs up to 100 euros are paid by the tenant. All others are for the landlord to pay, who has to be told of the damage
within a week. The heating is looked at once a year, in autumn, and the tenant has to let the engineer in.
"""
NOTES = (
    "Maria called about the boiler on Monday. It makes a noise like a kettle and the water stays cold. The engineer comes on Thursday "
    "between nine and eleven. He said that the pump is broken and that a new one costs 340 euros. We asked the landlord to pay, since it is "
    "more than a small repair.\n\nThe garden gate does not close any more. Somebody has to oil the hinges before the winter of 2025. "
    "The rent is 900 euros. It is due on the first day of each month and goes to the account named below. Cats are allowed."
)
RULES = """House rules

Quiet hours are from ten in the evening to seven in the morning. The laundry room is open on weekdays. Bicycles belong in the cellar.
Cats are allowed. The rent of the garage is 60 euros, and it is due with the rent of the flat. Since 2019 the bins are emptied on Tuesdays.

Whoever sees that a lamp in the stairs is broken tells the caretaker, whose number stands beside the front door.
"""
FILES = {"a-lease.md": LEASE, "b-notes.txt": NOTES, "c-rules.txt": RULES}
#: Each with the conversation before it.
QUESTIONS: List[Tuple[str, List[Tuple[str, str]]]] = [
    ("When is the rent due?", []), ("May I have a dog?", []), ("How much does the new pump cost?", []), ("Are cats allowed?", []),
    ("What happened in 2025?", []), ("zzz qqq", []), ("Hello! Could you please tell me what a-lease.md says about cats?", []), ("Thanks a lot!", []), ("And if it is broken?", [("Who pays for repairs?", "The tenant, up to 100 euros [1][2].")]),
]

Headers = Dict[str, str]


# ---- The site ---- #


class Embedder:
    """In the place of the library's own model."""

    device, dimension, query_prefix, passage_prefix = "cpu", NUMBERS, "", ""

    def __init__(self, model_name: Any = None, **_: Any) -> None:
        self.model_name, self.normalize = model_name or "all-MiniLM-L6-v2", True

    def encode(self, texts: Any, **_: Any) -> np.ndarray:
        return np.array([vector_of(text) for text in ([texts] if isinstance(texts, str) else texts)], dtype=np.float32)


class Vectorise:
    """In the place of any model of a pipeline's own."""

    model, numbers = "a stand-in", NUMBERS

    def __call__(self, texts: Sequence[str], *, of: str = "passage") -> np.ndarray:
        return np.array([vector_of(text) for text in texts], dtype=np.float32).reshape(-1, NUMBERS)


class Model:
    """A chat model that notes what it was sent."""

    name, model, config, trouble = "groq", "a-chat-model", None, None
    capabilities = SimpleNamespace(label="Scripted")

    def __init__(self) -> None:
        self.calls: List[Any] = []
        self.settings: List[Tuple[int, float]] = []

    def stream_generate(self, prompt, context=None, max_tokens=512, temperature=0.7, *, history=(), note=None):
        from src.prompting import messages

        system, user = messages(prompt, context, history)
        yield self.answer([*([["system", system]] if system else []), ["user", user]], max_tokens, temperature)

    def generate(self, prompt, context=None, **how):
        return "".join(self.stream_generate(prompt, context, **how))

    def reply(self, system, user, *, form=None, max_tokens=512, temperature=0.2, note=None):
        """What the desk asks for: a reply in a fixed form."""
        if note is not None:
            note.messages, note.model = [{"role": "user", "content": user}], self.model
        return self.answer([["system", system], ["user", user]], max_tokens, temperature)

    def answer(self, messages, max_tokens, temperature):
        self.calls.append(messages)
        self.settings.append((max_tokens, temperature))
        return reply_to(messages)


def read_again(question, hits, passages, how, desk):
    """In the place of both second readers."""
    read = hits[:how.reads]
    scores = Reader().predict([(question, passages.texts[hit.row]) for hit in read])
    return sorted((hit._replace(score=score) for hit, score in zip(read, scores)), key=lambda hit: -hit.score)


class TheSite:
    """A server with the three files, and one account."""

    def __init__(self, client: TestClient) -> None:
        self.client = client
        self.library = client.app.state.pipeline  # type: ignore[attr-defined]
        r = client.post(f"{API}/auth/signup", json={"email": "ann@example.com", "password": WORD})
        self.who = {"Authorization": f"Bearer {r.json()['access_token']}"}
        for name, text in FILES.items():
            r = client.post(f"{API}/ingest/files", headers=self.who, files=[("files", (name, text.encode()))])
            assert r.status_code == 200, r.text

    def asked(self, pipeline: Pipeline) -> List[Dict[str, Any]]:
        """What the chat model is sent for each question, and which passages are."""
        r = self.client.post(f"{API}/pipelines", headers=self.who, json={"name": "Mine", "pipeline": pipeline.model_dump(mode="json")})
        assert r.status_code == 201, r.text
        id_ = r.json()["entry"]["id"]
        if r.json()["entry"]["set"]["state"] != "library":
            for _ in range(100):
                made = self.client.post(f"{API}/pipelines/{id_}/make", headers=self.who)
                assert made.status_code == 200 and made.json()["state"] in ("making", "ready"), made.text
                if made.json()["state"] == "ready":
                    break
        told = []
        for question, history in QUESTIONS:
            self.library.llm = model = Model()
            turns = [{"question": asked, "answer": answer} for asked, answer in history]
            r = self.client.post(f"{API}/ask", headers=self.who, json={"query": question, "pipeline": id_, "history": turns or None})
            assert r.status_code == 200, r.text
            told.append({"calls": model.calls, "settings": model.settings, "sent": [source["text"] for source in r.json()["sources"]]})
        assert self.client.delete(f"{API}/pipelines/{id_}", headers=self.who).status_code == 200
        return told


@pytest.fixture
def site(request, tmp_path, monkeypatch, database_url) -> Iterator[TheSite]:
    import src.rag_pipeline as rag_pipeline
    from src.api.app import create_app

    if getattr(request, "param", "a stand-in") == "a stand-in":
        monkeypatch.setattr(rag_pipeline, "Embedder", Embedder)
        put_in_place(monkeypatch, registry.VECTORISE.path, lambda model: Vectorise())
        put_in_place(monkeypatch, "src.embedding_models:ready", lambda option: True)
    put_in_place(monkeypatch, "src.pipelines.rereading.models:ready", lambda option: True)
    put_in_place(monkeypatch, "src.pipelines.rereading.models:reader", read_again)
    put_in_place(monkeypatch, "src.pipelines.rereading.models:small_reader", read_again)
    for name, value in {
        "DATABASE_URL": database_url, "RAG_STORAGE": "database", "RAG_EMBEDDER__ENGINE": "onnx", "RAG_AUTH__REQUIRED": "true",
        "RAG_AUTH__JWT_SECRET": "t" * 48, "RAG_SECRET_KEY": Fernet.generate_key().decode(),
        "RAG_APP__PROJECT_ROOT": str(tmp_path / "data"), "RAG_PIPELINES__ENABLED": "true", "RAG_LIMITS__ENABLED": "false",
        "RAG_PIPELINES__MOST_CALLS": str(MOST_CALLS),
    }.items():
        monkeypatch.setenv(name, value)
    reset_settings_cache()
    reset_secret_store()
    reset_engine()
    with TestClient(create_app()) as client:
        yield TheSite(client)
    reset_settings_cache()
    reset_engine()
    reset_secret_store()


# ---- The files ---- #


def ran(target: Any, pipelines: Sequence[Pipeline], tmp_path: Path, **case: Any) -> List[Any]:
    """What the exported files do, all in one process of the environment that has the library."""
    if not PYTHON[target]:
        pytest.skip("RAG_EXPORT_PYTHON names no environment with the libraries (requirements-export.txt)")
    folder = tmp_path / "files"
    folder.mkdir(exist_ok=True)
    for name, text in FILES.items():
        (folder / name).write_text(text, encoding="utf-8")
    cases = []
    for n, pipeline in enumerate(pipelines):
        path = tmp_path / f"{target}_{n}.py"
        path.write_text(code.written("Mine", pipeline, target, code.Site(most_calls=MOST_CALLS)), encoding="utf-8")
        cases.append({"file": str(path), "questions": QUESTIONS, **case})
    job = tmp_path / f"{target}.json"
    job.write_text(json.dumps({
        "target": target, "folder": str(folder), "cases": cases,
        "paths": [path for path in os.environ.get("RAG_EXPORT_PATHS", "").split(":") if path],
    }), encoding="utf-8")
    environment = {name: value for name, value in os.environ.items() if name in ("PATH", "HOME", "LANG", "TMPDIR", "HF_HUB_OFFLINE")}
    environment["OMP_NUM_THREADS"] = "1"  # on a busy machine the threads of a model mostly wait for each other
    done = subprocess.run([str(PYTHON[target]), str(RUNNER), str(job)], capture_output=True, text=True, env=environment)
    assert done.returncode == 0, done.stderr[-4000:]
    return json.loads(done.stdout.splitlines()[-1])


BY_HAND: Dict[str, Dict[str, Any]] = {
    "as the site does it": {},
    "words alone": {"searching": {"by": "words", "k1": 0.8, "b": 0.4}},
    "meaning alone": {"searching": {"by": "meaning", "shortlist": 5}, "sent": {"count": 6}},
    "another weight": {"searching": {"meaning_weight": 0.8, "constant": 5, "shortlist": 20}},
    "no follow-ups": {"question": {"follow_up_turns": 0}, "answer": {"temperature": 0.1, "max_tokens": 200}},
    "by score": {"searching": {"merge": "score", "meaning_weight": 0.3}},
    "by spread": {"searching": {"merge": "score", "scale": "spread"}},
    "length": {"cutting": {"by": "length", "size": 200, "overlap": 40}},
    "breaks": {"cutting": {"by": "breaks", "size": 220, "overlap": 30}},
    "headings": {"cutting": {"by": "headings", "size": 300, "overlap": 0, "deepest_heading": 2}, "answer": {"say_where_from": True}},
    "meaning": {"cutting": {"by": "meaning", "size": 400, "jump": 80}},
    "small and large": {"cutting": {"size": 200, "overlap": 0, "large": {"size": 1000, "swap": "always"}}},
    "large when most": {"cutting": {"size": 200, "overlap": 20, "large": {"size": 1000}}, "searching": {"shortlist": 12}},
    "in front": {"cutting": {"by": "headings", "size": 250, "overlap": 0}, "vectors": {"in_front": ["name", "heading"]}},
    "cleaned": {"cleaning": {"tidy": True, "column_names": True, "hide": ["email", "phone"]}, "cutting": {"size": 250, "overlap": 0}},
    "copies": {"copies": {"exact": True, "near": 80}, "cutting": {"by": "sentences", "size": 200, "overlap": 0}, "sent": {"count": 8}},
    "a year": {"searching": {"only": {"names_year": 2024}}},
    "one kind": {"searching": {"only": {"kinds": ["text"]}}},
    "varied": {"sent": {"variety": 0.4, "variety_among": 10, "count": 5}, "cutting": {"size": 200, "overlap": 50}},
    "neighbours": {"sent": {"neighbours": 1, "order": "as_in_the_file"}, "cutting": {"size": 200, "overlap": 60}},
    "both ends": {"sent": {"order": "both_ends", "count": 5}, "cutting": {"size": 200, "overlap": 0}},
    "so much": {"sent": {"characters": 1000}, "cutting": {"size": 300, "overlap": 30}},
    "nothing below": {"sent": {"nothing_below": 0.2}},
    "instructions": {"answer": {"add": "Answer in German, and name the file.", "say_where_from": True}},
    "cleaned up": {"question": {"clean_up": True, "abbreviations": {"BGB": "civil code", "gate": "garden gate"}}},
    # These are near for what the real models do. With the same model on both sides they have to give the same too.
    "other wordings": {"question": {"wordings": 3}},
    "in other words": {"question": {"wordings": 2, "imagined": 1, "wider": True, "parts": 3, "route": "model"}},
    "imagined, by words": {"question": {"imagined": 2}, "searching": {"by": "words"}, "sent": {"variety": 0.5}},
    "by score, in parts": {"question": {"parts": 2, "imagined": 1}, "searching": {"merge": "score"}},
    "read again": {"second_reading": {"by": "reader", "reads": 8}, "sent": {"count": 4, "variety": 0.8}},
    "a small reader": {"second_reading": {"by": "small_reader", "reads": 5}, "vectors": {"model": "bge-small-en-v1.5"}},
    "sorted by the chat model": {"second_reading": {"by": "chat_model", "reads": 6}, "cutting": {"size": 300, "overlap": 0}},
    "by rules": {"question": {"route": "rules"}},
    # Several steps. The first two do not ask the chat model, and of the others only what the real one replies can differ.
    "files first": {"steps": {"mode": "files_first", "files": 1}},
    "files first, by their sections": {
        "steps": {"mode": "files_first", "files": 2}, "cutting": {"by": "headings", "size": 200, "overlap": 0}, "sent": {"count": 6}},
    "files first, by words": {"steps": {"mode": "files_first", "files": 1}, "searching": {"by": "words"}, "question": {"clean_up": True}},
    "names": {"steps": {"mode": "names"}, "cutting": {"size": 200, "overlap": 0}},
    "names, two steps": {
        "steps": {"mode": "names", "hops": 2}, "cutting": {"size": 200, "overlap": 0}, "sent": {"count": 8, "order": "both_ends"},
        "question": {"wordings": 2}},
    "names, by length": {
        "steps": {"mode": "names", "hops": 2}, "cutting": {"size": 200, "overlap": 30}, "sent": {"characters": 1200, "neighbours": 1},
        "second_reading": {"by": "reader"}},
    "look again": {"steps": {"mode": "look_again", "good_enough": 0.6}},
    "look again, and sorted": {
        "steps": {"mode": "look_again", "good_enough": 0.5}, "second_reading": {"by": "chat_model", "reads": 5}, "question": {"clean_up": True}},
    "look again, by words": {"steps": {"mode": "look_again", "good_enough": 0.3}, "searching": {"by": "words"}, "cutting": {"size": 200, "overlap": 0}},
    "step by step": {"steps": {"mode": "step_by_step", "rounds": 2}, "sent": {"count": 5}},
    "step by step, as in the file": {
        "steps": {"mode": "step_by_step", "rounds": 1}, "cutting": {"size": 250, "overlap": 0}, "sent": {"count": 4, "order": "as_in_the_file"},
        "question": {"abbreviations": {"gate": "garden gate"}}},
    "step by step, with other wordings": {
        "steps": {"mode": "step_by_step"}, "question": {"wordings": 2, "route": "model", "follow_up_turns": 0}, "sent": {"count": 6}},
    "step by step, small and large": {
        "steps": {"mode": "step_by_step", "rounds": 2}, "cutting": {"size": 200, "overlap": 0, "large": {"size": 1000, "swap": "always"}}},
    "the model decides": {"steps": {"mode": "model_decides", "rounds": 2}, "sent": {"count": 6}, "cutting": {"size": 300, "overlap": 0}},
    "the model decides, and sorts": {
        "steps": {"mode": "model_decides", "rounds": 1}, "second_reading": {"by": "chat_model"}, "sent": {"count": 4, "nothing_below": 0.1}},
    "the model decides, by rules": {
        "steps": {"mode": "model_decides", "rounds": 2}, "question": {"route": "rules", "follow_up_turns": 0}, "searching": {"merge": "score"}},
}
IN_STEPS = [name for name, body in BY_HAND.items() if "steps" in body]


def _comparable() -> List[Pipeline]:
    """Those by hand, and some at random."""
    found = [Pipeline.model_validate(body) for body in BY_HAND.values()]
    rng = random.Random(7)
    while len(found) < len(BY_HAND) + int(os.environ.get("RAG_EXPORT_RANDOM", "16")):
        body = one(rng, typed=False, change=0.45).model_dump()
        body["question"]["follow_up_turns"] = min(body["question"]["follow_up_turns"], 4)
        body["second_reading"]["reads"] = min(body["second_reading"]["reads"], 20)  # as far as the hosted site goes
        body["steps"]["rounds"] = min(body["steps"]["rounds"], 2)
        body["answer"]["strict"] = True  # what is only near by itself
        body["vectors"]["model"] = "all-MiniLM-L6-v2"
        body["searching"]["only"] = {}  # with it most would find nothing
        found.append(Pipeline.model_validate(body))
    return found


COMPARED = _comparable()


@with_the_site
def test_the_file_sends_the_chat_model_what_the_site_sends(site, tmp_path):
    names = [*BY_HAND, *(f"random {n}" for n in range(len(COMPARED) - len(BY_HAND)))]
    targets = [target for target in mapping.TARGETS if PYTHON[target]] or list(mapping.TARGETS)
    files = {target: ran(target, COMPARED, tmp_path) for target in targets}
    differ, there_for = [], {}
    for n, (name, pipeline) in enumerate(zip(names, COMPARED)):
        there = there_for[name] = site.asked(pipeline)  # once for both: it is the slow part
        same_day = _without_days if pipeline.answer.say_where_from else (lambda calls: calls)
        for target in targets:
            for (question, history), theirs, ours in zip(QUESTIONS, there, files[target][n]["answers"]):
                if ours["sent"] != theirs["sent"] or same_day(ours["calls"]) != same_day(theirs["calls"]):
                    short = [[text[:50] for text in one["sent"]] for one in (theirs, ours)]
                    calls = [len(one["calls"]) for one in (theirs, ours)]
                    differ.append((target, name, question, pipeline.differences(), calls, *(short if short[0] != short[1] else (theirs, ours))))
                if not history:
                    assert ours["retrieved"] == ours["sent"], name
    asked = len(names) * len(QUESTIONS) * len(targets)
    print(f"{asked} compared, {len(differ)} differ")
    # Else the ways in several steps would be compared on questions that none of them does anything for.
    for name in IN_STEPS:
        in_all = [len(one["calls"]) for one in there_for[name]]
        assert max(in_all) > (2 if name.startswith(("step", "the model")) else 1) or name.startswith(("files", "names")), (name, in_all)
        assert name.startswith("files first") or there_for[name] != there_for["as the site does it"]
    seen = sorted({(target, name) for target, name, *_ in differ})
    assert not differ, f"{len(differ)} of {asked}: {seen}\n{json.dumps(differ, indent=1)[:20000]}"


@with_the_site
@pytest.mark.skipif(not os.environ.get("RAG_EXPORT_REAL_MODEL"), reason="RAG_EXPORT_REAL_MODEL is not set: it takes the model of 90 MB")
@pytest.mark.parametrize("site", ["the real model"], indirect=True)
@pytest.mark.parametrize("target", mapping.TARGETS)
def test_with_the_real_model_too(target, site, tmp_path):
    """The vectors of the file come from sentence-transformers, and those of the site from its ONNX file of the same model."""
    pipelines = [Pipeline.model_validate(BY_HAND[name]) for name in (
        "as the site does it", "meaning alone", "headings", "meaning", "varied", "files first, by their sections", "names", "look again")]
    for pipeline, file in zip(pipelines, ran(target, pipelines, tmp_path, its_own_model=True)):
        for (question, _), theirs, ours in zip(QUESTIONS, site.asked(pipeline), file["answers"]):
            assert ours["sent"] == theirs["sent"], (question, pipeline.differences())


def _without_days(calls: Any) -> Any:
    """The site says when a file was added, and the file when it was last changed. The mark is worked out from the text."""
    import re

    return json.loads(re.sub(r"added on \d{4}-\d\d-\d\d|=== \w{12} ", "", json.dumps(calls)))


@pytest.mark.parametrize("target", mapping.TARGETS)
def test_every_choice_runs(target, tmp_path):
    """Also those that are only near: each alone, and thirty at random."""
    from tests.test_pipelines_export import ALONE, RANDOM

    nothing = "Nothing in your files fits this question, so the chat model was not asked."
    chosen = [pipeline for _, pipeline in ALONE] + [_that_can_find(pipeline) for pipeline in RANDOM[:30]]
    for pipeline, file in zip(chosen, ran(target, chosen, tmp_path)):
        assert file["passages"], pipeline
        for (question, history), answer in zip(QUESTIONS, file["answers"]):
            assert answer["text"] == ("It says so [1]." if answer["sent"] else nothing), (pipeline, question)


def _that_can_find(pipeline: Pipeline) -> Pipeline:
    return pipeline.without("searching.only.documents", "searching.only.kinds", "searching.only.labels", "searching.only.added_after")


@pytest.mark.parametrize("target", mapping.TARGETS)
def test_the_chat_model_is_asked_with_the_persons_own_key(target, tmp_path):
    [seen] = ran(target, [Pipeline()], tmp_path, over_http=True)
    assert seen["said"] == "It says so [1]." and seen["key"] == f"Bearer {MADE_UP}"
    body = seen["body"]
    assert body["model"] == "openai/gpt-oss-120b" and body["temperature"] == 0.25
    assert (body.get("max_tokens") or body.get("max_completion_tokens")) == 4096  # it asked for 77, and the site never gives Groq less
    assert [(one["role"], one["content"]) for one in body["messages"]] == [("system", "the rules"), ("user", "the question")]
