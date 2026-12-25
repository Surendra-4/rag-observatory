"""The retrieval experiments in ``scripts/findings``, on a few made-up files: no data set is downloaded, no model runs."""

from __future__ import annotations

import copy
import gzip
import hashlib
import io
import json
import re
import tarfile

import numpy as np
import pytest

from scripts.findings import chunk_size, data, how_many_passages, rank_fusion, second_reading
from scripts.findings import harness as h
from scripts.findings import results as r
from scripts.findings.data import DataSet, Document, Mark, Question, ink, mark

PLACES = "Varn Oslet Brimmock Tarrow Quill Senna Durrant Mirefield Holm Ashby Penvale Corrin".split()


def words_of(text):
    return re.findall(r"[a-z0-9]+", text.lower())


def vector(text):
    """Texts that share words are near each other: what an embedding model gives, as far as these tests need it."""
    out = np.zeros(64, dtype=np.float32)
    for word in words_of(text):
        out[int(hashlib.md5(word.encode()).hexdigest(), 16) % 64] += 1
    return out / np.linalg.norm(out)


class FakeEmbedder:
    class model:
        class _tokenizer:
            @staticmethod
            def encode_batch(texts):
                return [type("Encoded", (), {"offsets": [(0, 0), (0, min(700, len(text)))]}) for text in texts]

    def encode(self, texts, **_):
        return np.stack([vector(text) for text in ([texts] if isinstance(texts, str) else texts)])


class FakeReranker:
    def rerank(self, query, candidates, top_n):
        def shared(one):
            return len({*words_of(query)} & {*words_of(one["text"])})
        return sorted(candidates, key=shared, reverse=True)[:top_n]


