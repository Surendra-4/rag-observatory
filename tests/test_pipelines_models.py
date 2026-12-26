"""The models of a pipeline of one's own: a second one for its vectors (src/embedding_models.py), and the two that read a
shortlist again (src/pipelines/rereading/models.py); and how many of them a server keeps (src/pipelines/extra_models.py).

What the real models give is tested where their files are: ``python scripts/fetch_models.py`` and, for the second one,
``python scripts/fetch_models.py bge_small``. The rules around them are tested everywhere, with stand-ins.

Scores and vectors of models with 8-bit weights differ from one kind of processor to the next, so nothing here asks for
an exact one: orders are compared, and vectors by how near they are. Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import base64
import dataclasses
import importlib.util
import json
import sys
import threading
import weakref
from concurrent.futures import ThreadPoolExecutor
from importlib.machinery import ModuleSpec
from pathlib import Path
from types import ModuleType, SimpleNamespace
from typing import Any, Callable, Dict, Iterator, List, Optional, Sequence, Tuple

import numpy as np
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

import src.embedder as embedder_module
import src.embedding_models as models
import src.onnx_models as onnx_models
from src.api.app import create_app
from src.config import ENGLISH_EMBEDDER_MODEL, PROJECT_ROOT, Settings, reset_settings_cache
from src.db.models import Chunk
from src.db.session import reset_engine, session_scope
from src.embedder import Embedder
from src.embedding_models import BGE_SMALL, INSTRUCTION, UNUSED_S, Beside, vectorise
from src.pipelines import extra_models, registry
from src.pipelines.contracts import Hit, Refused
from src.pipelines.extra_models import room_for
from src.pipelines.rereading import models as rereading
from src.pipelines.spec import Pipeline, SecondReading, Vectors
from src.providers import reset_secret_store
from src.rag_pipeline import NO_FILTER, RAGPipeline
from src.reranker import CrossEncoderReranker
from tests.pipelines.standins import SET, ListDesk, WordVectors, set_of

API = "/api/v1"


def _needs(name: str, how: str = "") -> Any:
    there = models.has_files(name)
    return pytest.mark.skipif(not there, reason=f"run scripts/fetch_models.py {how}first" if name != "small_reader" else "no small reader")


needs_models = pytest.mark.skipif(not models.has_files("embedder") or not models.has_files("reranker"), reason="run scripts/fetch_models.py first")
needs_bge = _needs("bge_small", "bge_small ")
needs_small_reader = _needs("small_reader")

PASSAGES = [
    "Penguins are birds that cannot fly. They live in the Southern Hemisphere.",
    "The rent is 900 euros and is due on the first day of each month.",
    "Camels live in deserts and store fat in their humps.",
    "",
    "Короткий текст",
    "word " * 700,
]
QUESTIONS = ["Which animals live in the desert?", "When do I have to pay?"]


@pytest.fixture(autouse=True)
def with_the_onnx_engine(monkeypatch) -> Iterator[None]:
    """As on the hosted site, and nothing in memory that another test has opened."""
    monkeypatch.setenv("RAG_EMBEDDER__ENGINE", "onnx")
    reset_settings_cache()
    embedders: Any = weakref.WeakValueDictionary()
    monkeypatch.setattr(embedder_module, "OPEN", embedders)
    monkeypatch.setattr(models, "OPEN", embedders)
    monkeypatch.setattr(onnx_models, "OPEN", weakref.WeakValueDictionary())
    beside = Beside()
    monkeypatch.setattr(models, "beside", beside)
    monkeypatch.setattr(rereading, "beside", beside)
    yield
    beside.let_go()  # its watch would keep it for five minutes
    monkeypatch.undo()
    reset_settings_cache()


class StandIn:
    """Stands in for the second model's file: vectors as long as those of the library's, of quite another kind."""

    max_seq_length = 512

    def __init__(self, directory: Path, threads: Optional[int] = None) -> None:
        self.read: List[str] = []

    def get_sentence_embedding_dimension(self) -> int:
        return WordVectors.numbers

    def encode(self, texts: Sequence[str], **_: Any) -> np.ndarray:
        self.read += texts
        return WordVectors()(texts)


@pytest.fixture
def stand_in(monkeypatch) -> None:
    monkeypatch.setattr(onnx_models, "OnnxFirstPieceModel", StandIn)
    has_files = models.has_files
    monkeypatch.setattr(models, "has_files", lambda name: name == "bge_small" or has_files(name))


@pytest.fixture
def with_places(monkeypatch) -> Callable[[int], None]:
    """Set how many extra models the server keeps."""
    def with_places(count: int) -> None:
        for module in (models, extra_models):
            monkeypatch.setattr(module, "places", lambda settings=None: count)

    return with_places


# --------------------------------------------------------------------------- #
# The vectors
# --------------------------------------------------------------------------- #


@needs_models
@pytest.mark.parametrize("open_in_the_library", [True, False], ids=["the library has it open", "it does not"])
def test_minilm_gives_exactly_the_vectors_of_the_library(open_in_the_library):
    library = Embedder(ENGLISH_EMBEDDER_MODEL, engine="onnx")
    passages = library.encode(PASSAGES, show_progress=False, input_type="passage")
    questions = [library.encode(text, show_progress=False, input_type="query")[0] for text in QUESTIONS]
    if not open_in_the_library:
        del library
    make = vectorise(ENGLISH_EMBEDDER_MODEL)
    assert (make.model, make.numbers) == (ENGLISH_EMBEDDER_MODEL, 384)
    ours = make(PASSAGES)
    assert ours.dtype == np.float32
    # To the bit from the same session. A second one takes one thread, and may round the last digits another way.
    most = 0 if open_in_the_library else 1e-6
    np.testing.assert_allclose(ours, passages, rtol=0, atol=most)
    for text, vector in zip(QUESTIONS, questions):
        np.testing.assert_allclose(make([text], of="question")[0], vector, rtol=0, atol=most)
    # A second copy of the library's model would be 230 MB for nothing.
    assert models.beside.has(models._embedder(ENGLISH_EMBEDDER_MODEL)) is not open_in_the_library


@needs_models
def test_the_library_s_model_gives_the_mean_of_all_word_pieces():
    """Against the same worked out by hand. The weights are 32-bit; another processor may round the last digits otherwise."""
    import onnxruntime

    ours = onnx_models.OnnxSentenceModel(models.folder("embedder"))
    plain = onnxruntime.InferenceSession(str(models.folder("embedder") / "model.onnx"), providers=["CPUExecutionProvider"])
    for text, vector in zip(PASSAGES, ours.encode(PASSAGES, batch_size=1)):
        encoded = ours._tokenizer.encode(text)
        feed = {"input_ids": encoded.ids, "attention_mask": encoded.attention_mask, "token_type_ids": encoded.type_ids}
        pieces = plain.run(None, {name: np.array([ids], dtype=np.int64) for name, ids in feed.items()})[0][0]
        mean = pieces.mean(0)
        assert len(pieces) <= 256
        np.testing.assert_allclose(vector, mean / np.linalg.norm(mean), atol=1e-6)


# Made by the file that scripts/fetch_models.py names, with ONNX Runtime 1.32, and scaled to whole numbers from -127 to 127.
KNOWN: List[Tuple[Any, str, str]] = [
    ("passage", "Penguins are birds that cannot fly. They live in the Southern Hemisphere.", """
