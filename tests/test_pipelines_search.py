"""The search of a pipeline (src/pipelines/searching/, src/pipelines/choosing.py).

First what no function here may do: give back, count, or be moved by a passage outside its mask. Then that the default
settings find what the site's own search finds, in the same order; then each setting by itself, with a result that can be
worked out by hand; then the bounds.
"""

from __future__ import annotations

import base64
import dataclasses
import json
import math
from typing import Any, Dict, List, Mapping, NamedTuple, Optional, Sequence, Tuple

import bm25s
import numpy as np
import pytest

from src.bm25_retriever import BM25Retriever
from src.chunker import TextChunker
from src.config import PROJECT_ROOT, reset_settings_cache
from src.hybrid_retriever import HybridRetriever
from src.pipelines import registry
from src.pipelines.choosing import choose
from src.pipelines.contracts import MEANING, WORDS, Hit, NotThereYet, PassageSet, Sending
from src.pipelines.searching import look
from src.pipelines.searching.look import Words
from src.pipelines.searching.merge import by_place, by_score
from src.pipelines.spec import Cutting, LargePieces, Only, Pipeline, Searching, Sent
from src.rrf import rrf_with_ranks
from tests.pipelines.standins import (
    LEASE,
    MAY_READ,
    NOTES,
    SET,
    SHARED,
    WordVectors,
    nearest_in_order,
    set_of,
    words_in_order,
)

EVERY = np.ones(len(SET), dtype=bool)
AS_CUT = Cutting()  # no large pieces
LARGE_SET = set_of(larges=True)


def _with_words(passages: PassageSet) -> PassageSet:
    """``passages`` with the real word search in place of the stand-in's."""
    return dataclasses.replace(passages, words=Words(passages.texts))


def _plain_set(texts: Sequence[str], vectors: Any = None, **fields: Any) -> PassageSet:
    """A set of ``texts``, all in one file unless ``documents`` says otherwise."""
    n = len(texts)
    given: Dict[str, Any] = {
        "vectors": np.zeros((n, 2), dtype=np.float32) if vectors is None else np.asarray(vectors, dtype=np.float32),
        "places": np.full((n, 2), -1), "documents": np.array(["doc"] * n, dtype=object), "pages": [None] * n, "headings": [()] * n,
        "facts": [{"index": index} for index in range(n)], "larges": [], "large_of": np.full(n, -1), "words": Words(texts), **fields,
    }
    return PassageSet(texts=texts, **given)


def _hits(*rows: int, scores: Optional[Sequence[float]] = None) -> List[Hit]:
    return [Hit(row, score, {MEANING: place}) for place, (row, score) in enumerate(zip(rows, scores or [1 / n for n in range(1, 99)]), 1)]


def _rows(found: Sequence[Any]) -> List[int]:
    return [one.row for one in found]


class Looked(NamedTuple):
    words: List[Hit]
    meaning: List[Hit]
    merged: List[Hit]
    sent: List[Sending]


def _straight(passages: PassageSet, question: str, vector: np.ndarray, rows: np.ndarray, pipeline: Pipeline = Pipeline()) -> Looked:
    """Every step of this package, one after the other, as ``run.py`` puts them together."""
    searching = pipeline.searching
    by_words = look.words(passages, question, vector, rows, searching)
    by_meaning = look.meaning(passages, question, vector, rows, searching)
    merged = {"place": by_place, "score": by_score}[searching.merge]({MEANING: by_meaning, WORDS: by_words}, searching)
    return Looked(by_words, by_meaning, merged, choose(merged, passages, rows, pipeline.sent, pipeline.cutting, vector))


# --------------------------------------------------------------------------- #
# What a person may read comes first
# --------------------------------------------------------------------------- #


def _two_worlds(seed: int) -> Tuple[PassageSet, PassageSet, np.ndarray]:
    """A set with files of others among a person's own, and the set of only the person's: the same passages in the same
    order. The third is the row in the first of each row of the second. A few passages stand in a file of each side."""
    rng = np.random.default_rng(seed)
    word = [f"word{n}" for n in range(30)]
    rows: List[Tuple[str, int, str, int]] = []  # document, index, text, large
    larges: List[str] = []
    for doc in rng.permutation(12):
        texts = [" ".join(rng.choice(word, size=rng.integers(1, 12))) for _ in range(rng.integers(1, 9))]
        for index, text in enumerate(texts):
            if index % 3 == 0:
                larges.append(" ".join(texts[index:index + 3]))
            rows.append((f"{'own' if doc % 2 else 'other'}-{doc}", index, text, len(larges) - 1))
    for at in rng.choice(len(rows), size=6, replace=False):  # what another file says word for word
        rows[at] = (*rows[at][:2], rows[0][2], rows[at][3])
    vectors = WordVectors()([text for _, _, text, _ in rows])

    def made_of(kept: Sequence[int]) -> PassageSet:
        kept_larges = sorted({rows[at][3] for at in kept})
        return _plain_set(
            [rows[at][2] for at in kept], vectors[list(kept)], documents=np.array([rows[at][0] for at in kept], dtype=object),
            facts=[{"index": rows[at][1]} for at in kept], larges=[larges[n] for n in kept_larges],
            large_of=np.array([kept_larges.index(rows[at][3]) for at in kept]),
        )

    own = [at for at, row in enumerate(rows) if row[0].startswith("own")]
    return made_of(range(len(rows))), made_of(own), np.array(own)


