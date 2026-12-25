"""Can a named index serve live retrieval? Same vector space + same corpus."""

from __future__ import annotations

import re

from src.indexing import Action, IndexProfile, Severity, check_compatibility

LIVE = dict(embedding_model="all-MiniLM-L6-v2", vector_dimension=384, corpus_fingerprint="fp-abc")


def _check(**live):
    profile = IndexProfile(name="idx", backend="faiss", index_type="hnsw", **LIVE)
    return check_compatibility(profile, **{**LIVE, **live})


def _fields(report, severity):
    return {i.field for i in report.issues if i.severity is severity}


def test_identical_config_is_reusable():
    rep = _check()
    assert rep.compatible is True
    assert rep.action == Action.REUSE
    assert rep.issues == []


def test_embedding_model_change_is_blocking():
    rep = _check(embedding_model="BAAI/bge-m3")
    assert rep.compatible is False
    assert rep.action == Action.CREATE_NEW
    assert _fields(rep, Severity.BLOCKING) == {"embedding_model"}
    assert "Create a new index?" in rep.message


def test_dimension_change_is_blocking():
    rep = _check(vector_dimension=768)
    assert rep.action == Action.CREATE_NEW
    assert _fields(rep, Severity.BLOCKING) == {"vector_dimension"}


def test_stale_corpus_requires_rebuild():
    rep = _check(corpus_fingerprint="fp-NEW")
    assert rep.compatible is False
    assert rep.action == Action.REBUILD
    assert _fields(rep, Severity.REBUILD) == {"corpus_fingerprint"}
    assert rep.issues[0].message.startswith("The library has changed")  # as the product calls it, not "corpus"


def test_unknown_dimension_or_corpus_skips_that_check():
    assert _check(vector_dimension=0).compatible is True
    assert _check(corpus_fingerprint=None).compatible is True


def test_what_is_wrong_is_said_in_words_for_people():
    odd = {"embedding_model": "BAAI/bge-m3", "vector_dimension": 1024, "corpus_fingerprint": "fp-NEW"}
    reports = [_check(), *(_check(**{name: value}) for name, value in odd.items())]
    said = [text for report in reports for text in (report.message, *(issue.message for issue in report.issues))]
    assert len(said) == 7
    assert [text for text in said if re.search(r"embedding|corpus|dimension|space|configuration|\d-d\b", text)] == []


def test_blocking_takes_precedence_over_rebuild():
    rep = _check(embedding_model="other", corpus_fingerprint="fp-NEW")
    assert rep.action == Action.CREATE_NEW
    assert len(rep.issues) == 2


def test_report_serializes():
    d = _check(embedding_model="other").to_dict()
    assert d["compatible"] is False
    assert d["action"] == "create_new"
    assert d["issues"][0]["severity"] == "blocking"