AfMD+hwKDQf7EQL0Fwbu+ub86QYS+P/4EyL+CP7o8Pju/QT+BvEODAsSA/n1AfP7A+T0A/T++hoK7vf0/PrpFRAR7/8E6Qf8AgIM/OQKBgcG8/oLDP//9fgH
9vQEBPoPBgLzfwgUDA4F+PzsCf799/z0BuL3/vL96gX7/g78+BgG/BYKAfb8Cwr4Bff66w7rCwYBEugg/fsA/vz0+hgJ+AYH+AkZ9v4RAPMEBfb6//3nBgTz
8QAL/+sG9fbw9w/9G//x+wMDHvoN1x/8BgAZ+QAJ/f78/v0E9fgM/w7b8a34/eUM/gT+DhPy4w0MBQIDAf3+8A7f+wP1MxMJBgsKEvMHBwjk+Pv8Ff0J+g73
Ju37+RQR9PUN7gP5EALlHf0MEQECBQcDLwEBDgMZ8QH7Iu0IDBr07+8J+P787/cACakHD/79AusJ9hYE+gQU9wj9/Bb2DQA6Bvn49RD1+gry9Pj/F+4CAufl
/if4B+Xz/gcC++8CBgH7CvIQ8g7lAwUR"""),
    ("passage", "The rent is 900 euros and is due on the first day of each month.", """
8fzs4vD+BwIGAgH8+hEJ5gTo/gwq8v7jBggLF+/ZEOEJ/RcJAP7tGAwPAwb5Dg0BFfcLBPr+BP8BDP8LAgTVFfj7/gAEBAwDBAAN7/kLAvgB6hH++PwP6QQG
/+rp9Pb1ABH+fwEAEPTsChIL7/3O9x/z+Afw7gkTEv7/+fMYHRQDDPkF/gcAC/7+C/vz5+3p+P0CCRsB+BkY6AL/ECAF9fz38B3+7vf0AwkK+foDMe38EPv9
8BDp/Q7qBPgN7xkX8BH+A90S/AAPB/oJDgQCARH2Hwse9Ake/uwcDhDzG5z5AOMHFg/y+/km9+8G+hENGfLy9Q4JBhnzIfP68BXnBeQB+CD6C+wd9O/27grs
HvXx+OYUESfu9PPxAhn4IuwDAung7CvnAgfpAfAFFwMG9fPs+hEUBhDvEP/x6xP6BIf/6/sFCtYU7AYrBRIMBOwCARXzCg8r+w366QIT//XxEQP0DwkPDO7g
BgUDDwEO4QgF+PX3CvPh6BT/8vAE/Pf7"""),
    ("question", "Which animals live in the desert?", """
