"""What leaves the site and what comes back: a pipeline as a file, a measurement for other tools, and the routes for both.

The routes stand on an account and on what other packages write (``src/pipelines/store.py``, ``src/evaluation/runs.py``), for which there
are stand-ins here. Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import csv
import io
import json
from types import SimpleNamespace
from typing import Any, Dict, Iterator, List

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from src.api.app import create_app
from src.api.pipeline_schemas import FoundPassage, MeasuredQuestion, RunEntry, RunResponse
from src.api.routes import evaluate
from src.config import PROJECT_ROOT, reset_settings_cache
from src.db.session import reset_engine
from src.evaluation.contracts import Mark, MarkedQuestion, Stretch
from src.pipelines.contracts import Refused
from src.pipelines.export import file, runs
from src.pipelines.spec import TYPED, Pipeline
from src.providers import reset_secret_store
from tests.pipelines.made_up import pipelines
from tests.pipelines.standins import put_in_place

API = "/api/v1"
WORD = "-".join(["made", "up", "word"])
TYPED_IN = Pipeline.model_validate({
    "cutting": {"size": 800}, "answer": {"add": "Answer in German."}, "question": {"abbreviations": {"PTO": "paid time off"}},
    "searching": {"only": {"documents": ["doc_mine", "doc_theirs", "doc_gone"], "labels": ["contract"], "added_after": 1_700_000_000}},
})


# ---- The file ---- #


def test_a_file_reads_back_as_it_was():
    for n, pipeline in enumerate(pipelines(3, 100)):
        assert file.read(file.written(f"Mine {n}", pipeline)) == (f"Mine {n}", pipeline)


def test_a_file_says_what_it_is_and_holds_every_setting():
    body = json.loads(file.written("Mine", Pipeline()))
    assert (body["format"], body["version"], body["name"]) == ("rag-observatory/pipeline", 1, "Mine")
    assert body["pipeline"] == Pipeline().model_dump(mode="json")  # whole: a default that changes later changes nothing in it


def _changed(**fields: Any) -> str:
    return json.dumps({**json.loads(file.written("Mine", Pipeline())), **fields})


@pytest.mark.parametrize("text, code, says", [
    ("", "not_json", "cannot be read as JSON"),
    ("PK\x03\x04", "not_json", "cannot be read as JSON"),
    ("[" * 100_000, "not_json", "cannot be read as JSON"),
    ('{"format": "rag-observatory/pipeline", "version": NaN}', "not_json", "cannot be read as JSON"),
    ("[]", "not_a_pipeline", "not a pipeline of the RAG Observatory"),
    ('{"version": 1}', "not_a_pipeline", "not a pipeline of the RAG Observatory"),
    (_changed(format="langchain"), "not_a_pipeline", "not a pipeline of the RAG Observatory"),
    (_changed(version=2), "later_version", "later version of the site"),
    (_changed(version="1"), "no_version", "which version"),
    (_changed(version=True), "no_version", "which version"),
    (_changed(more=1), "unknown_field", "no pipeline has: more"),
    (_changed(name=""), "no_name", "no name"),
    (_changed(name="a" * 101), "no_name", "more than 100"),
    (_changed(pipeline=None), "no_pipeline", "holds no pipeline"),
    (_changed(pipeline={"cutting": {"sizes": 5}}), "does_not_fit", "no pipeline has: cutting.sizes"),
    (_changed(pipeline={"cutting": {"size": 5}}), "does_not_fit", "cannot be chosen: cutting.size"),
    (_changed(pipeline={"version": 2}), "does_not_fit", "cannot be chosen: version"),
    (" " * (file.MOST + 1), "too_large", "too large"),
], ids=range(18))
def test_any_other_file_is_refused_with_a_sentence(text, code, says):
    with pytest.raises(Refused) as refused:
        file.read(text)
    assert refused.value.code == code and says in refused.value.message and refused.value.message.endswith(".")
    assert "\n" not in refused.value.message


def test_a_refusal_does_not_repeat_what_the_file_has():
    with pytest.raises(Refused) as refused:
        file.read(_changed(pipeline={"answer": {"add": "a secret of mine" * 100}}))
    assert "secret" not in refused.value.message


def test_a_file_name_has_only_letters_that_every_system_takes():
    names = {"Lease & Notes": "lease-notes", "../../etc/passwd": "etc-passwd", "Überblick": "uberblick", "字": "pipeline", 'a"\r\nb': "a-b"}
    assert {name: file.file_name(name, "") for name in names} == names


def test_what_a_link_can_hold_is_what_the_server_takes():
    """The site reads a link by itself. What it opens has to be a pipeline here, and what it calls damaged for any other reason than
    that no link has it must be none."""
    cases = json.loads((PROJECT_ROOT / "frontend" / "tests" / "setup" / "pipelineLinks.json").read_text(encoding="utf-8"))
    for body in cases["whole"]:
        assert Pipeline.model_validate(body), body
    taken = []
    for body in cases["damaged"]:
        try:
            Pipeline.model_validate(body)
            taken.append(body)
        except ValidationError:
            pass
    # Pydantic turns some values into what they are meant to be, and the site does not.
    assert taken == [{"cutting": {"size": "500"}}, {"searching": {"meaning_weight": "0.5"}}]


# ---- A measurement ---- #

QUESTIONS = [
    MarkedQuestion(id="q1", question="When is the rent due?", answer="On the first.", marks=[Mark(doc_id="d1", quote="first day of each month")]),
    MarkedQuestion(id="q2", question="=1+1", not_in_files=True),
    MarkedQuestion(id="q3", question="Not done yet"),
]


def _run() -> RunResponse:
    results = [
        MeasuredQuestion(question_id="q1", found=[Stretch(doc_id="d1", start=0, end=9, chars=10, page=2), Stretch(doc_id="d2", start=0, end=5, chars=5)],
               sent=[Stretch(doc_id="d1", start=0, end=9, chars=10, page=2)], answer="On the first [1].", read=100, wrote=7,
               scores={"recall": 1.0, "faithfulness": None}),
        MeasuredQuestion(question_id="q2", found=[Stretch(doc_id="gone", start=0, end=5, chars=5)], scores={"recall": None}, problem="@The chat model failed."),
    ]
    entry = RunEntry(id="r1", made_at=0, state="going", done=2, of=3, test_set="t1", test_set_name="My lease", k=5, metrics=["recall", "faithfulness"], judged=1)
    return RunResponse(
        request_id="r", entry=entry, pipeline=Pipeline(), questions=QUESTIONS, results=results,
        texts={"d1:0:9": FoundPassage(text="The rent is due\non the first.", document_name="lease.pdf"), "d2:0:5": FoundPassage(text="Notes"), "gone:0:5": FoundPassage()},
    )


def test_ragas_gets_a_line_for_each_question_that_was_done():
    lines = [json.loads(line) for line in runs.as_ragas(_run()).splitlines()]
    assert lines == [
        {"user_input": "When is the rent due?", "retrieved_contexts": ["The rent is due\non the first."],
         "reference_contexts": ["first day of each month"], "response": "On the first [1].", "reference": "On the first."},
        {"user_input": "=1+1"},  # its passages are of a file that is gone
    ]


def test_the_table_holds_every_score_and_no_formula():
    text = runs.as_csv(_run())
    assert text.startswith("\ufeff")
    rows = list(csv.DictReader(io.StringIO(text[1:], newline="")))
    assert len(rows) == 2
    assert rows[0]["question"] == "When is the rent due?" and rows[0]["recall"] == "1.0" and rows[0]["faithfulness"] == ""
    assert rows[0]["sent_from"] == "lease.pdf, page 2" and rows[1]["sent_from"] == "a file that is gone"
    assert rows[1]["question"] == "'=1+1" and rows[1]["problem"] == "'@The chat model failed." and rows[1]["not_in_files"] == "yes"
    for row in rows:
        assert not any(str(cell).startswith(("=", "+", "-", "@")) for cell in row.values())


def test_passages_that_are_not_all_there_are_not_left_out_in_silence():
    run = _run()
    del run.texts["d1:0:9"]
    for made in (runs.as_ragas, runs.as_csv):
        with pytest.raises(Refused, match="more text than one file can hold"):
            made(run)


# ---- The routes ---- #


@pytest.fixture
def client(tmp_path, monkeypatch, database_url) -> Iterator[TestClient]:
    for name, value in {
        "DATABASE_URL": database_url, "RAG_STORAGE": "database", "RAG_EMBEDDER__ENGINE": "onnx", "RAG_AUTH__REQUIRED": "true",
        "RAG_AUTH__JWT_SECRET": "t" * 48, "RAG_APP__PROJECT_ROOT": str(tmp_path / "data"), "RAG_PIPELINES__ENABLED": "true",
    }.items():
        monkeypatch.setenv(name, value)
    reset_settings_cache()
    reset_secret_store()
    reset_engine()
    with TestClient(create_app(init_pipeline=False)) as started:
        yield started
    reset_settings_cache()
    reset_engine()
    reset_secret_store()


def _join(client: TestClient, name: str) -> Dict[str, str]:
    r = client.post(f"{API}/auth/signup", json={"email": f"{name}@example.com", "password": WORD})
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


@pytest.fixture
def ann(client, monkeypatch) -> Dict[str, str]:
    """An account with one pipeline, on a server with three files."""
    from src.config import get_settings

    who = _join(client, "ann")
    me = client.get(f"{API}/auth/me", headers=who).json()["user"]["id"]
    files = {
        "doc_mine": {"owner_id": me, "document_name": "lease.pdf"}, "doc_theirs": {"owner_id": "ben", "document_name": "bens-diary.txt"},
    }
    client.app.state.pipeline = SimpleNamespace(settings=get_settings(), llm=None, document=files.get)  # type: ignore[attr-defined]

    def one(db: Any, user_id: str, id_: str) -> Any:
        if (user_id, id_) != (me, "p1"):
            raise Refused("There is no such pipeline.", code="not_found", status=404)
        return SimpleNamespace(id="p1", name="Lease / questions", pipeline=TYPED_IN)

    put_in_place(monkeypatch, "src.pipelines.store:one", one)
    return who


def _get(client: TestClient, who: Dict[str, str], path: str) -> Any:
    r = client.get(f"{API}{path}", headers=who)
    assert r.status_code == 200, r.text
    return r.json()


def test_what_was_typed_is_listed_first_and_nothing_is_made(client, ann):
    for form in ("file", "langchain", "llamaindex"):
        told = _get(client, ann, f"/pipelines/p1/export?as={form}")
        assert told["file_name"] is None and told["text"] is None
        assert {one["setting"]: one["value"] for one in told["typed"]} == TYPED_IN.typed()
        assert set(TYPED_IN.typed()) == set(TYPED)


def test_without_it_nothing_of_it_is_in_what_leaves(client, ann):
    told = _get(client, ann, "/pipelines/p1/export?as=file&typed=without")
    assert told["file_name"] == "lease-questions.pipeline.json" and told["typed"] == []
    assert file.read(told["text"]) == ("Lease / questions", Pipeline.model_validate({"cutting": {"size": 800}}))
    for form in ("file", "langchain", "llamaindex"):
        text = _get(client, ann, f"/pipelines/p1/export?as={form}&typed=without")["text"]
        for words in ("German", "PTO", "paid time off", "contract", "doc_", "lease.pdf", "1700000000"):
            assert words not in text, (form, words)


def test_with_it_a_file_is_whole_and_code_names_only_the_files_one_may_read(client, ann):
    assert file.read(_get(client, ann, "/pipelines/p1/export?as=file&typed=with")["text"])[1] == TYPED_IN
    for form in ("langchain", "llamaindex"):
        told = _get(client, ann, f"/pipelines/p1/export?as={form}&typed=with")
        assert told["file_name"] == f"lease-questions_{form}.py"
        assert 'ONLY_FILES = ["lease.pdf"]' in told["text"] and "bens-diary" not in told["text"] and "doc_" not in told["text"]
        assert 'ADDED = "Answer in German."' in told["text"]


def test_someone_elses_pipeline_answers_as_one_that_never_was(client, ann):
    ben = _join(client, "ben")
    answers: List[Any] = []
    for who, id_ in ((ben, "p1"), (ben, "never"), (ann, "never")):
        r = client.get(f"{API}/pipelines/{id_}/export?as=langchain", headers=who)
        answers.append((r.status_code, {**r.json(), "request_id": ""}))
    assert answers[0][0] == 404 and answers[0] == answers[1] == answers[2]


def test_nobody_gets_anything_without_an_account(client, ann):
    for method, path in (("GET", "/pipelines/p1/export"), ("POST", "/pipelines/read"), ("GET", "/evaluate/runs/r1/export")):
        assert client.request(method, f"{API}{path}", json={"text": "{}"} if method == "POST" else None).status_code == 401


def test_a_file_is_read_and_not_saved(client, ann):
    r = client.post(f"{API}/pipelines/read", headers=ann, json={"text": file.written("Mine", TYPED_IN)})
    assert r.status_code == 200, r.text
    assert r.json()["pipeline"]["name"] == "Mine" and Pipeline.model_validate(r.json()["pipeline"]["pipeline"]) == TYPED_IN
    r = client.post(f"{API}/pipelines/read", headers=ann, json={"text": "no JSON"})
    assert r.status_code == 422 and r.json()["code"] == "not_json" and r.json()["message"].startswith("This file is not a pipeline")
    r = client.post(f"{API}/pipelines/read", headers=ann, json={"text": " " * (file.MOST + 1)})
    assert r.status_code == 422 and r.json()["code"] == "too_large"


def test_a_measurement_is_read_by_the_route_that_shows_it(client, ann):
    """So someone else's is refused there, in the same words."""
    def read_run(run_id: str) -> RunResponse:
        if run_id != "r1":
            raise Refused("There is no such measurement.", code="not_found", status=404)
        return _run()

    client.app.dependency_overrides[evaluate.read_run] = read_run  # type: ignore[attr-defined]
    told = _get(client, ann, "/evaluate/runs/r1/export?as=ragas")
    assert told["file_name"] == "my-lease.ragas.jsonl" and told["text"] == runs.as_ragas(_run())
    told = _get(client, ann, "/evaluate/runs/r1/export?as=csv")
    assert told["file_name"] == "my-lease.csv" and told["text"] == runs.as_csv(_run())
    assert client.get(f"{API}/evaluate/runs/r2/export", headers=ann).json()["message"] == "There is no such measurement."


def test_while_pipelines_are_off_there_is_no_such_address(tmp_path, monkeypatch, database_url):
    monkeypatch.setenv("DATABASE_URL", database_url)
    monkeypatch.setenv("RAG_APP__PROJECT_ROOT", str(tmp_path / "data"))
    monkeypatch.delenv("RAG_PIPELINES__ENABLED", raising=False)
    reset_settings_cache()
    reset_engine()
    with TestClient(create_app(init_pipeline=False)) as started:
        for method, path in (("GET", "/pipelines/p1/export"), ("POST", "/pipelines/read"), ("GET", "/evaluate/runs/r1/export")):
            r = started.request(method, f"{API}{path}")
            assert r.status_code == 404, path
        paths = started.get("/openapi.json").json()["paths"]
        assert not [path for path in paths if "/pipelines" in path or "/evaluate" in path]
    reset_settings_cache()
    reset_engine()