ALL_KINDS = [
    Pipeline(),
    Pipeline(searching=Searching(shortlist=5, k1=0.6, b=0.9, constant=1, meaning_weight=0.8)),
    Pipeline(searching=Searching(merge="score", meaning_weight=0.3), sent=Sent(count=6, variety=0.4)),
    Pipeline(searching=Searching(merge="score", scale="spread"), sent=Sent(count=8, neighbours=2, order="as_in_the_file")),
    Pipeline(cutting=Cutting(large=LargePieces()), sent=Sent(count=5, order="both_ends", nothing_below=0.2)),
    Pipeline(cutting=Cutting(large=LargePieces(swap="always")), sent=Sent(characters=1000, neighbours=1, variety=0.7)),
]


@pytest.mark.parametrize("pipeline", ALL_KINDS, ids=range(len(ALL_KINDS)))
def test_a_search_is_that_of_a_set_which_holds_nothing_else(pipeline):
    """The whole rule at once. Every list, place, score and text is, to the last bit, what it would be if the passages
    outside the mask did not exist."""
    found_anything = 0
    for seed in range(12):
        shared, alone, row_of = _two_worlds(seed)
        rows = shared.rows(frozenset(alone.documents))
        assert rows.sum() == len(alone) < len(shared)
        for question in ("word1 word2 word3", "word7 word7 word11", "word29"):
            vector = WordVectors()([question])[0]
            here, there = (_straight(s, question, vector, r, pipeline) for s, r in ((shared, rows), (alone, np.ones(len(alone), dtype=bool))))
            for ours, theirs in zip(here[:3], there[:3]):
                assert ours == [hit._replace(row=int(row_of[hit.row])) for hit in theirs]
            assert here.sent == [
                sending._replace(row=int(row_of[sending.row]), rows=tuple(int(row_of[row]) for row in sending.rows))
                for sending in there.sent
            ]
            sent = [row for sending in here.sent for row in sending.rows]
            assert len(sent) == len(set(sent))  # and nothing is sent twice
            found_anything += len(here.words) > 0 and len(here.sent) > 0
    assert found_anything > 20


@pytest.mark.parametrize("passages", [SET, _with_words(SET), LARGE_SET], ids=["stand-in", "words", "larges"])
def test_nothing_of_a_file_that_may_not_be_read_is_found_or_sent(passages):
    """Bob may read the house rules alone, and asks for the very words of the lease."""
    rows = passages.rows(MAY_READ["bob"])
    for pipeline in ALL_KINDS:
        for question in passages.texts:
            looked = _straight(passages, question, WordVectors()([question])[0], rows, pipeline)
            assert {passages.documents[hit.row] for hit in (*looked.words, *looked.meaning, *looked.merged)} <= {SHARED}
            assert {passages.documents[row] for sending in looked.sent for row in (sending.row, *sending.rows)} <= {SHARED}
            assert all(text not in sending.text for sending in looked.sent for text in passages.texts[:7])


def test_a_words_score_comes_from_the_searched_rows_alone():
    """"rent" is in two of my three passages. Files of others that are full of it, or longer than mine, move nothing."""
    mine = ["the rent is due", "rent and deposit are paid", "a quiet garden"]
    alone = Words(mine).scores("rent garden", np.ones(3, dtype=bool), 1.5, 0.75)
    assert alone[0] > 0 and alone[2] > alone[0]  # the rarer word counts more
    for others in (["rent"] * 40, ["garden " * 300] * 5, ["something else"], ["rent garden", ""]):
        behind = Words([*mine, *others]).scores("rent garden", np.arange(3 + len(others)) < 3, 1.5, 0.75)
        in_front = Words([*others, *mine]).scores("rent garden", np.arange(3 + len(others)) >= len(others), 1.5, 0.75)
        assert behind[:3].tolist() == in_front[-3:].tolist() == alone.tolist()
        assert not behind[3:].any() and not in_front[:-3].any()


def test_a_word_that_only_others_have_is_not_known():
    passages = _with_words(SET)
    assert look.words(passages, "boiler", np.zeros(384), passages.rows(MAY_READ["bob"]), Searching()) == []
    assert _rows(look.words(passages, "boiler", np.zeros(384), EVERY, Searching())) == [5]


def test_only_narrows_what_may_be_read_and_never_widens_it():
    """Bob asks for the lease by its id: there is nothing for him to search. Ann finds only the lease in it."""
    passages, only = _with_words(SET), Only(documents=[LEASE])
    question = "rent in euros"
    vector = WordVectors()([question])[0]
    assert _straight(passages, question, vector, passages.rows(MAY_READ["bob"], only)) == ([], [], [], [])
    looked = _straight(passages, question, vector, passages.rows(MAY_READ["ann"], only), Pipeline(sent=Sent(count=20, neighbours=2)))
    assert {passages.documents[row] for sending in looked.sent for row in sending.rows} == {LEASE}


def test_a_hit_outside_the_mask_is_not_sent():
    rows = SET.rows(MAY_READ["bob"])
    assert _rows(choose(_hits(1, 7, 0, 8), SET, rows, Sent(), AS_CUT)) == [7, 8]


def test_a_neighbour_outside_the_mask_is_not_sent_and_ends_the_stretch():
    """Passage 1 of the lease is left out. The one before it does not follow on passage 2, so it stays out too."""
    rows = EVERY.copy()
    rows[1] = False
    [sending] = choose(_hits(2), SET, rows, Sent(neighbours=2), AS_CUT)
    assert sending.rows == (2, 3) and "900 euros" not in sending.text