DP8OLSoBBRcLAPfaGP/22+AVAAjzDBTq/Rv6L+Ll6gH5+OwQGe4AFQkA/PnqAe3eF+0KAAz4BuAPF/jqAxPMDQ4H6fvh9vIJ5gkG+g8I8f797PMCGu8iBPsX
5v4KCOMSDwAWfwv8E/b0CwUAByH8/ggRGdcaDPsB9u0RCyDt/ArzBhby7/3uJBP3Dfjx7QLd//cP6ukj6gYeGv4O8xf56foBACUF7ugNAP8OC+AAAOrj+uoS
9/L+IeoD3hv68hze89769QcCC/oSAw7+9AoHCQTkFhz2/uscAekl/wucDpfl+uEqCAQOGBAI5PwS/hoCCgABDPn6Dx73Ox762ATr+cwIBO3s/PUNKu/o8xr9
EBzp9gQN7Nr7+Pz9IQHxCAATAOEF/QoFJgnsAeb79hMOK/Y3BxoQ8PIl7AbtEfkFIrMVFtsGCAkEDPciBgUaEAL9AfP7+9Et9Ozq3wf/Ay/+EvzpEAEQBQD5
BfsMC+HrAP34/O75+QgDFevn5hTwGe8G"""),
]


@needs_bge
@pytest.mark.parametrize("of, text, numbers", KNOWN, ids=[text[:12] for _, text, _ in KNOWN])
def test_bge_small_gives_the_vectors_it_is_known_to_give(of, text, numbers):
    """How near is near enough. Measured on one processor: two versions of ONNX Runtime come to a cosine of 0.997 or more.
    Leaving out the instruction, or putting it where it does not belong, comes to 0.941 to 0.964, and the mean of all word
    pieces instead of the first to 0.939 to 0.947. So the limit is as wide as it can be and still tell those apart."""
    known = np.frombuffer(base64.b64decode(numbers), dtype=np.int8).astype(np.float32)
    [vector] = vectorise(BGE_SMALL)([text], of=of)
    assert np.linalg.norm(vector) == pytest.approx(1, abs=1e-5)
    assert float(vector @ known / np.linalg.norm(known)) > 0.97


@needs_bge
def test_bge_small_finds_the_passage_that_answers_and_reads_further_than_minilm():
    make = vectorise(BGE_SMALL)
    alike = make(QUESTIONS, of="question") @ make(PASSAGES[:3]).T
    assert alike.argmax(axis=1).tolist() == [2, 1]
    # Some 400 word pieces of one kind and then the only sentence that matters: MiniLM stops at 256.
    long = "The weather was fine. " * 80
    for model, reads_it in ((BGE_SMALL, True), (ENGLISH_EMBEDDER_MODEL, False)):
        if model == BGE_SMALL or models.has_files("embedder"):
            without, with_it = vectorise(model)([long, long + PASSAGES[2]])
            assert (float(without @ with_it) < 0.9999) is reads_it, model


@needs_bge
def test_a_vector_of_bge_small_does_not_depend_on_the_texts_beside_it():
    """Of 8-bit weights it would, when they are read in one batch: so the same passage has the same vector in every set."""
    make = vectorise(BGE_SMALL)
    for text, vector in zip(PASSAGES[:5], make(PASSAGES[:5])):
        np.testing.assert_allclose(make([text])[0], vector, atol=1e-6)


def test_the_instruction_stands_before_a_question_and_never_before_a_passage(stand_in):
    make = vectorise(BGE_SMALL)
    make(PASSAGES)
    make(QUESTIONS, of="question")
    make(["a " * 100_000], of="question")
    read = models._embedder(BGE_SMALL).model.read
    assert read[:len(PASSAGES)] == PASSAGES
    assert read[len(PASSAGES):-1] == [INSTRUCTION + question for question in QUESTIONS]
    assert read[-1].startswith(INSTRUCTION + "a a") and len(read[-1]) < 2000  # no more of it than the model reads
    assert make([]).shape == (0, 384)


# --------------------------------------------------------------------------- #
# How a model is opened
# --------------------------------------------------------------------------- #

Opened = Tuple[str, List[Dict[str, Any]], Dict[str, Any]]


@pytest.fixture
def opened(no_files, monkeypatch) -> List[Opened]:
    """Stands in for ONNX Runtime and for the file of every model. What is in the list is how each session was opened: the
    folder of its model, the options it was given, and what else."""
    sessions: List[Opened] = []

    class Options:
        pass

    class Session:
        def __init__(self, path: str, *options: Any, **how: Any) -> None:
            self.of = Path(path).parent.name
            sessions.append((self.of, [vars(one) for one in options], how))

        def get_inputs(self) -> List[Any]:
            return [SimpleNamespace(name="input_ids")]

        def get_outputs(self) -> List[Any]:
            return [SimpleNamespace(shape=[None, None, 384])]

        def run(self, _: Any, feed: Dict[str, np.ndarray]) -> List[np.ndarray]:
            texts = len(feed["input_ids"])
            return [np.ones((texts, 1) if "reader" in self.of or self.of == "reranker" else (texts, 1, 384), dtype=np.float32)]

    class Tokenizer:
        @staticmethod
        def from_file(path: str) -> "Tokenizer":
            return Tokenizer()

        def enable_truncation(self, most: int) -> None: ...

        def enable_padding(self) -> None: ...

        def encode_batch(self, texts: Sequence[Any]) -> List[Any]:
            return [SimpleNamespace(ids=[1], attention_mask=[1], type_ids=[0]) for _ in texts]

    library = ModuleType("onnxruntime")
    library.InferenceSession, library.SessionOptions = Session, Options  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "onnxruntime", library)
    monkeypatch.setattr("tokenizers.Tokenizer", Tokenizer)
    monkeypatch.setattr("src.embedder.PROJECT_ROOT", models.PROJECT_ROOT)
    for name in ("embedder", "reranker", "bge_small", "small_reader"):
        no_files(name)
    return sessions


def _read(by: str) -> None:
    getattr(rereading, by)("rent?", _hits(3), SET, SecondReading(), ListDesk())


def test_the_library_s_models_are_opened_as_they_always_were(opened):
    """With no options at all, so with as many threads as ONNX Runtime takes by itself. A request that adds files may have
    a thousand passages to work through before the host ends it. That pipelines are here must not change it."""
    Embedder(engine="onnx")
    CrossEncoderReranker(engine="onnx").model
    assert opened == [(name, [], {"providers": ["CPUExecutionProvider"]}) for name in ("embedder", "reranker")]


def test_an_extra_model_takes_one_thread(opened):
    for model in (BGE_SMALL, ENGLISH_EMBEDDER_MODEL):  # the second as in a script: no library has it open
        vectorise(model)
    _read("reader")
    _read("small_reader")
    alone = [{"intra_op_num_threads": 1}]
    assert opened == [(name, alone, {"providers": ["CPUExecutionProvider"]}) for name in ("bge_small", "embedder", "reranker", "small_reader")]


@needs_models
@pytest.mark.parametrize("kind, name", [("OnnxSentenceModel", "embedder"), ("OnnxCrossEncoder", "reranker")])
def test_every_option_of_the_library_s_sessions_is_what_it_is_without_any(kind, name):
    """The same with ONNX Runtime itself: what it says of our session, and of one opened as the line on the live site does."""
    import onnxruntime

    def said(session: Any) -> Dict[str, Any]:
        options = session.get_session_options()
        every = {one: getattr(options, one) for one in dir(options) if not one.startswith("_")}
        return {**{one: value for one, value in every.items() if not callable(value)}, "providers": session.get_provider_options()}

    make = getattr(onnx_models, kind)
    plain = said(onnxruntime.InferenceSession(str(models.folder(name) / "model.onnx"), providers=["CPUExecutionProvider"]))
    ours, extra = said(make(models.folder(name))._session), said(make(models.folder(name), threads=1)._session)
    assert ours == plain and "intra_op_num_threads" in plain
    assert {one for one in plain if extra[one] != plain[one]} == {"intra_op_num_threads"} and extra["intra_op_num_threads"] == 1


# --------------------------------------------------------------------------- #
# The library keeps its own model
# --------------------------------------------------------------------------- #

FIRST = ["Camels live in deserts and store fat in their humps.", "The rent is due on the first day of each month."]
THEN = "Penguins live in the Southern Hemisphere."


@pytest.fixture
def library(tmp_path, monkeypatch, database_url) -> Iterator[RAGPipeline]:
    """The library of a server set up as the hosted one, with pipelines turned on."""
    for name, value in {
        "DATABASE_URL": database_url, "RAG_STORAGE": "database", "RAG_PIPELINES__ENABLED": "true",
        "RAG_APP__PROJECT_ROOT": str(tmp_path / "data"),
    }.items():
        monkeypatch.setenv(name, value)
    reset_settings_cache()
    reset_engine()
    reset_secret_store()
    with TestClient(create_app()) as client:
        client.app.state.pipeline.ingest_documents(FIRST)  # type: ignore[attr-defined]
        yield client.app.state.pipeline  # type: ignore[attr-defined]
    monkeypatch.undo()
    reset_settings_cache()
    reset_engine()
    reset_secret_store()


def _stored() -> Dict[str, Tuple[bytes, str]]:
    with session_scope() as db:
        return {row.text: (row.embedding, row.details["_embedded_by"]) for row in db.scalars(select(Chunk))}


def _found(library: RAGPipeline) -> List[Tuple[str, float]]:
    return [(one["text"], one["hybrid_score"]) for question in QUESTIONS for one in library.search(question, k=2, viewer=NO_FILTER)]


@needs_models
@pytest.mark.parametrize("file", ["a stand-in", pytest.param("the real one", marks=needs_bge)])
def test_a_pipeline_s_model_never_becomes_the_library_s(library, monkeypatch, request, file):
    """The guard of the store goes by the length of a vector (tests/test_vector_length.py) and would not notice these."""
    if file == "a stand-in":
        request.getfixturevalue("stand_in")
    own = library.uncached_embedder
    stored, found, asked = _stored(), _found(library), library.embed_queries(NO_FILTER, QUESTIONS)
    assert set(stored) == set(FIRST)

    make = vectorise(BGE_SMALL)
    theirs = {text: make([text])[0] for text in [*FIRST, THEN]}
    make(QUESTIONS, of="question")
    assert make.numbers == library.embedder.dimension == 384  # why the length says nothing

    # Nothing of the library has moved: its model, its stored vectors, those of its questions, and what it finds.
    assert library.uncached_embedder is own and type(own) is Embedder and type(own.model) is onnx_models.OnnxSentenceModel
    assert (library.embedder.model_name, own.query_prefix) == (ENGLISH_EMBEDDER_MODEL, "")
    assert _stored() == stored and _found(library) == found
    assert np.array_equal(library.embed_queries(NO_FILTER, QUESTIONS), asked)

    # A file that is added now gets vectors of the library's model, and so does one that is worked out anew.
    library.ingest_documents([THEN])
    fresh = onnx_models.OnnxSentenceModel(models.folder("embedder"))
    now = _stored()
    assert set(now) == {*FIRST, THEN}
    for text, (vector, by) in now.items():
        kept = np.frombuffer(vector, dtype=np.float32)
        assert by == ENGLISH_EMBEDDER_MODEL
        assert float(kept @ fresh.encode([text])[0]) > 0.9999
        assert float(kept @ theirs[text]) < 0.5  # the test would see the other model's


def test_the_library_cannot_be_set_to_the_second_model():
    """Whoever sets the server's own model to it is told so at the start, as for any other but MiniLM."""
    with pytest.raises(ValueError, match="only supports all-MiniLM-L6-v2, not bge-small-en-v1.5"):
        Embedder(BGE_SMALL, engine="onnx")