def lighthouses(name, one_file=False):
    """Three files, each about four lighthouses, and two questions about every one of them."""
    documents, questions = [], []
    for number in range(3):
        paragraphs, asked = [], []
        for place in PLACES[4 * number:4 * number + 4]:
            year = str(1850 + 7 * PLACES.index(place))
            paragraphs.append(
                f"The lighthouse of {place} was lit in {year}.\n"
                + f"Its keepers wrote down the weather of {place} every day. " * 6
                + f"In {place} the lamp burned paraffin oil until it was wired. "
                + "Nothing else is known about those years. " * 8
            )
            asked.append((f"When was the lighthouse of {place} lit?", year))
            asked.append((f"What did the lamp in {place} burn?", "paraffin oil"))
        text = "\n\n".join(paragraphs)
        for n, (question, answer) in enumerate(asked):
            at = text.index(answer, text.index(paragraphs[n // 2]))
            questions.append(Question(question, (mark(number, text, at, at + len(answer)),)))
        documents.append(Document(f"file {number}", text))
    about = {"name": name, "what": "Made up.", "license": "none", "source": "this test"}
    return DataSet(name, about, documents, questions, one_file)


@pytest.fixture(autouse=True)
def no_models(monkeypatch, tmp_path):
    monkeypatch.setattr(h, "embed", lambda texts, kind: np.stack([vector(text) for text in texts]))
    monkeypatch.setattr(h, "embedder", FakeEmbedder)
    monkeypatch.setattr(h, "reranker", FakeReranker)
    monkeypatch.setattr(h, "_checksum", lambda *files: "made by the code of this test")
    monkeypatch.setattr(h, "KEPT", tmp_path / "kept")
    monkeypatch.setattr(h, "OTHERS", 1e9)  # these times need no quiet machine
    monkeypatch.setattr(h.time, "sleep", lambda seconds: None)
    monkeypatch.setattr(r, "CONTENT", tmp_path / "content")


# The data sets


def packed(files):
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:gz") as archive:
        for name, content in files.items():
            entry = tarfile.TarInfo(name)
            entry.size = len(content)
            archive.addfile(entry, io.BytesIO(content))
    return out.getvalue()


def marked_words(data_set, question):
    return [ink(data_set.documents[m.document].text)[m.start:m.end] for m in question.marks]


def test_an_answer_is_marked_where_it_stands_in_the_joined_article(monkeypatch):
    second = "Oslo has a harbour.  Oslo has a fortress."
    answer = {"text": "Oslo", "answer_start": second.rindex("Oslo")}
    raw = {"data": [{"title": "Oslo", "paragraphs": [
        {"context": "Oslo is old.", "qas": []},
        {"context": second, "qas": [{"question": " Which town has a fortress? ", "answers": [answer, answer]}]},
    ]}]}
    monkeypatch.setattr(data, "_downloaded", lambda source: json.dumps(raw).encode())
    articles = data.wikipedia()
    question, = articles.questions
    start = len(ink("Oslo is old. Oslo has a harbour."))
    assert (question.text, question.marks) == ("Which town has a fortress?", (Mark(0, start, start + 4),))
    assert articles.documents[0].text == f"Oslo is old.\n\n{second}"


def test_words_marked_in_a_paper_are_taken_from_the_sentence_that_was_highlighted(monkeypatch):
    paragraph = "We tried BERT first. In the end we used BERT with a CRF."
    answer = {
        "evidence": [paragraph, "FLOAT SELECTED: Table 1"], "highlighted_evidence": ["In the end we used BERT with a CRF."],
    }
    paper = {
        "title": "A paper", "abstract": "On names.",
        "full_text": [{"section_name": "Method ::: Model", "paragraphs": [paragraph]}],
        "qas": [
            {"question": "Which model?", "answers": [{"answer": {**answer, "extractive_spans": ["BERT"]}}]},
            {"question": "How good is it?", "answers": [{"answer": {**answer, "extractive_spans": ["93.1"]}}]},
            {"question": "Is it good?", "answers": [{"answer": {**answer, "extractive_spans": []}}]},
        ],
    }
    unanswered = {**paper, "title": "Another", "qas": []}
    archive = packed({"qasper-dev-v0.3.json": json.dumps({"1": unanswered, "2": paper}).encode()})
    monkeypatch.setattr(data, "_downloaded", lambda source: archive)
    papers = data.papers()
    assert [document.text for document in papers.documents] == [f"A paper\n\nOn names.\n\nModel\n\n{paragraph}"]
    question, = papers.questions  # the words of the second are in a table, and the third has none
    before = ink(papers.documents[0].text)[:question.marks[0].start]
    assert question.text == "Which model?" and marked_words(papers, question) == ["BERT"]
    assert before.endswith("Intheendweused")
    assert papers.one_file


def test_a_claim_is_settled_by_the_marked_sentences_of_an_abstract(monkeypatch):
    corpus = [
        {"doc_id": 7, "title": "Tea", "abstract": ["Tea is hot.", "Tea helps."]},
        {"doc_id": 9, "title": "Salt", "abstract": ["Salt is white.", "Salt harms."]},
    ]
    claims = [
        {"claim": "Salt is bad.", "evidence": {"9": [{"sentences": [1]}, {"sentences": [0, 1]}]}},
        {"claim": "Sugar?", "evidence": {}},
    ]
    archive = packed({
        "data/corpus.jsonl": "\n".join(map(json.dumps, corpus)).encode(), "data/claims_dev.jsonl": b"",
        "data/claims_train.jsonl": "\n".join(map(json.dumps, claims)).encode(),
    })
    monkeypatch.setattr(data, "_downloaded", lambda source: archive)
    settled = data.claims()
    question, = settled.questions
    assert settled.documents[1].text == "Salt\n\nSalt is white. Salt harms."
    assert question.group == 1 and marked_words(settled, question) == ["Saltiswhite.", "Saltharms."]


def test_a_data_set_is_fetched_once_and_again_if_its_file_was_changed(monkeypatch, tmp_path):
    content, asked = b"the data", []
    source = data.Source("set.json", "https://example.org/set.json", hashlib.sha256(content).hexdigest())
    monkeypatch.setattr(data, "KEPT", tmp_path)
    monkeypatch.setattr(data, "fetch", lambda url, sha256, wait: (asked.append((url, sha256)) or content, sha256))
    assert [data._downloaded(source), data._downloaded(source)] == [content] * 2 and asked == [source[1:]]
    (tmp_path / "set.json").write_bytes(gzip.compress(content))
    assert data._downloaded(source) == content and len(asked) == 2


# What counts as a right passage


@pytest.mark.parametrize("overlap", [0, 50, 125])
def test_every_passage_has_its_place_in_its_file(overlap):
    # Every sentence of this file stands in it many times.
    library = h.Library(lighthouses("wikipedia"), 250, overlap)
    for number, document in enumerate(library.data.documents):
        whole, own = ink(document.text), library.rows_of[number]
        assert [whole[library.starts[row]:library.ends[row]] for row in own] == [ink(library.texts[row]) for row in own]
        assert (library.starts[own[0]], library.ends[own[-1]]) == (0, len(whole))
        assert all(library.starts[row] < library.starts[row + 1] <= library.ends[row] for row in own[:-1])


def test_a_passage_that_is_not_in_its_file_stops_the_run():
    with pytest.raises(AssertionError):
        list(h.places("one two three", ["one two", "four"], 0))
    with pytest.raises(AssertionError):
        list(h.places("one two three", ["one two"], 0))


def test_a_passage_is_right_if_it_holds_the_whole_answer_at_its_own_place():
    text = "The fair began in 1912. " + "It rained. " * 20 + "The war began in 1914 and the fair ended in 1912."
    first, last = text.index("1912"), text.rindex("1912")
    cut_in_two = "It rained. " * 3
    questions = [
        Question("When did it end?", (mark(0, text, last, last + 4),)),
        Question("When was it held?", (mark(0, text, first, first + 4), mark(0, text, last, last + 4))),
        Question("How was the weather?", (mark(0, text, text.index(cut_in_two), text.index(cut_in_two) + len(cut_in_two)),)),
        Question("What of all this?", (mark(0, text, 0, len(text)),)),
    ]
    library = h.Library(DataSet("wikipedia", {}, [Document("fair", text)], questions), 100, 20)
    ends, begins, both, whole = (library.right(question) for question in questions)
    assert ends == {len(library.texts) - 1} and begins == {0, len(library.texts) - 1}
    assert both and all(ink(cut_in_two) in ink(library.texts[row]) for row in both)
    assert whole == frozenset()


def test_all_passages_with_the_answer_are_right_where_they_overlap():
    words = [f"word{n}" for n in range(10, 70)]
    text = " ".join(words)
    questions = [Question("Which?", (mark(0, text, text.index(word), text.index(word) + 6),)) for word in words]
    library = h.Library(DataSet("wikipedia", {}, [Document("words", text)], questions), 100, 50)
    rights = [library.right(question) for question in questions]
    assert rights == [{row for row, passage in enumerate(library.texts) if word in passage} for word in words]
    assert {*map(len, rights)} == {1, 2}


def test_what_is_quoted_from_a_passage_is_around_the_marked_words():
    text = "First of all. " * 9 + "The tower is 324 metres\nhigh. " + "And so on it goes. " * 9
    at = text.index("324 metres\nhigh")
    question = Question("How high?", (mark(0, text, at, at + 15),))
    library = h.Library(DataSet("wikipedia", {}, [Document("tower", text)], [question]), 500, 0)
    assert library.quote(0, question, around=20) == "… of all. The tower is 324 metres high. And so on it goes. …"
    assert library.quote(0, question, around=5000) == " ".join(text.split())


# The measures


def test_the_measures_look_at_the_place_of_the_first_right_passage():
    rankings = [[4, 7, 9], [1, 2, 3, 4, 7, 9], [*range(20, 32), 7], []]
    values = h.judged(rankings, [frozenset({7, 9})] * 4)
    assert {name: list(per_question) for name, per_question in values.items()} == {
        "recall_at_1": [0, 0, 0, 0], "recall_at_3": [1, 0, 0, 0], "recall_at_5": [1, 1, 0, 0],
        "recall_at_10": [1, 1, 0, 0], "mrr": [1 / 2, 1 / 5, 0, 0],
    }
    assert [h.place_in_words(h.place(ranking, {7}), 10) for ranking in rankings[:3]] == ["2", "5", "not in the first 10"]


def test_a_prompt_is_filled_with_as_many_passages_as_it_takes():
    library = h.Library(lighthouses("wikipedia"), 200)
    found = library.find()[0]
    for budget in (150, 900, 2500):
        rows = library.to_fill(budget, found)
        assert rows == found.first(len(rows)) and library.lengths[rows].sum() >= budget
        assert len(rows) == 1 or library.lengths[found.first(len(rows) - 1)].sum() < budget
    alone = library.to_fill(900, found, "words")
    assert alone == found.first(len(alone), "words")
    assert library.to_fill(10**6, found) == found.first(len(library.texts))  # all there is


def test_an_answer_is_in_a_prompt_if_it_comes_before_the_cut():
    text = "One. " * 10 + "The answer is 42 here. " + "Two. " * 10
    question = Question("What?", (mark(0, text, text.index("42"), text.index("42") + 2),))
    other = Question("Which?", (mark(1, text, text.index("42"), text.index("42") + 2),))
    library = h.Library(DataSet("wikipedia", {}, [Document("a", text), Document("b", text[::-1])], [question, other]), 500, 0)
    right, upto = library.right(question), text.index("42") + 2
    assert library.answered_within(500, [0, 1], right, question.marks) == (True, True)
    assert library.answered_within(upto, [0, 1], right, question.marks) == (True, False)  # the last one that fits in part
    assert library.answered_within(upto - 1, [0, 1], right, question.marks) == (False, False)
    first = int(library.lengths[1])
    assert library.answered_within(first + upto, [1, 0], right, question.marks) == (True, False)
    assert library.answered_within(first + upto - 1, [1, 0], right, question.marks) == (False, False)
    assert library.answered_within(500, [1], right, question.marks) == (False, False)


def test_an_interval_draws_whole_files():
    values, groups = [1.0] * 50 + [0.0] * 50, [0] * 50 + [1] * 50
    assert h.interval(values, groups) == (0, 1)  # two files, and either can be drawn twice
    low, high = h.interval(values, range(100))
    assert 0.38 < low < 0.42 and 0.58 < high < 0.62  # a hundred files: about two standard errors of 0.05
    assert h.interval([0.25] * 4, [0, 0, 1, 2]) == (0.25, 0.25)


def test_a_gap_is_in_points_and_is_taken_question_by_question():
    one, other = np.array([1.0, 1, 1, 0]), np.array([1.0, 0, 0, 0])
    facts = h.gap("a_vs_b", one, other, [0, 0, 1, 1])
    assert facts == {"a_vs_b_points": 50.0, "a_vs_b_low": 50.0, "a_vs_b_high": 50.0}  # one more in either file
    assert str(h.points(-0.0001)) == "0.0" and h.points(0.05219) == 5.2


def test_a_gap_between_two_tenths_is_the_one_between_the_shares_as_they_are_printed():
    assert h.points_between(0.7125, 0.66) == 5.3  # 71.3% and 66.0%
    assert h.points_between(0.455, 0.3825) == 7.2  # 45.5% and 38.3%
    assert h.points_between(0.66, 0.7125) == -5.3
    assert h.points_between(0.8445, 0.7955) == 4.9 and str(h.points_between(0.5, 0.5)) == "0.0"
    assert h.points_between(0.84449, 0.79551) == 4.9  # not 84.4 less 79.6, which is 4.8: that is no rounding of 4.898


def test_a_share_is_printed_by_its_written_digits_and_a_half_goes_up():
    """As in frontend/tests/unit/findings/units.test.ts, where the pages print 0.5085 as 50.9%."""
    assert 1000 * 0.5085 < 508.5  # and so 50.8 came out here
    assert h.points_between(0.5085, 0.45) == 5.9 and h.points_between(0.45, 0.5085) == -5.9  # 50.9% and 45.0%
    assert h.points_between(0.5085, 0.4785) == 3.0  # 50.9% and 47.9%
    # Every share a results file can hold, against the same in whole numbers.
    assert [float(h.as_printed(n / 10_000)) for n in range(10_001)] == [(n + 5) // 10 / 10 for n in range(10_001)]
    assert float(h.as_printed(np.float64(0.5085))) == 50.9 and float(h.as_printed(0.50851234)) == 50.9


def test_the_last_digits_of_an_average_do_not_decide_a_half():
    above, below = np.nextafter(0.5085, 1), np.nextafter(0.5085, 0)
    assert {h.points_between(float(one), 0.45) for one in (above, 0.5085, below)} == {5.9}
    assert {h.points_between(0.66, float(one)) for one in (np.nextafter(0.7125, 1), 0.7125, np.nextafter(0.7125, 0))} == {-5.3}
    assert h.points_between(0.71246, 0.66004) == 5.2  # 71.3% and 66.0% as printed, but 5.242 is no 5.3


# The search


@pytest.mark.parametrize("one_file", [False, True])
def test_the_lists_give_what_the_product_returns(one_file):
    library = h.Library(lighthouses("papers", one_file), 200)
    found = library.find(check_every=1)  # stops at a difference
    for question, lists in zip(library.data.questions, found):
        own = library.retriever.search_in_full(question.text, h.SENT, library.searched(question)).results
        assert [library.row[one["chunk_id"]] for one in own] == lists.first(h.SENT)
        if one_file:
            assert {*lists.meaning, *lists.words(50)} <= {*library.rows_of[question.group]}


def test_a_run_stops_if_the_product_returns_something_else(monkeypatch):
    library = h.Library(lighthouses("wikipedia"), 200)
    first = h.Found.first
    monkeypatch.setattr(h.Found, "first", lambda self, *args: first(self, *args)[::-1])
    with pytest.raises(SystemExit, match="something else"):
        library.find()


def test_the_defaults_are_the_product_s_and_not_this_machine_s(monkeypatch):
    monkeypatch.setenv("RAG_CHUNKER__CHUNK_SIZE", "200")
    monkeypatch.setenv("RAG_RETRIEVAL__RRF_K", "5")
    assert type(h.CUT)() == h.CUT and type(h.SEARCH)() == h.SEARCH


def test_what_a_model_gave_is_kept_until_the_question_or_the_code_changes(monkeypatch):
    made = []

    def ask(*asked, by="code"):
        monkeypatch.setattr(h, "_checksum", lambda *files: by)
        return h.kept(asked, ["src/embedder.py"], lambda: made.append(asked) or np.array([len(made)])).tolist()

    assert [ask("a", "b"), ask("a", "b"), ask("a", "c"), ask("a", "b")] == [[1], [1], [2], [1]]
    assert ask("a", "b", by="other code") == [3]


def slow(number):
    return number, int(h.kept(["slow"], ["src/embedder.py"], lambda: np.array([7]))[0])


def test_jobs_side_by_side_come_back_in_order_with_the_seconds_that_were_saved(monkeypatch):
    slow(0)
    path, = (h.KEPT / "made").iterdir()
    np.savez(path, value=np.array([7]), seconds=100.0)
    monkeypatch.setattr(h, "_kept_seconds", 0.0)
    assert h.side_by_side(slow, [(3,), (1,), (2,)]) == [(3, 7), (1, 7), (2, 7)]
    assert h._kept_seconds == 300


def test_a_time_counts_only_if_the_machine_was_quiet(monkeypatch):
    monkeypatch.setattr(h, "OTHERS", 0.1)
    busy, rounds = [0], []

    def measure():
        rounds.append(len(rounds) + 1)
        busy[0] += 1000 * (rounds[-1] == 1)  # something else worked for 1000 seconds during the first round
        return rounds[-1]

    monkeypatch.setattr(h, "_busy_seconds", lambda: busy[0])
    assert h.in_quiet(measure, 2) == [2, 3]
    monkeypatch.setattr(h, "PATIENCE", -1)
    with pytest.raises(h.NotQuiet):
        h.in_quiet(lambda: None, 1)


@pytest.mark.parametrize("experiment, table", [(chunk_size, "costs"), (second_reading, "time")])
def test_on_a_busy_machine_the_times_are_left_out(monkeypatch, capsys, experiment, table):
    monkeypatch.setattr(h, "PATIENCE", -1)
    for name in ("wikipedia", "papers", "claims"):
        monkeypatch.setattr(experiment, name, lambda name=name: lighthouses(name, name == "papers"), raising=False)
    experiment.main()
    busy = json.loads(next(r.CONTENT.iterdir()).read_text(encoding="utf-8"))
    assert "not measured" in busy["tables"][table]["rows"][0].values()
    assert not [name for name in busy["facts"] if name.endswith(r.TIMED_FACTS)]
    monkeypatch.setattr(h, "PATIENCE", 60)
    experiment.main()
    quiet = json.loads(next(r.CONTENT.iterdir()).read_text(encoding="utf-8"))
    assert "not measured" not in quiet["tables"][table]["rows"][0].values()
    assert [name for name in quiet["facts"] if name.endswith(r.TIMED_FACTS)]
    assert "\nthe same numbers" in capsys.readouterr().out  # but for the times


def test_a_second_reading_puts_the_passages_in_the_reranker_s_order():
    library = h.Library(lighthouses("wikipedia"), 200)
    pools = [lists.first(10) for lists in library.find()]
    for question, pool, order in zip(library.data.questions, pools, h.read_again(library, pools)):
        ranked = FakeReranker().rerank(question.text, [{"text": library.texts[row], "row": row} for row in pool], 10)
        assert order == [one["row"] for one in ranked] and sorted(order) == sorted(pool)
    uneven = [pools[0][:3], *pools[1:]]
    assert sorted(h.read_again(library, uneven)[0]) == sorted(uneven[0])


# The experiment about the merge


class Lists:
    def __init__(self, meaning, words):
        self.meaning, self.words = meaning, words

    def first(self, k, search="meaning"):
        return getattr(self, search)[:k]


def test_in_turns_takes_one_from_each_search_and_none_twice():
    assert rank_fusion.in_turns(Lists([1, 2, 3, 4], [5, 1, 6, 7]), 5) == [1, 5, 2, 3, 6]
    assert rank_fusion.in_turns(Lists([1, 2, 3], []), 5) == [1, 2, 3]


def test_from_which_constant_two_searches_outvote_a_first_place():
    # 2 / (c + 10) > 1 / (c + 1), where the two last places of ten are set against one first place
    assert rank_fusion.constant_where_both_wins(10) == 9
    assert rank_fusion.constant_where_both_wins(50) == 49


def test_rare_words_are_those_that_few_of_the_searched_passages_have():
    texts = ["Zebra crossings in Lisbon and Porto.", "Trams in Lisbon and Porto.", "Trams in Lisbon and Madrid."]
    questions = [
        Question("Trams and zebra crossings of Lisbon?", (Mark(0, 0, 5),)), Question("Trams, trams?", (Mark(1, 0, 5),)),
        Question("Zebra trams of Lisbon and Madrid?", (Mark(1, 0, 5),)),
    ]
    library = h.Library(DataSet("wikipedia", {}, [Document(str(n), text) for n, text in enumerate(texts)], questions))
    rare = rank_fusion.RareWords(library)
    assert rare.shared(questions[0], frozenset({0})) == 2  # zebra and crossings, not trams; Lisbon is in all of them
    assert rare.shared(questions[0], frozenset({1})) == 1 and rare.shared(questions[0], frozenset({1, 0})) == 2
    assert rare.shared(questions[1], frozenset({1})) is None and rare.shared(questions[0], frozenset()) is None
    alone = rank_fusion.RareWords(h.Library(library.data._replace(one_file=True)))
    assert rare.shared(questions[2], frozenset({1})) == 1  # trams; zebra and Madrid stand in one passage each
    assert alone.shared(questions[2], frozenset({1})) == 1


# The experiment about the second reading


def test_a_data_set_that_is_not_used_whole_says_so(monkeypatch):
    whole = lighthouses("wikipedia")
    assert second_reading.some_of(whole) is whole
    monkeypatch.setattr(second_reading, "ASKED", 5)
    some = second_reading.some_of(whole)
    assert len(some.questions) == 5 and {*some.questions} < {*whole.questions}
    assert some.about["what"] == "Made up. Only 5 of the questions were used here, drawn at random."


def test_an_answer_that_was_not_among_the_passages_read_again_counts_as_pushed_out():
    library = h.Library(lighthouses("wikipedia"), 200)
    rights = [library.right(question) for question in library.data.questions]
    wrong = [next(row for row in range(len(library.texts)) if row not in right) for right in rights]
    found = [Lists([*right], []) for right in rights]
    shown = second_reading.examples(library, found, [[row] for row in wrong], rights)
    assert shown["brought_up"] == [] and len(shown["pushed_down"]) == second_reading.EXAMPLES
    for one in shown["pushed_down"]:
        assert (one["before"], one["after"]) == ("1", "not in the first 20")
        question = next(question for question in library.data.questions if question.text == one["question"])
        assert marked_words(library.data, question)[0] in ink(one["passage"])


# The results files


def valid():
    share = {"label": "Questions", "unit": "share"}
    return {
        "made": {
            "script": "scripts/findings/chunk_size.py", "on": "2026-12-24", "commit": "uncommitted, 2026-12-24", "seconds": 3,
            "data": [{"name": "A set", "what": "Made up.", "license": "none", "source": "here"}],
            "models": {"embedding": "none"}, "settings": {"overlap": 50, "second reading": False}, "machine": "a table",
        },
        "facts": {"best": 0.5, "name": "Merged", "slow_ms": 12.5},
        "sweeps": {"by_size": {
            "title": "By size", "x": {"label": "Size", "unit": "chars", "log": True}, "y": share, "usual": 500,
            "series": [{"name": "Merged", "term": "RRF", "points": [{"x": 200, "y": 0.5}]}],
        }},
        "bars": {"by_search": {"title": "By search", "y": share, "bars": [{"name": "Merged", "value": 1}]}},
        "tables": {"all": {
            "title": "All", "rows": [{"size": "small", "at": 0.5}, {"size": "large", "at": "not measured"}],
            "columns": [{"key": "size", "label": "Size", "unit": "text"}, {"key": "at", "label": "At", "unit": "share"}],
        }},
    }


def test_a_results_file_that_fits_the_contract_has_no_problems():
    results = valid()
    assert list(r.problems(results)) == []
    for row in results["tables"]["all"]["rows"]:
        row["more"] = 7  # held by every row, and shown in no column
    assert list(r.problems(results)) == []


@pytest.mark.parametrize("path, value, complaint", [
    (["facts", "best"], None, "facts.best"),
    (["facts", "best"], float("nan"), "facts.best"),
    (["facts", "best"], True, "facts.best"),
    (["made", "script"], "scripts/findings/nothing.py", "there is no"),
    (["made", "on"], "today", "no day"),
    (["made", "machine"], ..., "no machine"),
    (["made", "notes"], "x", "unknown key notes"),
    (["made", "data", 0, "license"], ..., "no license"),
    (["made", "settings", "overlap"], [50], "made.settings.overlap"),
    (["sweeps", "by_size", "y", "unit"], "percent", "no unit"),
    (["sweeps", "by_size", "series"], [{"name": str(n), "points": []} for n in range(6)], "6 lines"),
    (["sweeps", "by_size", "series", 0, "name"], "A name that is far too long", "too long"),
    (["sweeps", "by_size", "series", 0, "points", 0, "y"], 50, "no share"),
    (["sweeps", "by_size", "series", 0, "points", 0, "x"], "200", "wrong kind"),
    (["bars", "by_search", "bars", 0, "value"], -0.1, "no share"),
    (["bars", "by_search", "bars", 0, "name"], ..., "no name"),
    (["tables", "all", "rows", 1, "at"], ..., "no at"),
    (["tables", "all", "rows", 1, "at"], None, "wrong kind"),
    (["tables", "all", "rows", 0, "at"], 1.5, "no share"),
    (["tables", "all", "rows", 0, "note"], "x", "unknown key note"),
    (["tables", "all", "columns", 1, "unit"], "points", "no unit"),
])
def test_what_does_not_fit_the_contract_is_named(path, value, complaint):
    results = valid()
    *way, last = path
    place = results
    for step in way:
        place = place[step]
    if value is ...:
        del place[last]
    else:
        place[last] = value
    assert any(complaint in problem for problem in list(_until_it_breaks(results)))


def _until_it_breaks(results):
    """A missing name is reported before it is missed."""
    try:
        yield from r.problems(results)
    except KeyError:
        return


def test_the_units_are_those_of_the_type():
    types = (r.ROOT / "frontend" / "src" / "lib" / "findings" / "types.ts").read_text(encoding="utf-8")
    union = re.search(r"export type Unit = (.+);", types)
    assert union and tuple(re.findall(r'"(\w+)"', union.group(1))) == r.UNITS


def test_a_file_with_a_problem_is_not_written():
    results = valid()
    results["facts"]["best"] = None
    with pytest.raises(SystemExit, match="facts.best"):
        r.write("chunk-size", results)
    assert not (r.CONTENT / "chunk-size.json").exists()


def test_only_times_may_differ_between_two_runs(capsys):
    results = valid()
    r.write("chunk-size", results)
    results["facts"]["slow_ms"], results["made"]["seconds"], results["made"]["on"] = 99.0, 7, "2026-12-25"
    r.write("chunk-size", results)
    assert "\nthe same numbers" in capsys.readouterr().out
    other = copy.deepcopy(results)
    other["tables"]["all"]["rows"][0]["at"] = 0.51
    r.write("chunk-size", other)
    assert "OTHER numbers" in capsys.readouterr().out


@pytest.mark.parametrize("experiment", [chunk_size, rank_fusion, second_reading, how_many_passages])
def test_an_experiment_writes_the_same_file_twice(monkeypatch, capsys, experiment):
    slug = experiment.__name__.rpartition(".")[2].replace("_", "-")
    for name in ("wikipedia", "papers", "claims"):
        monkeypatch.setattr(experiment, name, lambda name=name: lighthouses(name, name == "papers"), raising=False)
    experiment.main()
    experiment.main()
    assert "\nthe same numbers" in capsys.readouterr().out
    results = json.loads((r.CONTENT / f"{slug}.json").read_text(encoding="utf-8"))
    facts = results["facts"]
    assert facts["wikipedia_questions"] == 24 and facts["default_size"] == 500 and facts["passages_sent_by_default"] == 3
    # Every question names its lighthouse, so that a right passage is easy to find.
    easy = {
        "chunk-size": "wikipedia_recall_at_10_merged_size_500", "rank-fusion": "wikipedia_recall_at_10_merged",
        "second-reading": "wikipedia_recall_at_10_off", "how-many-passages": "wikipedia_answered_with_10_size_500",
    }[slug]
    assert facts[easy] > 0.9


@pytest.mark.parametrize("slug", ["chunk-size", "rank-fusion", "second-reading", "how-many-passages"])
def test_the_files_the_posts_quote_fit_the_contract(slug):
    path = r.ROOT / "frontend" / "src" / "content" / "findings" / f"{slug}.json"
    assert list(r.problems(json.loads(path.read_text(encoding="utf-8")))) == []