@pytest.mark.parametrize("swap", ["always", "most"])
def test_a_large_piece_that_holds_a_passage_outside_the_mask_is_not_sent(swap):
    """Passages 0 and 1 come from one large piece. Its text is theirs together."""
    cutting = Cutting(large=LargePieces(swap=swap))
    [whole] = choose(_hits(0, 1), LARGE_SET, EVERY, Sent(), cutting)
    assert whole.rows == (0, 1) and "900 euros" in whole.text
    rows = EVERY.copy()
    rows[1] = False
    [sending] = choose(_hits(0, 1), LARGE_SET, rows, Sent(), cutting)
    assert sending == Sending(0, SET.texts[0], (0,), *SET.places[0])


# --------------------------------------------------------------------------- #
# The default settings are today's search
# --------------------------------------------------------------------------- #


class Kept:
    """The vectors of the library, where ``HybridRetriever`` reads them. It scores them itself."""

    def __init__(self, records: Sequence[Mapping[str, Any]], vectors: np.ndarray) -> None:
        self._vectors, self._row = vectors, {record["chunk_id"]: row for row, record in enumerate(records)}

    def get_embeddings(self, ids: Sequence[str]) -> np.ndarray:
        return self._vectors[[self._row[chunk_id] for chunk_id in ids]]


class WordsInOrder(BM25Retriever):
    search = words_in_order


class InOrder(HybridRetriever):
    nearest = nearest_in_order  # type: ignore[assignment]


class Given:
    """In place of the model: the vector that belongs to a question."""

    def __init__(self, vectors: Mapping[str, np.ndarray]) -> None:
        self._vectors = vectors

    def encode(self, text: str, **_: Any) -> np.ndarray:
        return self._vectors[text][None]


class Site(NamedTuple):
    today: HybridRetriever  # the site's own search, but for the order of equals
    passages: PassageSet  # the same library
    chunk_ids: List[str]
    questions: Dict[str, np.ndarray]


@pytest.fixture(scope="module")
def site() -> Site:
    """The library of the example on the home page, four files with the vectors of the real model, and a second copy of
    one of the files, so that there are passages that no search can tell apart. The five questions of the example, and 115
    more: some words of a passage, with a vector between that passage's and another's."""
    example = PROJECT_ROOT / "frontend" / "src" / "content" / "example"
    library = json.loads((example / "library.json").read_text(encoding="utf-8"))
    vectors = np.fromfile(PROJECT_ROOT / "frontend" / "public" / "example" / "vectors.f32", dtype="<f4").reshape(-1, library["dimension"])
    records = [
        {"text": passage["text"], "chunk_id": passage["chunk_id"], "metadata": {"document_id": passage["doc_id"]}, "index": passage["chunk_index"]}
        for passage in library["passages"]
    ]
    twice = [row for row, record in enumerate(records) if record["metadata"]["document_id"] == library["documents"][1]["doc_id"]]
    records += [
        {**records[row], "chunk_id": f"copy:{records[row]['chunk_id']}", "metadata": {"document_id": "doc_copy"}} for row in twice
    ]
    vectors = np.concatenate([vectors, vectors[twice]])

    questions = {
        asked["question"]: np.frombuffer(base64.b64decode(asked["vector_b64"]), dtype="<f4")
        for asked in json.loads((example / "questions.json").read_text(encoding="utf-8"))
    }
    rng = np.random.default_rng(20261225)
    while len(questions) < 120:
        row, other = rng.integers(0, len(records), 2)
        words = records[row]["text"].split()
        start = int(rng.integers(0, max(1, len(words) - 8)))
        between = vectors[row] + vectors[other]
        questions[" ".join(words[start:start + int(rng.integers(1, 9))])] = between / np.linalg.norm(between)

    texts = [record["text"] for record in records]
    passages = _plain_set(
        texts, vectors, documents=np.array([record["metadata"]["document_id"] for record in records], dtype=object),
        facts=[{"index": record["index"]} for record in records],
    )
    chunk_ids = [record["chunk_id"] for record in records]
    return Site(InOrder(Given(questions), Kept(records, vectors), WordsInOrder(records)), passages, chunk_ids, questions)


def _scopes(site: Site) -> List[List[str]]:
    """Everything, and what people who may read less than that have."""
    documents = sorted(set(site.passages.documents))
    return [documents, documents[:2], documents[1:], [documents[0]], ["doc_copy", documents[2]]]


def test_the_default_settings_find_what_the_site_finds_in_the_same_order(site):
    """Words alone, meaning alone, both merged, and what is sent: the same passages, places and scores, for 120
    questions of five people, with ties between the two copies of a file. Of equals the first in the library comes first."""
    ties = 0
    for scope in _scopes(site):
        rows = site.passages.rows(frozenset(scope))
        for question, vector in site.questions.items():
            today = site.today.search_in_full(question, k=10, doc_ids=scope)
            ours = _straight(site.passages, question, vector, rows)

            assert [(site.chunk_ids[hit.row], hit.score, hit.ranks[WORDS]) for hit in ours.words] \
                == [(hit["chunk_id"], hit["score"], hit["rank"]) for hit in today.sparse], question
            assert [site.chunk_ids[hit.row] for hit in ours.meaning] == today.dense["ids"], question
            assert [1.0 - np.float32(hit.score) for hit in ours.meaning] == pytest.approx(today.dense["distances"], abs=1e-6)
            assert [(site.chunk_ids[hit.row], hit.score, hit.ranks) for hit in ours.merged] \
                == [(entry["item"], entry["score"], entry["ranks"]) for entry in today.fused], question
            assert [sending.text for sending in ours.sent] == [result["text"] for result in today.results[:3]], question
            assert _rows(ours.sent) == _rows(ours.merged[:3])
            scores = [hit.score for hit in ours.words]
            ties += len(scores) != len(set(scores))
    assert ties > 100  # or this would say nothing about them