# --------------------------------------------------------------------------- #
# What is here, and what is not
# --------------------------------------------------------------------------- #

VECTORS = {"vectors.minilm": "embedder", "vectors.bge_small": "bge_small"}
READERS = {"second_reading.reader": "reranker", "second_reading.small_reader": "small_reader"}


@pytest.fixture
def no_files(tmp_path, monkeypatch) -> Callable[[str], None]:
    """A server without any model file, and what puts one there."""
    monkeypatch.setattr(models, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr("src.reranker.PROJECT_ROOT", tmp_path)

    def put(name: str) -> None:
        models.folder(name).mkdir(parents=True)
        for file in ("model.onnx", "tokenizer.json"):
            (models.folder(name) / file).touch()

    return put


def test_an_option_is_offered_only_where_its_files_are(no_files):
    of_models = {**VECTORS, **READERS, "vectors.any_other": None}
    pipelines = {
        "vectors.bge_small": Pipeline(vectors=Vectors(model=BGE_SMALL)),
        "second_reading.small_reader": Pipeline(second_reading=SecondReading(by="small_reader")),
    }

    def offered() -> List[str]:
        return [option for option in registry.offered(hosted=True) if option in of_models]

    assert offered() == []
    for option, pipeline in pipelines.items():
        assert "This choice is not there yet." in [problem.message for problem in registry.problems(pipeline, hosted=True)], option
    here: List[str] = []
    for option, folder in {**VECTORS, **READERS}.items():
        no_files(folder)
        here.append(option)
        assert offered() == here
    for option, pipeline in pipelines.items():
        setting = registry.BY_ID[option].when.setting  # type: ignore[union-attr]
        assert setting not in [problem.field for problem in registry.problems(pipeline, hosted=True)]
    assert not models.ready("vectors.no_such") and not rereading.ready("second_reading.no_such")


def test_half_a_download_is_no_model(no_files):
    no_files("bge_small")
    (models.folder("bge_small") / "tokenizer.json").unlink()
    assert not models.ready("vectors.bge_small")


@pytest.mark.parametrize("model", [BGE_SMALL, ENGLISH_EMBEDDER_MODEL, "intfloat/multilingual-e5-small", "../../etc", "no such model"])
def test_a_model_that_is_not_here_is_refused_in_a_sentence(no_files, model):
    with pytest.raises(Refused) as refused:
        vectorise(model)
    assert (refused.value.code, refused.value.details) == ("model_not_here", {"model": model})
    assert refused.value.message == f"This server does not have the model {model}. Choose another one."


def test_a_reader_that_is_not_here_is_refused_in_a_sentence(no_files):
    for read in (rereading.reader, rereading.small_reader):
        assert read("rent?", [], SET, SecondReading(), ListDesk()) == []  # nothing to read
        with pytest.raises(Refused, match="does not have the model for this second reading") as refused:
            read("rent?", _hits(3), SET, SecondReading(), ListDesk())
        assert refused.value.code == "model_not_here"


def test_a_damaged_file_is_told_and_does_not_stay(no_files):
    no_files("bge_small")  # two empty files
    no_files("small_reader")
    for ask in (lambda: vectorise(BGE_SMALL), lambda: rereading.small_reader("rent?", _hits(3), SET, SecondReading(), ListDesk())):
        for _ in range(2):
            with pytest.raises(Refused, match="could not be loaded on this server") as refused:
                ask()
            assert (refused.value.code, refused.value.status) == ("model_does_not_load", 503)


def test_a_server_without_the_second_model_starts_and_serves(library, no_files):
    assert library.search("camels", k=1)[0]["text"] == FIRST[0]
    assert not registry.BY_ID["vectors.bge_small"].there()


# ---- Any other model, on a computer of one's own ---- #


@pytest.fixture
def downloads(tmp_path, monkeypatch) -> Callable[..., None]:
    """The engine of a computer of one's own, and an empty folder of downloads to put models into."""
    from huggingface_hub import constants

    monkeypatch.setenv("RAG_EMBEDDER__ENGINE", "torch")
    monkeypatch.setenv("RAG_EMBEDDER__DEVICE", "cpu")
    reset_settings_cache()
    monkeypatch.setattr(constants, "HF_HUB_CACHE", str(tmp_path / "hub"))

    def put(name: str, *files: str) -> None:
        at = tmp_path / "hub" / f"models--{name.replace('/', '--')}"
        (at / "refs").mkdir(parents=True)
        (at / "refs" / "main").write_text("abc")
        (at / "snapshots" / "abc").mkdir(parents=True)
        for file in files:
            (at / "snapshots" / "abc" / file).touch()

    return put


def test_another_model_can_be_chosen_only_if_it_was_downloaded_before(downloads, monkeypatch):
    asked_for: List[Tuple[str, Dict[str, Any]]] = []

    class Loaded(StandIn):
        def __init__(self, name: str, **how: Any) -> None:
            super().__init__(Path(name))
            asked_for.append((name, how))

    library = ModuleType("sentence_transformers")
    library.__spec__, library.SentenceTransformer = ModuleSpec(library.__name__, None), Loaded  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, library.__name__, library)
    assert models.others() == [] and not models.ready("vectors.any_other") and not models.ready("vectors.minilm")
    downloads("sentence-transformers/all-MiniLM-L6-v2", "modules.json")
    assert models.ready("vectors.minilm") and not models.ready("vectors.any_other")
    downloads("some/chat-model", "config.json")  # makes no vectors
    downloads("intfloat/multilingual-e5-small", "modules.json")
    downloads("BAAI/bge-base-en-v1.5", "modules.json")
    assert models.others() == ["BAAI/bge-base-en-v1.5", "intfloat/multilingual-e5-small"] and models.ready("vectors.any_other")

    for name in ("some/chat-model", "some/model-nobody-has", "/etc", "../hub", "a" * 200):
        with pytest.raises(Refused, match="does not have the model"):
            vectorise(name)
    assert asked_for == []  # and so nothing went out for them

    for name, before in (("intfloat/multilingual-e5-small", ("query: ", "passage: ")), ("BAAI/bge-base-en-v1.5", (INSTRUCTION, ""))):
        make = vectorise(name)
        make(["rent"], of="question")
        make(["rent"])
        assert models._embedder(name).model.read == [f"{put}rent" for put in before]
        assert asked_for.pop()[1]["local_files_only"] is True and asked_for == []


