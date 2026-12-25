"""The worked example on the home page is what the pipeline makes of its texts today.

Its files are checked in, so a change to the chunker, the models, the prompt or
a search setting leaves them behind.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
from unittest.mock import patch

import numpy as np
import pytest

from scripts import build_example as example
from src.chunker import TextChunker
from src.config import PROJECT_ROOT, ChunkerSettings, Settings
from src.loaders import default_registry

needs_models = pytest.mark.skipif(
    not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists(),
    reason="run scripts/fetch_models.py first",
)

LIBRARY = json.loads(example.LIBRARY.read_text(encoding="utf-8"))

STALE = "the example is out of date: run python scripts/build_example.py and read what changed"

#: How close the scores of these steps have to be: machines differ in the last digits.
CLOSE = {"word_search": 1e-3, "meaning_search": 1e-3, "merge": 5e-4}

#: The second reader the scores shown are from: how the checksums of its files begin.
SECOND_READER = {"model.onnx": "c80a8b34256e", "tokenizer.json": "d241a60d5e8f"}

#: How far its scores may be from the ones shown: any one of them, and the ten of a question on average. It works in
#: 8-bit numbers, which turn a difference in the last digit into tenths. The farthest seen on another machine is 0.80
#: and 0.22, on some of GitHub's with onnxruntime 1.23. With the wrong texts it is 17 and 6.
ONE_SCORE, TEN_SCORES = 2.0, 0.6


@pytest.fixture(scope="module")
def pipeline(tmp_path_factory):
    """The one the example is made with, here on a machine with settings of its
    own. They must not count: the example is the product's, not the machine's."""
    own = tmp_path_factory.mktemp("own") / ".env"
    own.write_text("RAG_CHUNKER__CHUNK_SIZE=200\n", encoding="utf-8")
    with (
        patch.dict(Settings.model_config, env_file=str(own)),
        patch.dict(os.environ, RAG_RETRIEVAL__RRF_K="5", VFR_RETRIEVAL__CANDIDATES_PER_MODALITY="2"),
        example.example_pipeline() as pipeline,
    ):
        yield pipeline


@pytest.mark.parametrize("document", LIBRARY["documents"], ids=lambda document: document["document_name"])
def test_the_texts_are_cut_as_the_chunker_cuts_them(document):
    path, sizes = example.SOURCES / document["document_name"], ChunkerSettings()
    pages, chunker = default_registry().find(path).load(path).pages, TextChunker(sizes.chunk_size, sizes.overlap)
    cut = [chunk["text"] for page in pages for chunk in chunker.chunk_text(page.text)]
    assert [p["text"] for p in LIBRARY["passages"] if p["doc_id"] == document["doc_id"]] == cut, STALE


@needs_models
def test_the_library_and_its_vectors_are_what_adding_the_files_gives(pipeline):
    assert example.describe_library(pipeline) == LIBRARY, STALE
    kept = np.frombuffer(example.VECTORS.read_bytes(), dtype="<f4").reshape(LIBRARY["count"], LIBRARY["dimension"])
    np.testing.assert_allclose(example.passage_vectors(pipeline), kept, atol=1e-4, err_msg=STALE)


@needs_models
def test_the_second_reader_is_the_one_the_scores_shown_are_from():
    """Its scores cannot tell: with other 8-bit weights they are no farther off than on another machine."""
    files = PROJECT_ROOT / "models" / "reranker"
    found = {name: hashlib.sha256((files / name).read_bytes()).hexdigest()[:12] for name in SECOND_READER}
    assert found == SECOND_READER, f"{STALE}, then change SECOND_READER"


@needs_models
def test_every_question_takes_the_steps_that_are_shown(pipeline, monkeypatch):
    shown = json.loads(example.QUESTIONS_WORKED.read_text(encoding="utf-8"))
    assert [question["id"] for question in shown] == [question.id for question in example.QUESTIONS]
    model = pipeline._get_reranker().model
    monkeypatch.setattr(model, "predict", _held_to_the_shown_scores(model.predict, shown))
    for question, before in zip(example.QUESTIONS, shown):
        now = example.work_through(pipeline, question)
        for step, close in CLOSE.items():
            changed = _changed(_take_ranking(now, step), _take_ranking(before, step), close)
            assert changed == {}, f"{question.id}, {step}: {STALE}"
        np.testing.assert_allclose(_take_vector(now), _take_vector(before), atol=1e-4, err_msg=STALE)
        passages = now["steps"].pop("passages")
        for chunk_id, passage in before["steps"].pop("passages").items():
            assert passages.get(chunk_id, passage) == passage, STALE
        assert now == before, STALE


def _held_to_the_shown_scores(predict, shown):
    """The second reading: checks that it is given the texts shown, and that its
    scores are near the ones shown, then goes on with those. On another machine
    two passages that are nearly as good can change places, and then they would
    in the prompt and in the answer as well."""
    texts = {passage["chunk_id"]: passage["text"] for passage in LIBRARY["passages"]}
    scores = {
        (question["question"], texts[passage["chunk_id"]]): passage["score"]
        for question in shown for passage in question["steps"]["second_reading"]["passages"]
    }

    def read(pairs, **options):
        assert set(pairs) <= scores.keys(), STALE
        before = [scores[pair] for pair in pairs]
        now = predict(pairs, **options)
        apart = np.abs(now - before)
        assert apart.max() < ONE_SCORE and apart.mean() < TEN_SCORES, f"{STALE}\n{now}\n{before}"
        return before

    return read


def _take_ranking(question, step):
    steps = question["steps"][step]
    return (steps["lists"][0] if "lists" in steps else steps).pop("passages")


def _take_vector(question):
    return np.frombuffer(base64.b64decode(question.pop("vector_b64")), dtype="<f4")


def _changed(now, before, close):
    """The passages whose score in the one ranking is not close to that in the
    other. Passages that tie can swap places on another machine, and at the end
    of a list one can be left out for the other: that is not a change."""
    last = min(passage["score"] for passage in before)
    now, before = ({passage["chunk_id"]: passage["score"] for passage in ranking} for ranking in (now, before))
    pairs = {chunk_id: (now.get(chunk_id, last), before.get(chunk_id, last)) for chunk_id in now.keys() | before.keys()}
    return {chunk_id: pair for chunk_id, pair in pairs.items() if abs(pair[0] - pair[1]) > close}


def test_an_answer_is_numbered_by_the_passages_its_words_are_in():
    sent = [
        {"chunk_id": "a", "text": "Rent is due on the first. Guests may stay."},
        {"chunk_id": "b", "text": "Keys cost ten."},
    ]

    def cited(*rests_on):
        answer = (example.Sentence("Yes", ("Rent is due",)), example.Sentence("It is", rests_on))
        return example._cited(example.Question("rent", "Is rent due?", answer), sent)

    assert cited("Keys cost ten", "Rent is due", "Guests may stay") == ("Yes [1]. It is [2][1].", [
        {"rank": 1, "chunk_id": "a", "quote": "Rent is due"},
        {"rank": 2, "chunk_id": "b", "quote": "Keys cost ten"},
        {"rank": 1, "chunk_id": "a", "quote": "Rent is due"},
        {"rank": 1, "chunk_id": "a", "quote": "Guests may stay"},
    ])
    with pytest.raises(SystemExit, match="no passage sent on has the words 'Rent is free'"):
        cited("Rent is free")