def test_more_than_the_shortlist_is_what_the_site_finds_if_the_shortlist_is_as_long(site):
    """The site asks each search for as many passages as are to be sent, if that is more than its shortlist."""
    rows = np.ones(len(site.passages), dtype=bool)
    pipeline = Pipeline(searching=Searching(shortlist=20), sent=Sent(count=20))
    for question, vector in site.questions.items():
        today = site.today.search_in_full(question, k=20, doc_ids=_scopes(site)[0])
        ours = _straight(site.passages, question, vector, rows, pipeline)
        assert [site.chunk_ids[sending.row] for sending in ours.sent] == [result["chunk_id"] for result in today.results]


@pytest.mark.parametrize("use_stemmer", ["true", "false"])
def test_words_scores_as_todays_word_search_does(site, monkeypatch, use_stemmer):
    """Every score of every passage, not only the best ten; with and without English word endings; NFC and not."""
    monkeypatch.setenv("RAG_BM25__USE_STEMMER", use_stemmer)
    reset_settings_cache()
    try:
        texts = [*site.passages.texts, "", "the of and", "Cafe\u0301 Zürich 東京都の家賃", "caf\u00e9 cafe\u0301 caf\u00e9"]
        today, words = BM25Retriever(texts), Words(texts)
        for question in [*site.questions, "Caf\u00e9 in Zu\u0308rich", "東京都の家賃", "moon moon the moon", "", "?", "nowhereword"]:
            of_row = {hit["text"]: hit["score"] for hit in today.search(question, k=len(texts))}
            scores = words.scores(question, np.ones(len(texts), dtype=bool), 1.5, 0.75)
            assert {text: float(score) for text, score in zip(texts, scores) if score > 0} == of_row, question
    finally:
        monkeypatch.undo()
        reset_settings_cache()


@pytest.mark.parametrize("k1, b", [(0.5, 0.3), (2.0, 0.9), (1.2, 0.5)])
def test_words_scores_with_other_settings_as_the_library_does(site, k1, b):
    """``bm25s`` works the scores out when it is given the texts, with one ``k1`` and one ``b``."""
    texts = site.passages.texts
    today = BM25Retriever(texts)
    index = bm25s.BM25(k1=k1, b=b)
    index.index(today._tokenize(list(texts)), show_progress=False)
    words = Words(texts)
    for question in list(site.questions)[:40]:
        asked = bm25s.tokenize(question, stemmer=today.stemmer, show_progress=False, return_ids=False)[0]
        expected = index.get_scores(asked) if asked else np.zeros(len(texts))
        assert words.scores(question, np.ones(len(texts), dtype=bool), k1, b).tolist() == expected.tolist(), question


def test_the_order_of_equals_is_that_of_rrf():
    """Small lists over few passages, where many sums are the same."""
    rng = np.random.default_rng(3)
    for _ in range(300):
        meaning, words = (rng.permutation(8)[:rng.integers(0, 9)].tolist() for _ in range(2))
        merged = by_place({MEANING: _hits(*meaning), WORDS: _hits(*words)}, Searching())
        assert [(hit.row, hit.score, dict(hit.ranks)) for hit in merged] \
            == [(entry["item"], entry["score"], entry["ranks"]) for entry in rrf_with_ranks({MEANING: meaning, WORDS: words})]
        assert merged == by_place({WORDS: _hits(*words), MEANING: _hits(*meaning)}, Searching())


# --------------------------------------------------------------------------- #
# Equals
# --------------------------------------------------------------------------- #


def test_equal_words_keep_the_order_of_the_set_however_long_the_list_is():
    """Eighty passages in which only two scores are possible. What an unstable sort makes of that is another order for each length."""
    texts = ["the rent is due", "the rent is due again in May", "a quiet garden", "the rent is due"] * 20
    passages, rows = _plain_set(texts), np.arange(80) % 7 != 3
    expected = [row for text in texts[:2] for row in range(80) if texts[row] == text and rows[row]]
    for shortlist in (5, 11, 17, 30, 50):
        found = look.words(passages, "rent", np.zeros(2), rows, Searching(shortlist=shortlist))
        assert _rows(found) == expected[:shortlist] and len({hit.score for hit in found}) <= 2
        assert [hit.ranks[WORDS] for hit in found] == list(range(1, len(found) + 1))


def _with_equal_vectors(n: int, seed: int) -> Tuple[PassageSet, np.ndarray, List[int]]:
    """``n`` passages, of which up to six, anywhere, have one and the same vector; one that is near it; and which they are."""
    rng = np.random.default_rng(seed)
    vectors, near = rng.normal(size=(n, 384)), rng.normal(size=384)
    same = sorted(rng.choice(n, size=min(n, 6), replace=False).tolist())
    vectors[same] = near + rng.normal(size=384) / 2
    vectors, near = (each / np.linalg.norm(each, axis=-1, keepdims=True) for each in (vectors, near))
    return _plain_set(["the boiler" if row in same else f"garden number {row}" for row in range(n)], vectors), near.astype(np.float32), same