def test_the_host_has_no_other_model(downloads, monkeypatch):
    downloads("intfloat/multilingual-e5-small", "modules.json")
    monkeypatch.setenv("RAG_EMBEDDER__ENGINE", "onnx")
    reset_settings_cache()
    assert models.others() == [] and not models.ready("vectors.any_other")
    with pytest.raises(Refused):
        vectorise("intfloat/multilingual-e5-small")


@pytest.mark.slow
def test_a_real_other_model_gives_the_vectors_it_gives_as_the_library_s(monkeypatch):
    name = "intfloat/multilingual-e5-small"
    monkeypatch.setenv("RAG_EMBEDDER__ENGINE", "torch")
    reset_settings_cache()
    expected = Embedder(name, device="cpu", engine="torch")  # downloads it
    monkeypatch.setattr(models, "OPEN", {})
    make = vectorise(name)
    assert make.numbers == 384 and models.ready("vectors.any_other") and name in models.others()
    for of, kind in (("passage", "passage"), ("question", "query")):
        theirs = expected.encode(PASSAGES[:3], show_progress=False, input_type=kind)
        np.testing.assert_allclose(make(PASSAGES[:3], of=of), theirs, atol=1e-5)  # type: ignore[arg-type]


# --------------------------------------------------------------------------- #
# The extra models in memory
# --------------------------------------------------------------------------- #