@pytest.mark.parametrize("n", [3, 5, 17, 100, 443])
def test_equal_vectors_are_equally_near_wherever_they_stand_and_keep_the_order_of_the_set(n):
    """A product in single precision tells them apart by their last digit: with three passages in most of the tries."""
    for seed in range(60):
        passages, vector, same = _with_equal_vectors(n, seed)
        found = look.meaning(passages, "", vector, np.ones(n, dtype=bool), Searching(shortlist=50))
        assert _rows(found)[:len(same)] == same and len({hit.score for hit in found[:len(same)]}) == 1, seed
        assert look.meaning(passages, "", vector, np.ones(n, dtype=bool), Searching(shortlist=5)) == found[:5]


@pytest.mark.parametrize("searching", [{}, {"merge": "score"}, {"merge": "score", "scale": "spread"}], ids=str)
def test_equals_keep_their_order_through_the_merge_and_in_what_is_sent(searching):
    """Six passages that say the same, among others. They are at the top of both searches, so of the merge too."""
    for seed in range(60):
        passages, vector, same = _with_equal_vectors(40, seed)
        for shortlist in (10, 50):
            pipeline = Pipeline(searching=Searching(shortlist=shortlist, **searching), sent=Sent(count=6))
            looked = _straight(passages, "boiler", vector, np.ones(40, dtype=bool), pipeline)
            assert _rows(looked.words) == _rows(looked.merged)[:6] == _rows(looked.sent) == same, (seed, shortlist)


def test_of_passages_that_repeat_as_much_the_first_one_is_taken():
    """Variety compares the passages with each other: 38 are alike two by two, one half with one vector and one with another."""
    for seed in range(60):
        rng = np.random.default_rng(seed)
        two = rng.normal(size=(2, 384))
        passages = _plain_set(["a", "b"] * 19, (two / np.linalg.norm(two, axis=1, keepdims=True))[np.arange(38) % 2])
        found = _hits(*range(38), scores=[1.0] * 38)
        taken = _rows(choose(found, passages, np.ones(38, dtype=bool), Sent(count=20, variety=0.5, variety_among=38), AS_CUT))
        assert taken[:2] == [0, 1]  # then each repeats one that was taken, all of them alike
        assert taken == list(range(20)), seed


# --------------------------------------------------------------------------- #
# Each setting: looking
# --------------------------------------------------------------------------- #


def test_shortlist_is_how_many_each_search_gives():
    """In the stand-in's word search "the" is in all nine passages, and every passage has a vector."""
    vector = WordVectors()(["the"])[0]
    for search in (look.words, look.meaning):
        counts = [len(search(SET, "the", vector, EVERY, Searching(shortlist=n))) for n in (5, 7, 10, 50)]
        assert counts == [5, 7, 9, 9]
        longest = search(SET, "the", vector, EVERY, Searching(shortlist=50))
        assert search(SET, "the", vector, EVERY, Searching(shortlist=5)) == longest[:5]
        assert [hit.ranks for hit in longest] == [{WORDS if search is look.words else MEANING: place} for place in range(1, 10)]


def test_meaning_is_the_cosine_and_equals_keep_the_order_of_the_set():
    passages = _plain_set(["a", "b", "c", "d"], [(0.6, 0.8), (1, 0), (0.6, 0.8), (-1, 0)])
    found = look.meaning(passages, "", np.array([1.0, 0.0]), np.ones(4, dtype=bool), Searching())
    assert _rows(found) == [1, 0, 2, 3]
    assert [hit.score for hit in found] == pytest.approx([1, 0.6, 0.6, -1])


def test_k1_is_how_fast_repeats_stop_counting():
    """Both passages have three words and hold "rent", one three times and one once. What repeats bring is
    times / (times + k1), and all else is the same: 3 / 4.5 to 1 / 2.5 at 1.5."""
    passages = _plain_set(["rent rent rent", "rent deposit garden"])

    def advantage(k1: float) -> float:
        first, second = look.words(passages, "rent", np.zeros(2), np.ones(2, dtype=bool), Searching(k1=k1))
        assert (first.row, second.row) == (0, 1)
        return first.score / second.score

    assert advantage(0.5) == pytest.approx((3 / 3.5) / (1 / 1.5))
    assert advantage(1.5) == pytest.approx((3 / 4.5) / (1 / 2.5))
    assert advantage(2.0) == pytest.approx((3 / 5.0) / (1 / 3.0))


def test_b_is_how_much_length_counts():
    """One word against five, three on average. With b, a passage counts as (1 - b) + b * length / 3 long: for 0.9
    that is 0.4 and 1.6."""
    passages = _plain_set(["boiler", "boiler repaired yesterday morning landlord"])

    def advantage(b: float) -> float:
        first, second = look.words(passages, "boiler", np.zeros(2), np.ones(2, dtype=bool), Searching(b=b))
        assert (first.row, second.row) == (0, 1)
        return first.score / second.score

    assert advantage(0.3) == pytest.approx((1 + 1.5 * 1.2) / (1 + 1.5 * 0.8))
    assert advantage(0.9) == pytest.approx((1 + 1.5 * 1.6) / (1 + 1.5 * 0.4))


def test_a_rare_word_counts_more_by_the_formula():
    """Of four passages "rent" is in three and "garden" in one: ln(1 + 1.5 / 3.5) and ln(1 + 3.5 / 1.5)."""
    passages = _plain_set(["rent", "rent", "rent", "garden"])
    found = look.words(passages, "rent garden", np.zeros(2), np.ones(4, dtype=bool), Searching())
    assert found[0].row == 3 and found[0].score == pytest.approx(math.log(1 + 3.5 / 1.5) / 2.5)
    assert [hit.score for hit in found[1:]] == pytest.approx([math.log(1 + 1.5 / 3.5) / 2.5] * 3)


# --------------------------------------------------------------------------- #
# Each setting: merging
# --------------------------------------------------------------------------- #


def test_constant_is_how_much_the_first_places_stand_out():
    """Passage 1 is first in one list, passage 2 fourth in both. At 60 being in both wins, 2 / 64 to 1 / 61; at 1 being
    first does, 1 / 2 to 2 / 5."""
    lists = {MEANING: _hits(1, 3, 4, 2), WORDS: _hits(5, 6, 7, 2)}
    of_60, of_1 = (by_place(lists, Searching(constant=constant)) for constant in (60, 1))
    assert of_60[0] == Hit(2, pytest.approx(2 / 64), {MEANING: 4, WORDS: 4})
    assert _rows(of_1)[:3] == [1, 5, 2] and [hit.score for hit in of_1[:3]] == pytest.approx([1 / 2, 1 / 2, 2 / 5])


def test_meaning_weight_when_merging_by_place():
    lists = {MEANING: _hits(1), WORDS: _hits(2)}
    merged = {weight: by_place(lists, Searching(meaning_weight=weight)) for weight in (0, 0.3, 0.5, 1)}
    assert {weight: _rows(hits) for weight, hits in merged.items()} == {0: [2, 1], 0.3: [2, 1], 0.5: [1, 2], 1: [1, 2]}
    assert [hit.score for hit in merged[0.3]] == pytest.approx([1.4 / 61, 0.6 / 61])
    assert [hit.score for hit in merged[1]] == pytest.approx([2 / 61, 0])


LISTS = {MEANING: _hits(1, 2, 3, scores=[0.9, 0.8, 0.4]), WORDS: _hits(3, 1, scores=[6.0, 2.0])}


def test_scale_range_puts_the_lowest_at_0_and_the_highest_at_1():
    """By meaning 1, 0.8 and 0 for passages 1, 2 and 3; by words 1 for passage 3 and 0 for passage 1."""
    merged = by_score(LISTS, Searching(merge="score"))
    assert [(hit.row, dict(hit.ranks)) for hit in merged] == [(1, {MEANING: 1, WORDS: 2}), (3, {MEANING: 3, WORDS: 1}), (2, {MEANING: 2})]
    assert [hit.score for hit in merged] == pytest.approx([0.5, 0.5, 0.4])


def test_scale_spread_puts_0_and_1_at_three_deviations_from_the_mean():
    """By words the mean is 4 and the deviation 2, so -2 is 0 and 10 is 1: 8 / 12 and 4 / 12. By meaning the mean is 0.7
    and the deviation the root of 0.14 / 3."""
    deviation = math.sqrt(0.14 / 3)
    by_meaning = [(score - 0.7 + 3 * deviation) / (6 * deviation) for score in (0.9, 0.8, 0.4)]
    merged = by_score(LISTS, Searching(merge="score", scale="spread"))
    assert _rows(merged) == [1, 3, 2]
    assert [hit.score for hit in merged] == pytest.approx([(by_meaning[0] + 4 / 12) / 2, (by_meaning[2] + 8 / 12) / 2, by_meaning[1] / 2])


def test_meaning_weight_when_merging_by_score():
    merged = by_score(LISTS, Searching(merge="score", meaning_weight=0.25))
    assert _rows(merged) == [3, 1, 2]
    assert [hit.score for hit in merged] == pytest.approx([0.75, 0.25, 0.2])


@pytest.mark.parametrize("merge", [by_place, by_score])
def test_with_one_search_alone_the_weight_changes_nothing(merge):
    """A pipeline that looks by words only, with a weight for meaning left over from before."""
    for name in (MEANING, WORDS):
        merged = [merge({name: _hits(4, 2, 9)}, Searching(meaning_weight=weight)) for weight in (0, 0.5, 1)]
        assert merged[0] == merged[1] == merged[2] and _rows(merged[0]) == [4, 2, 9] and merged[0][0].score > 0


@pytest.mark.parametrize("scale", ["range", "spread"])
def test_a_list_whose_scores_are_all_the_same(scale):
    searching = Searching(merge="score", scale=scale)
    assert [hit.score for hit in by_score({MEANING: _hits(1, 2, scores=[0.1, 0.1])}, searching)] == [1, 1]
    assert [hit.score for hit in by_score({MEANING: _hits(1, scores=[0.3]), WORDS: []}, searching)] == [0.5]


# --------------------------------------------------------------------------- #
# Each setting: choosing
# --------------------------------------------------------------------------- #


def test_count_is_how_many_are_sent():
    found = _hits(5, 1, 8, 0)
    assert choose(found, SET, EVERY, Sent(count=2), AS_CUT) == [Sending(row, SET.texts[row], (row,), *SET.places[row]) for row in (5, 1)]
    assert _rows(choose(found, SET, EVERY, Sent(count=20), AS_CUT)) == [5, 1, 8, 0]


def test_characters_are_filled_with_whole_passages_in_place_of_a_count():
    """Passages of 400, 500, 200 and 90 characters. 1,000 hold the first two; the third does not fit, and the fourth
    does not go in its place. 1,100 hold three, and ``count`` says nothing."""
    passages = _plain_set(["a" * 400, "b" * 500, "c" * 200, "d" * 90])
    rows = np.ones(4, dtype=bool)
    assert _rows(choose(_hits(0, 1, 2, 3), passages, rows, Sent(characters=1000, count=1), AS_CUT)) == [0, 1]
    assert _rows(choose(_hits(0, 1, 2, 3), passages, rows, Sent(characters=1100, count=1), AS_CUT)) == [0, 1, 2]