class Model:
    """Something that can be seen going out of memory."""


def test_the_old_one_goes_before_the_new_one_comes(with_places):
    with_places(1)
    beside, seen = Beside(), []

    def load() -> Model:
        seen.append([gone() is None for gone in made])
        model = Model()
        made.append(weakref.ref(model))
        return model

    made: List[Any] = []
    first = weakref.ref(beside.get("a", load))
    assert beside.get("a", load) is first() and len(made) == 1  # loaded once
    beside.get("b", load)
    beside.get("a", load)
    assert seen == [[], [True], [True, True]]
    assert [one() is not None for one in made] == [False, False, True]


def test_with_two_places_the_one_goes_that_was_asked_for_longest_ago(with_places):
    with_places(2)
    beside, loaded = Beside(), []

    def ask(name: str) -> Any:
        return weakref.ref(beside.get(name, lambda: loaded.append(name) or Model()))  # type: ignore[func-returns-value]

    first, second = ask("a"), ask("b")
    for name in "abab":
        ask(name)
    assert loaded == ["a", "b"] and first() is not None and second() is not None  # both stay, question after question
    ask("a")
    third = ask("c")
    assert (first() is None, second() is None, third() is None) == (False, True, False) and loaded == ["a", "b", "c"]


def test_a_call_that_still_works_with_the_old_one_keeps_it(with_places):
    with_places(1)
    beside = Beside()
    in_use = beside.get("a", Model)
    assert beside.get("b", Model) is not in_use and not beside.has(in_use)
    gone = weakref.ref(in_use)
    del in_use
    assert gone() is None


def test_several_calls_at_once_load_it_once():
    beside, loaded, all_here = Beside(), [], threading.Barrier(4)

    def ask(_: int) -> Any:
        all_here.wait(timeout=60)
        return beside.get("a", lambda: loaded.append(1) or Model())  # type: ignore[func-returns-value]

    with ThreadPoolExecutor(4) as pool:
        got = list(pool.map(ask, range(4)))
    assert len(loaded) == 1 and len(set(map(id, got))) == 1


def test_one_that_does_not_load_leaves_the_place_free(with_places):
    with_places(1)
    beside = Beside()
    beside.get("a", Model)
    with pytest.raises(OSError):
        beside.get("b", lambda: open("/no/such/file"))
    assert isinstance(beside.get("a", Model), Model)


def test_each_goes_when_nobody_asks_for_it(monkeypatch, with_places):
    with_places(2)

    class Clock:
        now = 1000.0

        def monotonic(self) -> float:
            return self.now

    class Timer:
        def __init__(self, seconds: float, then: Callable[[], None]) -> None:
            self.seconds, self.then, self.daemon = seconds, then, False

        def start(self) -> None:
            assert self.daemon  # it must not keep a server from ending
            timers.append(self)

    timers: List[Timer] = []
    given_back: List[int] = []
    clock = Clock()
    monkeypatch.setattr(models, "_give_back", lambda: given_back.append(1))
    monkeypatch.setattr(models, "time", clock)
    monkeypatch.setattr(models.threading, "Timer", Timer)
    beside = Beside()
    gone = weakref.ref(beside.get("a", Model))
    clock.now += 200
    beside.get("a", Model)  # asked for again
    assert [timer.seconds for timer in timers] == [UNUSED_S]  # one watch, however many ask
    clock.now += 100
    timers.pop().then()
    assert gone() is not None and [timer.seconds for timer in timers] == [200] and given_back == []  # the rest of its time
    clock.now += 200
    timers.pop().then()
    assert gone() is None and timers == [] and given_back == [1]  # or the server would be as large as before
    assert isinstance(beside.get("a", Model), Model) and len(timers) == 1  # and it can come back

    clock.now += 100
    late = weakref.ref(beside.get("b", Model))
    clock.now += 200
    timers.pop().then()  # the time of the one is over, and the other has 100 left
    assert not beside.has(None) and late() is not None and [timer.seconds for timer in timers] == [100] and given_back == [1, 1]
    clock.now += 100
    timers.pop().then()
    assert late() is None and timers == [] and given_back == [1, 1, 1]