def test_a_first_passage_longer_than_the_characters_goes_alone():
    passages = _plain_set(["a" * 1500, "b" * 10])
    assert _rows(choose(_hits(0, 1), passages, np.ones(2, dtype=bool), Sent(characters=1000), AS_CUT)) == [0]


def test_nothing_below_leaves_out_what_is_too_unlike_the_question():
    """The cosines to the question are 0.6, 0.8, 0.28 and -1. A passage that is exactly as like it as asked stays, and at 0
    the setting is off."""
    passages = _plain_set(["a", "b", "c", "d"], [(0.6, 0.8), (0.8, 0.6), (0.28, 0.96), (-1, 0)])
    rows, vector = np.ones(4, dtype=bool), np.array([1.0, 0.0])

    def left(least: Optional[float]) -> List[int]:
        return _rows(choose(_hits(2, 0, 1, 3), passages, rows, Sent(count=4, nothing_below=least), AS_CUT, vector))

    assert left(None) == left(0) == [2, 0, 1, 3]
    assert left(0.1) == [2, 0, 1]
    assert left(0.5) == [0, 1]
    assert left(float(np.float32(0.8))) == [1]
    assert left(0.95) == []


def test_nothing_below_does_not_guess_when_it_has_no_vector():
    with pytest.raises(NotThereYet, match="too unlike the question"):
        choose(_hits(1), SET, EVERY, Sent(nothing_below=0.3), AS_CUT)
    assert choose([], SET, EVERY, Sent(nothing_below=0.3), AS_CUT) == []


def test_variety_prefers_what_adds_something():
    """Passages 1 and 6 say the same, passage 8 something else. Of 1.0, 0.9 and 0.5 the scores are brought to 1, 0.8 and
    0. After passage 1, at 0.7 the copy is worth 0.56 - 0.3 and passage 8 nothing; at 0.3 the copy 0.24 - 0.7."""
    vectors = np.zeros((9, 2), dtype=np.float32)
    vectors[[1, 6]], vectors[8] = (1, 0), (0, 1)
    passages = dataclasses.replace(SET, vectors=vectors)
    found = _hits(1, 6, 8, scores=[1.0, 0.9, 0.5])
    order = {variety: _rows(choose(found, passages, EVERY, Sent(variety=variety), AS_CUT)) for variety in (None, 1, 0.7, 0.3)}
    assert order == {None: [1, 6, 8], 1: [1, 6, 8], 0.7: [1, 6, 8], 0.3: [1, 8, 6]}


def test_variety_among_is_how_many_it_looks_at():
    """Twelve passages: eleven that say the same and, last, one that does not. Among ten it is not seen and stays last."""
    passages = _plain_set(["a"] * 12, [(1, 0)] * 11 + [(0, 1)])
    found, rows = _hits(*range(12)), np.ones(12, dtype=bool)
    order = {n: _rows(choose(found, passages, rows, Sent(count=12, variety=0.3, variety_among=n), AS_CUT)) for n in (10, 12)}
    assert order[10] == list(range(12))
    assert order[12][:2] == [0, 11]


def test_neighbours_are_sent_with_the_passage_in_one_text():
    """The rent is the second passage of the lease. The notes begin where the lease ends, and are another file."""
    texts, places = SET.texts, SET.places
    [one], [two], [last] = (
        choose(_hits(row), SET, EVERY, Sent(neighbours=n), AS_CUT) for row, n in ((1, 1), (1, 2), (3, 1))
    )
    assert one == Sending(1, "\n".join(texts[:3]), (0, 1, 2), places[0][0], places[2][1])
    assert two.rows == (0, 1, 2, 3) and last.rows == (2, 3)


def test_a_passage_that_went_as_a_neighbour_is_not_sent_again():
    """Passage 2 went with passage 1. Passage 3 is next, and what stands before it is sent already."""
    assert [sending.rows for sending in choose(_hits(1, 2, 3, 7), SET, EVERY, Sent(neighbours=1), AS_CUT)] == [(0, 1, 2), (3,), (7, 8)]


TEXT = " ".join(f"Sentence number {n} says that the value is {n * n}." for n in range(60))


def test_neighbours_do_not_repeat_what_passages_share():
    """Passages as the site cuts them, each beginning with the end of the one before. Put together they are the text again,
    whether their places are known or not."""
    cut = TextChunker(500, 50).cut(TEXT)
    assert len(cut) > 4 and cut[1][:20] in cut[0]
    starts = [len(TEXT[:TEXT.index(text)].replace(" ", "")) for text in cut]
    known = np.array([(start, start + len(text.replace(" ", ""))) for start, text in zip(starts, cut)])
    for places in (np.full((len(cut), 2), -1), known):
        passages = _plain_set(cut, places=places)
        [sending] = choose(_hits(2), passages, np.ones(len(cut), dtype=bool), Sent(neighbours=2), AS_CUT)
        assert sending.rows == (0, 1, 2, 3, 4) and sending.text == TEXT[:len(sending.text)] and sending.text.endswith(cut[4])
        assert (sending.start, sending.end) == (places[0][0], places[4][1])


def test_places_tell_a_text_that_repeats_itself_from_an_overlap():
    """Rows of a table that are all the same. The passages share one row (two of ink), or none."""
    row = "0 0\n"
    texts = [(row * 5).strip(), (row * 5).strip()]
    for shared, rows_in_all in ((1, 9), (0, 10)):
        passages = _plain_set(texts, places=np.array([(0, 10), (10 - 2 * shared, 20 - 2 * shared)]))
        [sending] = choose(_hits(0), passages, np.ones(2, dtype=bool), Sent(neighbours=1), AS_CUT)
        assert sending.text == (row * rows_in_all).strip()


def test_order():
    """Best first: 5, 1, 8, 0, 7. At both ends: the second best is last. As in the file: the file of the best passage first."""
    order = {way: _rows(choose(_hits(5, 1, 8, 0, 7), SET, EVERY, Sent(count=5, order=way), AS_CUT))
             for way in ("best_first", "both_ends", "as_in_the_file")}
    assert order == {"best_first": [5, 1, 8, 0, 7], "both_ends": [5, 8, 7, 0, 1], "as_in_the_file": [5, 0, 1, 7, 8]}
    assert SET.documents[5] == NOTES and SET.documents[0] == LEASE and SET.documents[7] == SHARED


def test_a_large_piece_goes_in_the_place_of_its_passages():
    """Two passages make a large piece. "Always": one found is enough. "Most": one of two is not more than half."""
    found = _hits(3, 0, 2, 7)
    always, most = (
        choose(found, LARGE_SET, EVERY, Sent(), Cutting(large=LargePieces(swap=swap))) for swap in ("always", "most")
    )
    of_the_pets = Sending(3, " ".join(SET.texts[2:4]), (2, 3), SET.places[2][0], SET.places[3][1])
    assert always[0] == most[0] == of_the_pets  # once, although both of its passages were found
    assert [sending.rows for sending in always] == [(2, 3), (0, 1), (7, 8)]
    assert [sending.rows for sending in most] == [(2, 3), (0,), (7,)]
    assert _rows(choose(found, LARGE_SET, EVERY, Sent(), AS_CUT)) == [3, 0, 2]  # a pipeline without large pieces


def test_a_large_piece_does_not_repeat_what_went_as_a_neighbour():
    """Passage 2 goes as the neighbour of passage 1, which "most" leaves small. So passage 3 goes without its large piece,
    which holds passage 2 again."""
    cutting = Cutting(large=LargePieces(swap="most"))
    assert [sending.rows for sending in choose(_hits(1, 3, 2), LARGE_SET, EVERY, Sent(neighbours=1), cutting)] == [(0, 1, 2), (3,)]
    assert [sending.rows for sending in choose(_hits(1, 3, 2), LARGE_SET, EVERY, Sent(), cutting)] == [(1,), (2, 3)]


# --------------------------------------------------------------------------- #
# The bounds
# --------------------------------------------------------------------------- #

EMPTY = _plain_set([])


@pytest.mark.parametrize("pipeline", ALL_KINDS, ids=range(len(ALL_KINDS)))
def test_nothing_to_search_gives_nothing(pipeline):
    question, vector = "rent", WordVectors()(["rent"])[0]
    assert _straight(EMPTY, question, vector[:2], np.zeros(0, dtype=bool), pipeline) == ([], [], [], [])
    for passages in (SET, LARGE_SET, _with_words(SET)):
        assert _straight(passages, question, vector, np.zeros(9, dtype=bool), pipeline) == ([], [], [], [])


@pytest.mark.parametrize("pipeline", ALL_KINDS, ids=range(len(ALL_KINDS)))
def test_a_question_without_a_known_word_is_answered_by_meaning_alone(pipeline):
    passages = _with_words(SET)
    for question in ("zeppelin", "", "?!", "the of and"):
        looked = _straight(passages, question, WordVectors()(["rent euros"])[0], EVERY, pipeline)
        assert looked.words == [] and _rows(looked.merged) == _rows(looked.meaning) != []


@pytest.mark.parametrize("pipeline", ALL_KINDS, ids=range(len(ALL_KINDS)))
def test_one_passage(pipeline):
    passages = _plain_set(["The rent is due."], WordVectors()(["The rent is due."]))
    looked = _straight(passages, "rent", WordVectors()(["rent"])[0], np.ones(1, dtype=bool), pipeline)
    assert _rows(looked.words) == _rows(looked.meaning) == _rows(looked.merged) == [0]
    assert looked.sent == [Sending(0, "The rent is due.", (0,), -1, -1)]


def test_texts_without_a_word():
    words = Words(["", "the of", "?"])
    assert words.scores("the rent", np.ones(3, dtype=bool), 1.5, 0.75).tolist() == [0, 0, 0]


def test_merging_nothing():
    for merge in (by_place, by_score):
        assert merge({}, Searching()) == merge({MEANING: [], WORDS: []}, Searching()) == []


def test_a_passage_whose_place_in_its_file_is_not_known_goes_without_neighbours():
    passages = dataclasses.replace(SET, facts=[{} for _ in SET.texts])
    assert [sending.rows for sending in choose(_hits(1), passages, EVERY, Sent(neighbours=2), AS_CUT)] == [(1,)]


def test_the_options_of_this_package_are_offered():
    offered = set(registry.offered(hosted=True))
    assert {option.id for option in registry.OPTIONS if option.stage in ("searching", "sent")} <= offered
    assert registry.WORD_INDEX() is Words


def test_neighbours_without_a_text():
    passages = _plain_set(["", "a", ""])
    [sending] = choose(_hits(1), passages, np.ones(3, dtype=bool), Sent(neighbours=2), AS_CUT)
    assert sending.rows == (0, 1, 2) and sending.text.strip() == "a"