@needs_models
def test_the_second_model_and_the_readers_share_the_places(stand_in, with_places):
    with_places(1)
    library = Embedder(ENGLISH_EMBEDDER_MODEL, engine="onnx")
    vectorise(BGE_SMALL)(["rent"])
    second = weakref.ref(models._embedder(BGE_SMALL))
    assert models.beside.has(second())
    _read("reader")
    assert second() is None  # at once, and not when Python next looks for garbage
    vectorise(ENGLISH_EMBEDDER_MODEL)(["rent"])  # the library's: the reader stays
    assert [type(held.model) for held in models.beside._held.values()] == [onnx_models.OnnxCrossEncoder]
    assert models._embedder(ENGLISH_EMBEDDER_MODEL) is library


# ---- Whether a pipeline fits ---- #

SITE_S, OWN = ENGLISH_EMBEDDER_MODEL, BGE_SMALL
#: What a pipeline chooses, whether the site's second reading is turned on, and how many extra models that makes.
NEEDS = [
    (SITE_S, "off", False, 0), (SITE_S, "chat_model", False, 0), (OWN, "off", False, 1), (OWN, "chat_model", True, 1),
    (SITE_S, "reader", False, 1), (SITE_S, "reader", True, 0), (SITE_S, "small_reader", False, 1), (SITE_S, "small_reader", True, 1),
    (OWN, "reader", False, 2), (OWN, "reader", True, 1), (OWN, "small_reader", False, 2), (OWN, "small_reader", True, 2),
]


def _of(vectors: str, by: Any) -> Pipeline:
    return Pipeline(vectors=Vectors(model=vectors), second_reading=SecondReading(by=by))


def _library(second_reading: bool, engine: str = "onnx") -> Any:
    """Its settings are its own: an admin may have changed them while the server ran, and ``get_settings`` does not know."""
    return SimpleNamespace(settings=Settings(embedder={"engine": engine}, reranker={"enabled": second_reading}))


def test_how_many_places_there_are(monkeypatch):
    """Two on a computer of one's own. That the hosted site has one is set where its other bounds are."""
    assert models.places() == 2 and models.places(Settings(pipelines={"extra_models": 3})) == 3
    assert '"RAG_PIPELINES__EXTRA_MODELS": "1"' in (PROJECT_ROOT / "src" / "api" / "hosted.py").read_text()
    monkeypatch.setenv("RAG_PIPELINES__EXTRA_MODELS", "1")
    reset_settings_cache()
    assert models.places() == 1


@pytest.mark.parametrize("vectors, by, second_reading, needs", NEEDS)
def test_what_is_said_of_a_pipeline_is_what_its_questions_load(opened, with_places, vectors, by, second_reading, needs):
    library = _library(second_reading)
    site_s = [Embedder(engine="onnx"), CrossEncoderReranker(engine="onnx").model if second_reading else None]
    pipeline, before = _of(vectors, by), len(opened)

    def loaded_by_three_questions() -> int:
        models.beside.let_go()
        del opened[before:]
        for _ in range(3):
            vectorise(vectors)(["rent?"], of="question")
            if by in ("reader", "small_reader"):
                _read(by)
        return len(opened) - before

    with_places(2)
    assert room_for(library, pipeline) == (needs, 2, None) and loaded_by_three_questions() == needs
    with_places(1)
    room = room_for(library, pipeline)
    assert room[:2] == (needs, 1) and (room.problem is None) == (needs < 2)
    assert loaded_by_three_questions() == (needs if needs < 2 else 6)  # what the problem is about: both, for every question
    assert site_s


@pytest.mark.parametrize("by, second_reading, way_out, instead", [
    ("small_reader", True, "Choose the site's own second reader, or the site's own vectors.", [(OWN, "reader"), (SITE_S, "small_reader")]),
    ("small_reader", False, "Choose the site's own vectors, or do without a second reader.", [(SITE_S, "small_reader"), (OWN, "off")]),
    ("reader", False, "Choose the site's own vectors, or do without a second reader.", [(SITE_S, "reader"), (OWN, "off")]),
])
def test_the_way_out_that_is_named_is_one(with_places, by, second_reading, way_out, instead):
    """The site's own second reader is one only where the site has it on: else it is an extra model like the other."""
    with_places(1)
    library = _library(second_reading)
    problem = room_for(library, _of(OWN, by)).problem
    assert problem == ("second_reading.by", f"This pipeline needs two extra models in memory, and this site holds one. {way_out}")
    for vectors, reader_ in instead:
        assert room_for(library, _of(vectors, reader_)).problem is None


def test_with_pytorch_a_pipeline_loads_a_second_reader_of_its_own(with_places):
    with_places(1)
    assert room_for(_library(True, engine="torch"), _of(OWN, "reader")).needs == 2


# --------------------------------------------------------------------------- #
# The second readers
# --------------------------------------------------------------------------- #

ABOUT_THE_SET = {
    "When does the lease begin?": 0, "How much is the rent?": 1, "Who pays for repairs?": 2, "Is the laundry open on Sundays?": 8,
}


def _hits(count: int, passages: Any = SET) -> List[Hit]:
    return [Hit(row, 1 / (60 + row), {"vector": row + 1}) for row in range(min(count, len(passages)))]


@pytest.fixture
def counting_reader(monkeypatch) -> Iterator[List[str]]:
    """Stands in for both readers' files. It likes long passages best; what it read is in the list."""
    read: List[str] = []

    class Reader:
        max_length = 512

        def predict(self, pairs: Sequence[Tuple[str, str]], **_: Any) -> np.ndarray:
            read.extend(text for _, text in pairs)
            return np.array([len(text) for _, text in pairs], dtype=np.float32)

    monkeypatch.setattr(rereading, "_model", lambda option_id: Reader())
    yield read


@needs_models
@pytest.mark.parametrize("question", ABOUT_THE_SET)
def test_the_reader_orders_as_the_library_s_second_reading_does(question):
    hits = _hits(9)
    theirs = CrossEncoderReranker(engine="onnx").rerank(question, [{"text": SET.texts[hit.row], "row": hit.row} for hit in hits], top_n=9)
    ours = rereading.reader(question, hits, SET, SecondReading(by="reader", reads=10), ListDesk())
    assert [hit.row for hit in ours] == [one["row"] for one in theirs]
    np.testing.assert_allclose([hit.score for hit in ours], [one["rerank_score"] for one in theirs], atol=1e-4)
    assert SET.texts[ours[0].row] == SET.texts[ABOUT_THE_SET[question]]
    assert {hit.row: hit.ranks for hit in ours} == {hit.row: hit.ranks for hit in hits}  # its places in the searches stay


@needs_small_reader
@pytest.mark.parametrize("question", ABOUT_THE_SET)
def test_the_small_reader_puts_the_same_passage_first(question):
    ours = rereading.small_reader(question, _hits(9), SET, SecondReading(by="small_reader", reads=10), ListDesk())
    assert SET.texts[ours[0].row] == SET.texts[ABOUT_THE_SET[question]] and len(ours) == 9


@needs_models
def test_the_reader_is_the_one_that_the_library_has_open():
    library = CrossEncoderReranker(engine="onnx")
    _read("reader")
    assert models.beside.has(rereading._library_s())
    library.model  # turned on in the settings since
    assert rereading._library_s() is library.model and not models.beside.has(library.model)


@pytest.mark.parametrize("read", [rereading.reader, rereading.small_reader], ids=["reader", "small reader"])
def test_a_reader_reads_the_best_and_no_more_than_it_is_told(counting_reader, read, monkeypatch):
    long = set_of({"doc": {"name": "a", "kind": "text", "added_at": 0, "labels": (), "passages": [
        (None, (), "word " * (1 + n % 7)) for n in range(60)]}})
    hits = _hits(60, long)
    for reads in (5, 10, 50):
        counting_reader.clear()
        ours = read("word?", hits, long, SecondReading(reads=reads), ListDesk())
        assert counting_reader == long.texts[:reads] and sorted(hit.row for hit in ours) == list(range(reads))
        assert ours == sorted(ours, key=lambda hit: (-hit.score, hit.row))  # equals stay as they came
    assert hits == _hits(60, long)
    monkeypatch.setenv("RAG_STORAGE", "database")
    reset_settings_cache()
    for reads, read_there in ((5, 5), (20, 20), (50, 20)):
        counting_reader.clear()
        assert len(read("word?", hits, long, SecondReading(reads=reads), ListDesk())) == len(counting_reader) == read_there


def test_a_reader_asks_the_chat_model_nothing_and_is_given_no_more_than_it_reads(counting_reader):
    desk = ListDesk()
    book = dataclasses.replace(SET, texts=["word " * 40_000, *SET.texts[1:]])
    rereading.reader("word?", _hits(1, book), book, SecondReading(), desk)
    assert desk.asked == [] and len(counting_reader[0]) <= 512 * 5  # turning all of it into tokens takes the memory


# --------------------------------------------------------------------------- #
# What is downloaded
# --------------------------------------------------------------------------- #


@pytest.fixture
def script(tmp_path, monkeypatch) -> Any:
    spec = importlib.util.spec_from_file_location("fetch_models_here", PROJECT_ROOT / "scripts" / "fetch_models.py")
    assert spec is not None and spec.loader is not None
    fetch_models = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(fetch_models)
    monkeypatch.setattr(fetch_models, "TARGET", tmp_path / "models")
    monkeypatch.setattr(fetch_models, "fetch", lambda url, checksum, lost: (url.encode(), lost))
    return fetch_models


def _fetched(script: Any) -> List[str]:
    return sorted(path.relative_to(script.TARGET).as_posix() for path in script.TARGET.rglob("*") if path.is_file())


def test_the_hosted_build_fetches_no_model_that_it_does_not_name(script):
    """What it fetches goes into the function, which has to stay under the host's limit."""
    script.main()
    assert _fetched(script) == ["embedder/model.onnx", "embedder/tokenizer.json", "reranker/model.onnx", "reranker/tokenizer.json"]
    assert json.loads((PROJECT_ROOT / "vercel.json").read_text())["services"]["backend"]["buildCommand"] == "python scripts/fetch_models.py"
    for ignored in (".gitignore", ".vercelignore"):
        assert any(line.strip("/") == "models" for line in (PROJECT_ROOT / ignored).read_text().splitlines()), ignored


def test_the_second_model_is_fetched_by_its_name_into_the_folder_it_is_read_from(script):
    script.main("bge_small")
    assert _fetched(script) == ["bge_small/model.onnx", "bge_small/tokenizer.json"]
    assert models.folder("bge_small").relative_to(PROJECT_ROOT).as_posix() == "models/bge_small"
    with pytest.raises(SystemExit, match="There is only embedder, reranker, bge_small"):
        script.main("bge_large")
