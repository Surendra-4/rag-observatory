"""The text that is kept of each file (src/pipelines/sources.py): there once a file is added, gone with it, read by nobody else,
and not kept at all while pipelines are off, when it still goes with its file. And a changed file that takes the place of an earlier one.

On a hosted server and on one that keeps files on its own disk, with a key and without. Postgres with
``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import inspect
import logging
import os
import re
import sys
import time
from itertools import count
from pathlib import Path
from typing import Any, Callable, Dict, Iterator, List, Optional, Tuple

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import event as on
from sqlalchemy import func, select, update

import src.api.routes.uploads as upload_routes
import src.rag_pipeline as rag_pipeline
import tests.test_add_again as add_again
import tests.test_deleted_for_good as for_good
from src.db.models import PassagePart, SourceText
from src.db.session import get_engine, session_scope
from src.identity import compute_doc_id
from src.loaders.docx_loader import DOCXLoader
from src.pipelines import copies, keeping, sources
from src.pipelines.contracts import SourceFile, ink
from src.pipelines.spec import Cleaning
from src.rag_pipeline import NO_FILTER, RAGPipeline
from tests.pipelines.standins import put_in_place
from tests.test_add_again import (
    API,
    CAMELS,
    MINE,
    OTTERS,
    Headers,
    _add_as_before,
    _answer,
    _as_a_file,
    _as_text,
    _book,
    _id,
    _in_parts,
    _in_the_background,
    _library,
    _signup,
    _Words,
)

serve = add_again.serve  # its fixture
sqlite = for_good.sqlite  # used by every test here: SQLite does not wipe what is deleted unless it is told to

NEEDS_A_FILE = pytest.mark.skipif(bool(os.environ.get("RAG_TEST_DATABASE_URL")), reason="Postgres keeps no file to look into")
WHO = "Zephyrine Quillfeather"
DIARY = _book(WHO) + "\n\n# Her secret\n\nNobody ever learned it."
HOUR = 60 * 60

Serve = Callable[..., TestClient]


@pytest.fixture
def server(serve, monkeypatch, tmp_path) -> Iterator[Serve]:
    """A server with pipelines, where the first to sign up is the admin."""
    monkeypatch.setattr(upload_routes, "PART_BYTES", 3_000)

    def _start(storage: str = "database", key: bool = True, pipelines: bool = True) -> TestClient:
        monkeypatch.setenv("RAG_PIPELINES__ENABLED", str(pipelines).lower())
        if key:
            monkeypatch.setenv("RAG_SECRET_KEY", os.environ.get("RAG_SECRET_KEY") or Fernet.generate_key().decode())
        else:
            for name in ("RAG_SECRET_KEY", "VFR_SECRET_KEY"):
                monkeypatch.delenv(name, raising=False)
        return serve(storage)

    yield _start


@pytest.fixture
def client(server) -> TestClient:
    client = server()
    _signup(client, "admin")
    return client


def _rows(table: Any = SourceText) -> List[Any]:
    with session_scope() as db:
        return list(db.scalars(select(table).order_by(*table.__table__.primary_key)))


def _segments(client: TestClient, doc_id: str, viewer: Any = NO_FILTER, **cleaning: Any) -> Optional[SourceFile]:
    return sources.segments_of(_library(client), doc_id, Cleaning(**cleaning), viewer=viewer)


def _text(client: TestClient, doc_id: str) -> str:
    found = _segments(client, doc_id)
    assert found is not None
    return "".join(segment.text for segment in found.segments)


def _parts(client: TestClient, doc_id: str, owner: Optional[str], starts: Tuple[int, ...] = (0,), used_at: Optional[int] = None) -> None:
    """Parts of a set of passages, as ``make.py`` stores them: from 0 on, with a row (-1) for the file as a whole."""
    with session_scope() as db:
        db.add_all([PassagePart(
            user_id=owner or "", set_key="s1", document=keeping.stand_in(doc_id), n=n, made_from=keeping.stand_in(f"{doc_id} {start}"), start=start,
            passages=8, used_at=int(time.time()) if used_at is None else used_at, body=keeping.closed(f"{doc_id}:{n}", "passage_parts", f"{WHO} {n}" * 9),
        ) for n, start in [(-1, 0), *enumerate(starts)]])


def _a_set(owner: str) -> None:
    """The row that says that an account has a set. It names no document."""
    with session_scope() as db:
        db.add(PassagePart(
            user_id=owner, set_key="s1", document="", n=-1, made_from="", start=0, passages=0, used_at=int(time.time()), body=b"\x00set",
        ))


def _without_an_owner(client: TestClient, text: str) -> None:
    """A file as it was stored before files had owners, with its text kept."""
    _library(client).ingest_documents([text])


def _traces(kept: Optional[str] = None) -> List[bytes]:
    """Pieces of every body that is stored now, to be looked for on the disk later. Of the account ``kept`` none: its stay."""
    bodies = [
        bytes(row.body) for table in (SourceText, PassagePart) for row in _rows(table) if kept is None or row.user_id != kept
    ]
    return [body[at:at + 40] for body in bodies for at in range(0, max(len(body) - 40, 1), 700)]


def _left(folder: Path, traces: List[bytes]) -> List[str]:
    return [path.name for path in folder.rglob("*") if path.is_file() for trace in traces if trace in path.read_bytes()]


# --------------------------------------------------------------------------- #
# There, and gone
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("key", [True, False], ids=["with-a-key", "without"])
@pytest.mark.parametrize("storage", ["database", "local"])
def test_the_text_of_a_file_is_there_once_it_is_added_and_gone_once_it_is_deleted(server, storage, key, tmp_path):
    client = server(storage, key)
    _signup(client, "admin")
    ann = _signup(client, "ann")
    owner = _id(client, ann)
    _as_text(client, ann, OTTERS)
    [stays] = _rows()
    for add in (_as_text, _as_a_file, _in_the_background, _in_parts):
        text = f"{DIARY}\n\nIt came by {add.__name__}."
        add(client, ann, text)
        doc_id = compute_doc_id(text, owner=owner)
        assert _text(client, doc_id) == text and _segments(client, doc_id).text == "read"  # type: ignore[union-attr]
        [row] = [row for row in _rows() if row.document != stays.document]
        assert row.user_id == owner and abs(row.at - time.time()) < 600
        assert (row.document == doc_id) is not key and WHO.encode() not in row.body
        _parts(client, doc_id, owner, (0, 100, 200))
        traces = _traces()[1:] if key else [trace for trace in _traces() if trace not in bytes(stays.body)]
        assert len(traces) > 3
        answer = _answer(client.delete(f"{API}/documents/{doc_id}", headers=ann))
        assert answer["not_cleaned"] == 0
        assert [row.document for row in _rows()] == [stays.document] and _rows(PassagePart) == []
        assert _segments(client, doc_id) is None
        if not os.environ.get("RAG_TEST_DATABASE_URL"):
            assert _left(tmp_path, [trace for trace in traces if trace not in bytes(stays.body)]) == []


def test_of_two_texts_that_are_kept_of_a_file_the_one_under_its_name_of_now_is_read(client):
    """A server that was without its key for a time has kept one under the plain id too. The database gave the one it came upon."""
    ann = _again(client, "admin")
    owner = _id(client, ann)
    ids = ((text, compute_doc_id(text, owner=owner)) for text in (f"{DIARY} {n}" for n in count()))
    text, doc_id = next((text, doc_id) for text, doc_id in ids if doc_id < keeping.stand_in(doc_id))
    _as_text(client, ann, text)
    with session_scope() as db:
        body = keeping.closed(doc_id, "source_texts.body", {"v": 1, "pages": [[None, "As it was read then.", []]], "said": {}})
        db.add(SourceText(document=doc_id, user_id=owner, at=int(time.time()), body=body))
    assert len(_rows()) == 2 and _text(client, doc_id) == text


@pytest.mark.parametrize("storage", ["database", "local"])
def test_a_deleted_account_takes_its_texts_along_and_nobody_elses(server, storage, tmp_path):
    client = server(storage)
    admin, ann, bob = (_signup(client, name) for name in ("admin", "ann", "bob"))
    _as_text(client, admin, CAMELS)
    _as_text(client, bob, DIARY)
    stays = sorted(row.document for row in _rows())
    owner = _id(client, ann)
    _as_a_file(client, ann, DIARY)
    _parts(client, compute_doc_id(DIARY, owner=owner), owner)
    traces = [_bytes for row in (*_rows(), *_rows(PassagePart)) if row.user_id == owner for _bytes in (bytes(row.body)[50:90], bytes(row.body)[-40:])]
    _answer(client.post(f"{API}/auth/delete", headers=ann, json={"password": MINE}))
    assert sorted(row.document for row in _rows()) == stays and _rows(PassagePart) == []
    assert os.environ.get("RAG_TEST_DATABASE_URL") or (len(traces) == 6 and _left(tmp_path, traces) == [])


@pytest.mark.parametrize("storage", ["database", "local"])
@pytest.mark.parametrize("wipe", [
    lambda client, admin: _answer(client.delete(f"{API}/index", headers=admin, params={"confirm": "true"})),
    lambda client, admin: _as_text(client, admin, CAMELS, reset=True),
    lambda client, admin: _as_a_file(client, admin, CAMELS, reset="true"),
], ids=["wiped", "replaced-by-a-text", "replaced-by-a-file"])
def test_a_reset_leaves_no_text_of_what_it_took_and_keeps_a_members(server, storage, wipe, tmp_path):
    client = server(storage)
    admin, ann = _signup(client, "admin"), _signup(client, "ann")
    _as_text(client, ann, DIARY)
    _as_text(client, admin, OTTERS)
    owner = _id(client, ann)
    hers = compute_doc_id(DIARY, owner=owner)
    _parts(client, hers, owner)
    _parts(client, compute_doc_id(OTTERS, owner=_id(client, admin)), _id(client, admin))
    traces = _traces(kept=owner)
    wipe(client, admin)
    there = {row["doc_id"] for row in client.get(f"{API}/documents", headers=admin).json()["documents"]}
    assert {row.document for row in _rows()} == set(map(keeping.stand_in, there | {hers}))
    assert {row.user_id for row in _rows(PassagePart)} == {owner}
    assert len(there) in (0, 1) and all(_text(client, doc_id) == CAMELS for doc_id in there) and _text(client, hers)
    assert os.environ.get("RAG_TEST_DATABASE_URL") or _left(tmp_path, traces) == []


@pytest.mark.parametrize("storage", ["database", "local"])
def test_a_library_that_was_not_replaced_since_nothing_of_the_new_fits_keeps_its_texts(server, storage):
    client = server(storage)
    admin = _signup(client, "admin")
    _as_text(client, admin, CAMELS)
    doc_id = compute_doc_id(CAMELS, owner=_id(client, admin))
    _parts(client, doc_id, _id(client, admin))
    _library(client).settings.ingestion.max_chunks = 2
    answer = _as_a_file(client, admin, DIARY, reset="true")
    assert answer["failures"] and (answer["chunks"], answer["chunks_replaced"], answer["not_cleaned"]) == (0, 0, 0)
    assert _text(client, doc_id) == CAMELS and _segments(client, doc_id).text == "read"  # type: ignore[union-attr]
    assert len(_rows()) == 1 and len(_rows(PassagePart)) == 2


def test_a_text_that_was_stored_before_the_server_had_a_key_is_found_and_goes_too(server):
    client = server("local", key=False)
    ann = _signup(client, "admin")
    _as_text(client, ann, DIARY)
    doc_id = compute_doc_id(DIARY, owner=_id(client, ann))
    assert [row.document for row in _rows()] == [doc_id]
    client = server("local")
    assert _segments(client, doc_id).text == "read" and _text(client, doc_id) == DIARY  # type: ignore[union-attr]
    _answer(client.delete(f"{API}/documents/{doc_id}", headers=ann))
    assert _rows() == []


# --------------------------------------------------------------------------- #
# Off
# --------------------------------------------------------------------------- #


#: What goes out for a file that goes, also while pipelines are off: what it does, and to which table.
FOR_A_FILE = [("DELETE", "source_texts"), ("DELETE", "passage_parts"), ("SELECT", "source_texts"), ("SELECT", "passage_parts")]


@pytest.mark.parametrize("storage", ["database", "local"])
def test_off_only_a_delete_sends_more_than_before_and_adding_does_not_even_load_it(server, storage, monkeypatch):
    client = server(storage, pipelines=False)
    admin = _signup(client, "admin")
    seen: List[Tuple[str, bool]] = []

    def scenario(who: Headers) -> List[Tuple[str, bool]]:
        del seen[:]
        _as_text(client, who, DIARY)
        _as_text(client, who, DIARY)
        _as_a_file(client, who, DIARY + " Changed.")
        for text in (DIARY, DIARY + " Changed."):
            _answer(client.delete(f"{API}/documents/{compute_doc_id(text, owner=_id(client, who))}", headers=who))
        _as_text(client, who, OTTERS)
        _as_text(client, who, CAMELS, reset=True)  # takes the one file, which is the admin's own
        _answer(client.delete(f"{API}/index", headers=who, params={"confirm": "true"}))  # and this the next
        return list(seen)

    on.listen(get_engine(), "before_cursor_execute", lambda conn, cursor, sql, parameters, context, many: seen.append((sql, many)))
    scenario(admin)  # the first time some rows are made that are there from then on
    as_it_is = scenario(admin)
    with monkeypatch.context() as patch:
        patch.setattr(RAGPipeline, "_forget_texts", lambda *args: 0)
        patch.setitem(sys.modules, "src.pipelines.sources", None)  # whoever imports it now fails
        without = scenario(admin)
    of_ours = [re.match(r"(\w+) .*?\b(source_texts|passage_parts)\b", sql, re.DOTALL) for sql, _ in as_it_is]
    assert [one for one, ours in zip(as_it_is, of_ours) if ours is None] == without and len(without) > 40
    assert [ours.groups() for ours in of_ours if ours] == FOR_A_FILE * 4
    assert _rows() == [] == _rows(PassagePart)


@pytest.mark.parametrize("key", [True, False], ids=["with-a-key", "without"])
@pytest.mark.parametrize("storage", ["database", "local"])
@pytest.mark.parametrize("take_away, whose", [
    (lambda client, who, doc_id: _answer(client.delete(f"{API}/documents/{doc_id}", headers=who)), "ann"),
    (lambda client, who, doc_id: _answer(client.post(f"{API}/auth/delete", headers=who, json={"password": MINE})), "ann"),
    # The admin's wipe and reset take the admin's own files, so these are the admin's.
    (lambda client, who, doc_id: _answer(client.delete(f"{API}/index", headers=who, params={"confirm": "true"})), "admin"),
    (lambda client, who, doc_id: _as_text(client, who, OTTERS, reset=True), "admin"),
], ids=["a-file", "an-account", "a-wipe", "a-reset"])
def test_a_file_that_goes_while_pipelines_are_off_takes_its_text_along(server, storage, take_away, whose, key, tmp_path):
    client = server(storage, key)
    people = {name: _signup(client, name) for name in ("admin", "ann")}
    who = people[whose]
    owner = _id(client, who)
    _as_text(client, who, _book("Storms"))
    old, doc_id = (compute_doc_id(text, owner=owner) for text in (_book("Storms"), DIARY))
    _parts(client, old, owner, (0, 100))
    _as_text(client, who, DIARY)
    _parts(client, doc_id, owner, (0, 100))
    with session_scope() as db:  # as after it took the place of another, whose parts wait to be taken over
        db.execute(update(PassagePart).where(PassagePart.document == keeping.stand_in(old)).values(document=keeping.stand_in("doc_gone")))
    _answer(client.delete(f"{API}/documents/{old}", headers=who))
    _parts(client, "doc_gone_too", owner)
    traces = _traces()
    assert len(_rows()) == 1 and len(_rows(PassagePart)) > 3 < len(traces)

    client = server(storage, key, pipelines=False)
    assert len(_rows()) == 1  # turning it off takes nothing away
    assert take_away(client, who, doc_id).get("not_cleaned", 0) == 0
    assert _rows() == [] == _rows(PassagePart)
    assert os.environ.get("RAG_TEST_DATABASE_URL") or _left(tmp_path, traces) == []
    client = server(storage, key)
    assert _segments(client, doc_id) is None and _rows() == [] == _rows(PassagePart)


def test_another_library_in_a_folder_of_its_own_leaves_the_texts_of_the_server_alone(server, tmp_path):
    """As the script that makes the example does, or somebody who tries something out beside a server on the same machine."""
    client = server("local")
    ann = _signup(client, "admin")
    _as_text(client, ann, DIARY)
    doc_id = compute_doc_id(DIARY, owner=_id(client, ann))
    for pipelines in (True, False):
        settings = _library(client).settings.model_copy(deep=True)
        settings.pipelines.enabled = pipelines
        other = RAGPipeline(index_dir=str(tmp_path / f"other-{pipelines}"), settings=settings, enable_reranker=False)
        other.ingest_documents([DIARY], owner_id=_id(client, ann))
        other.delete_documents([doc_id])
        other.ingest_documents([CAMELS], reset=True)
        assert other.reset_index().not_cleaned == 0
        assert len(_rows()) == 1 and _text(client, doc_id) == DIARY


def test_a_database_that_never_had_the_tables_has_nothing_to_take_away(server, caplog):
    client = server("local", pipelines=False)
    ann = _signup(client, "admin")
    _as_text(client, ann, DIARY)
    for table in (SourceText, PassagePart):
        table.__table__.drop(get_engine())  # type: ignore[attr-defined]
    with caplog.at_level(logging.WARNING):
        answer = _answer(client.delete(f"{API}/documents/{compute_doc_id(DIARY, owner=_id(client, ann))}", headers=ann))
    assert (answer["deleted"], answer["not_cleaned"]) == (True, 0) and not [r for r in caplog.records if r.levelno >= logging.WARNING]


def test_off_a_request_that_names_a_file_to_replace_adds_one_beside_it_as_ever(server):
    client = server(pipelines=False)
    ann = _signup(client, "admin")
    _as_text(client, ann, DIARY)
    doc_id = compute_doc_id(DIARY, owner=_id(client, ann))
    r = client.post(f"{API}/ingest/text?replaces={doc_id}", headers=ann, json={"documents": [CAMELS]})
    assert _answer(r)["chunks_replaced"] == 0
    assert len(client.get(f"{API}/documents", headers=ann).json()["documents"]) == 2
    assert "replaced" not in r.json() and not {"replaces", "replaced"} & set(re.findall(r"\w+", client.get("/openapi.json").text))


# --------------------------------------------------------------------------- #
# Given back
# --------------------------------------------------------------------------- #


def test_nobody_can_ask_without_saying_who_asks(client):
    ann = _again(client, "admin")
    _as_text(client, ann, DIARY)
    doc_id = compute_doc_id(DIARY, owner=_id(client, ann))
    with pytest.raises(TypeError, match="viewer"):
        sources.segments_of(_library(client), doc_id, Cleaning())  # type: ignore[call-arg]
    for reads in (sources.segments_of, copies.in_the_files):  # all here that read files for somebody
        assert inspect.signature(reads).parameters["viewer"].default is inspect.Parameter.empty


def test_someone_elses_file_gives_exactly_what_a_missing_one_gives(client, caplog):
    ann, bob = _signup(client, "ann"), _signup(client, "bob")
    _as_text(client, ann, DIARY)
    seen: List[str] = []
    on.listen(get_engine(), "before_cursor_execute", lambda conn, cursor, sql, *rest: seen.append(sql))
    hers = compute_doc_id(DIARY, owner=_id(client, ann))
    who = _id(client, bob)
    del seen[:]
    with caplog.at_level(logging.DEBUG):
        caplog.clear()
        assert _segments(client, hers, who) is _segments(client, "doc_0000000000000000", who) is None
    assert seen == [] and caplog.records == []  # the text is not even looked for
    assert _segments(client, hers, _id(client, ann)) is not None and seen


def test_nobody_reads_the_text_of_another(client):
    admin, ann, bob = _again(client, "admin"), _signup(client, "ann"), _signup(client, "bob")
    _as_text(client, ann, DIARY)
    _without_an_owner(client, CAMELS)
    a, b = _id(client, ann), _id(client, bob)
    hers, shared = compute_doc_id(DIARY, owner=a), compute_doc_id(CAMELS)
    assert _segments(client, hers, a) is not None
    for viewer in (b, None, _id(client, admin), "", "no such account"):
        for doc_id in (hers, keeping.stand_in(hers), hers.upper(), f" {hers}", f"{hers}:0", "", "%", "doc_", DIARY):
            assert _segments(client, doc_id, viewer) is None, (viewer, doc_id)
    for viewer in (a, b, None):  # a file without an owner is the admin's: to nobody else it is there
        assert _segments(client, shared, viewer) is None
    for viewer in (_id(client, admin), NO_FILTER):
        assert _segments(client, shared, viewer) is not None
    _answer(client.delete(f"{API}/documents/{shared}", headers=admin))
    assert _segments(client, shared) is None


def _again(client: TestClient, name: str) -> Headers:
    r = client.post(f"{API}/auth/login", json={"email": f"{name}@example.com", "password": MINE})
    return {"Authorization": f"Bearer {_answer(r)['access_token']}"}


def test_a_row_without_its_document_is_never_given_back(client):
    ann = _again(client, "admin")
    _as_text(client, ann, DIARY)
    doc_id = compute_doc_id(DIARY, owner=_id(client, ann))
    [row] = _rows()
    _answer(client.delete(f"{API}/documents/{doc_id}", headers=ann))
    with session_scope() as db:
        db.add(SourceText(document=row.document, user_id=row.user_id, at=row.at, body=row.body))
    assert _segments(client, doc_id) is None and len(_rows()) == 1


def test_a_file_from_before_the_text_was_kept_is_put_together_until_it_is_added_again(server, monkeypatch):
    client = server(pipelines=False)
    ann = _signup(client, "admin")
    text = DIARY.replace("\n\n", "\n\n\n")
    _add_as_before(_library(client), text, owner_id=_id(client, ann))
    client = server()
    doc_id = compute_doc_id(text, owner=_id(client, ann))
    _as_text(client, ann, text)  # cut anew, and the text is kept from now on
    _forget_the_text()
    before = _segments(client, doc_id)
    assert before is not None and before.text == "put_together" and before.segments[0].inside == ()
    assert "".join(ink(segment.text) for segment in before.segments) == ink(text)

    library, embedded = _library(client)._library, []
    encode = _Words.encode
    monkeypatch.setattr(_Words, "encode", lambda self, texts, **how: embedded.append(texts) or encode(self, texts, **how))
    answer = _as_text(client, ann, text)
    assert answer["chunks"] == 0 and _library(client)._library is library
    assert not [texts for texts in embedded if len(texts) > 1]  # one passage is looked at, to see which model made its vector
    after = _segments(client, doc_id)
    assert after is not None and after.text == "read" and _text(client, doc_id) == text
    assert [heading.title for segment in after.segments for heading in segment.inside] == ["Her secret"]
    [row] = _rows()
    _as_text(client, ann, text)
    assert bytes(_rows()[0].body) == bytes(row.body)  # there already, so it is left alone


def _forget_the_text() -> None:
    with session_scope() as db:
        db.execute(SourceText.__table__.delete())  # type: ignore[attr-defined]


def test_a_text_that_does_not_open_is_put_together_and_left_where_it_is(client):
    ann = _again(client, "admin")
    _as_text(client, ann, DIARY)
    with session_scope() as db:
        db.execute(update(SourceText).values(body=b"\x02" + b"x" * 60))
    found = _segments(client, compute_doc_id(DIARY, owner=_id(client, ann)))
    assert found is not None and found.text == "put_together" and len(_rows()) == 1


def _docx(path: Path) -> Path:
    import docx

    document = docx.Document()
    document.core_properties.title, document.core_properties.author = "The lease", "Ann Lee"
    document.add_heading("The lease", 0)
    document.add_paragraph("It begins in May.")
    document.add_heading("Rent", 1)
    document.add_paragraph("")
    document.add_paragraph("900 euros.")
    own = document.styles.add_style("Mine", 1)
    own.base_style = document.styles["Heading 2"]
    document.add_paragraph("Late payment", style="Mine")
    document.add_paragraph("Five per cent.")
    table = document.add_table(1, 2)
    table.rows[0].cells[0].text, table.rows[0].cells[1].text = "a", "b"
    document.save(str(path))
    return path


def test_a_word_file_keeps_its_headings_and_facts_and_its_passages_are_what_they_were(client, tmp_path):
    ann = _again(client, "admin")
    text = "The lease\nIt begins in May.\nRent\n900 euros.\nLate payment\nFive per cent.\na | b"
    path = _docx(tmp_path / "lease.docx")
    loaded = DOCXLoader().load(path)
    assert loaded.total_text == text and "headings" not in loaded.pages[0].metadata
    _answer(client.post(f"{API}/ingest/files", headers=ann, files=[("files", ("lease.docx", path.read_bytes(), "application/octet-stream"))]))
    [document] = _library(client).documents(_id(client, ann))
    found = _segments(client, document["doc_id"])
    assert found is not None
    [segment] = found.segments
    assert (segment.text, segment.kind, segment.page) == (text, "docx", None)
    assert [(text[at.at:].split("\n")[0], at.level, at.title) for at in segment.inside] == [
        ("The lease", 1, "The lease"), ("Rent", 1, "Rent"), ("Late payment", 2, "Late payment")]
    assert {key: found.facts[key] for key in ("name", "title", "author", "kind")} == {
        "name": "lease.docx", "title": "The lease", "author": "Ann Lee", "kind": "docx"}
    assert not {"title", "author", "headings"} & set(_library(client).chunk_records[0]["metadata"])


def test_a_word_file_whose_styles_make_no_sense_is_read_all_the_same(tmp_path):
    import docx

    path = _docx(tmp_path / "lease.docx")
    good = DOCXLoader().load(path)
    document = docx.Document(str(path))
    styles = document.styles.element
    for style in styles.style_lst:  # each is based on itself, and says a level that is none
        style.get_or_add_basedOn().val = style.styleId
        level = style.get_or_add_pPr().makeelement(docx.oxml.ns.qn("w:outlineLvl"), {docx.oxml.ns.qn("w:val"): "deep"})
        style.get_or_add_pPr().append(level)
    document.save(str(path))
    odd = DOCXLoader().load(path)
    assert odd.total_text == good.total_text and len(good.pages[0].headings) == 3


# --------------------------------------------------------------------------- #
# When it does not go smoothly
# --------------------------------------------------------------------------- #


def test_a_text_that_cannot_be_stored_keeps_no_file_out(client, monkeypatch, caplog):
    ann = _again(client, "admin")
    monkeypatch.setattr(sources, "_put", lambda *args: add_again._fail(ValueError(DIARY))())
    with caplog.at_level(logging.DEBUG):
        assert _as_text(client, ann, DIARY)["chunks"] > 1
    assert _rows() == [] and "could not be kept (ValueError)" in caplog.text and WHO not in caplog.text
    found = _segments(client, compute_doc_id(DIARY, owner=_id(client, ann)))
    assert found is not None and found.text == "put_together"


def test_a_delete_that_leaves_a_text_says_so_and_the_next_start_takes_it_away(server, monkeypatch, caplog):
    client = server()
    ann = _signup(client, "admin")
    _as_text(client, ann, DIARY)
    _as_text(client, ann, OTTERS)
    doc_id = compute_doc_id(DIARY, owner=_id(client, ann))
    _parts(client, doc_id, _id(client, ann))
    _a_set(_id(client, ann))
    with monkeypatch.context() as patch, caplog.at_level(logging.DEBUG):
        patch.setattr(sources, "_names", lambda ids: add_again._fail(OSError(WHO))())
        answer = _answer(client.delete(f"{API}/documents/{doc_id}", headers=ann))
    assert answer["deleted"] and answer["not_cleaned"] == 1
    assert "could not be taken out of the database (OSError)" in caplog.text and WHO not in caplog.text
    server()
    assert len(_rows()) == 2  # it may be one whose passages are on their way in
    _made_older()
    server()
    assert [row.document for row in _rows()] == [keeping.stand_in(compute_doc_id(OTTERS, owner=_id(client, ann)))]
    assert [row.document for row in _rows(PassagePart)] == [""]  # what is about a set and no file is not looked at


def _made_older(by: int = 2 * HOUR) -> None:
    with session_scope() as db:
        db.execute(update(SourceText).values(at=SourceText.at - by))
        db.execute(update(PassagePart).values(used_at=PassagePart.used_at - by))


def test_a_sweep_leaves_what_another_key_has_sealed(server, monkeypatch):
    client = server(key=True)
    ann = _signup(client, "admin")
    _as_text(client, ann, DIARY)
    _made_older()
    key = os.environ["RAG_SECRET_KEY"]
    monkeypatch.setenv("RAG_SECRET_KEY", Fernet.generate_key().decode())
    server()
    assert len(_rows()) == 1
    monkeypatch.setenv("RAG_SECRET_KEY", key)
    client = server()
    assert _text(client, compute_doc_id(DIARY, owner=_id(client, ann))) == DIARY


def test_a_library_that_cannot_be_read_loses_no_text(server, monkeypatch):
    client = server()
    _as_text(client, _signup(client, "admin"), DIARY)
    _made_older()
    monkeypatch.setattr(RAGPipeline, "_vector_problem", lambda *args: "It cannot be read.")
    assert _library(server()).library_problem and len(_rows()) == 1


def test_a_disk_without_a_file_on_it_loses_no_text(server, monkeypatch):
    """The other kind of store has a folder of its own, and somebody may go back to the first."""
    client = server("local")
    _as_text(client, _signup(client, "admin"), DIARY)
    _made_older()
    monkeypatch.setenv("RAG_VECTOR_STORE__BACKEND", "faiss")
    assert _library(server("local")).document_count == 0 and len(_rows()) == 1


@pytest.mark.parametrize("moment", ["before-its-text-is-stored", "right-after"])
def test_a_file_that_another_server_deletes_meanwhile_leaves_no_text(server, moment, monkeypatch):
    one, two = server(), server()
    ann = _signup(one, "admin")
    doc_id = compute_doc_id(DIARY, owner=_id(one, ann))
    name = {"before-its-text-is-stored": "keep_texts", "right-after": "_look_again"}[moment]
    real, done = getattr(sources, name), []

    def deleted_first(*args: Any, **how: Any) -> Any:
        if not done:
            done.append(True)
            _library(two).reload_corpus()
            assert _library(two).delete_documents([doc_id]) > 0
        return real(*args, **how)

    monkeypatch.setattr(sources, name, deleted_first)
    _as_text(one, ann, DIARY)
    assert done and _rows() == [] and _segments(one, doc_id) is None


def test_no_word_of_a_file_gets_into_the_log(client, caplog):
    ann = _again(client, "admin")
    with caplog.at_level(logging.DEBUG):
        _as_a_file(client, ann, DIARY)
        doc_id = compute_doc_id(DIARY, owner=_id(client, ann))
        _segments(client, doc_id, tidy=True, hide=["email"])
        _changed(client, ann, doc_id, DIARY + " Changed.")
        client.get(f"{API}/documents/copies", headers=ann)
        _answer(client.delete(f"{API}/documents/{compute_doc_id(DIARY + ' Changed.', owner=_id(client, ann))}", headers=ann))
    said = "\n".join(record.getMessage() for record in caplog.records)
    assert said and not [word for word in ("Zephyrine", "Quillfeather", "harbour", "secret", "Tides.txt") if word in said]


# --------------------------------------------------------------------------- #
# A changed file
# --------------------------------------------------------------------------- #


def _changed(client: TestClient, who: Headers, doc_id: str, text: str, add: str = "text", **more: Any) -> Dict[str, Any]:
    params = {"replaces": doc_id}
    if add == "text":
        r = client.post(f"{API}/ingest/text", headers=who, params=params, json={"documents": [text], **more})
    elif add in ("file", "job"):
        r = client.post(f"{API}/ingest/files", headers=who, params=params, data={"background": str(add == "job").lower(), **more},
                        files=[("files", ("Tides.txt", text.encode(), "text/plain"))])
        if r.status_code == 202:
            return add_again._finished(client, who, f"{API}/ingest/jobs/{r.json()['job']['job_id']}")["result"]
    else:
        data, url = text.encode(), f"{API}/ingest/uploads"
        upload = _answer(client.post(url, headers=who, json={"filename": "Tides.txt", "size": len(data)}))
        for n in range(upload["parts"]):
            part = data[n * upload["part_size"]:(n + 1) * upload["part_size"]]
            _answer(client.put(f"{url}/{upload['upload_id']}/parts/{n}", headers=who, content=part))
        r = client.post(f"{url}/{upload['upload_id']}/finish", headers=who, params=params, json={"reset": False, **more})
    return _answer(r)


@pytest.mark.parametrize("storage", ["database", "local"])
@pytest.mark.parametrize("add", ["text", "file", "job", "parts"])
def test_a_changed_file_takes_the_place_of_the_old_one_and_only_what_changed_is_embedded(server, storage, add, monkeypatch, tmp_path):
    client = server(storage)
    _signup(client, "admin")
    ann = _signup(client, "ann")
    owner = _id(client, ann)
    _as_text(client, ann, OTTERS)
    _as_text(client, ann, DIARY)
    old, new_text = compute_doc_id(DIARY, owner=owner), DIARY.replace("Nobody ever learned it.", "Everybody knows by now.")
    new, before = compute_doc_id(new_text, owner=owner), {r["text"] for r in _library(client).chunk_records}
    embedded: List[str] = []
    encode = _Words.encode

    def counted(self: Any, texts: Any, **how: Any) -> Any:
        if how.get("show_progress"):
            embedded.extend(texts)
        return encode(self, texts, **how)

    monkeypatch.setattr(_Words, "encode", counted)
    traces = _traces()
    answer = _changed(client, ann, old, new_text, add)
    now = [r for r in _library(client).chunk_records if r["metadata"]["document_id"] == new]
    assert (answer["chunks"], answer["chunks_replaced"]) == (len(now), len(before) - 1) and answer["failures"] == []
    assert sorted(embedded) == sorted({r["text"] for r in now} - before) and 0 < len(embedded) <= 3 < len(now)
    assert {d["doc_id"] for d in client.get(f"{API}/documents", headers=ann).json()["documents"]} == {new, compute_doc_id(OTTERS, owner=owner)}
    assert _segments(client, old) is None and _text(client, new) == new_text
    assert {row.document for row in _rows()} == {keeping.stand_in(d) for d in (new, compute_doc_id(OTTERS, owner=owner))}
    # The vectors that were taken over are those that would have been made.
    ids = [r["chunk_id"] for r in now]
    assert abs(_library(client).get_corpus_embeddings(ids) - encode(_Words(), [r["text"] for r in now])).max() < 1e-6
    if not os.environ.get("RAG_TEST_DATABASE_URL"):
        stays = [bytes(row.body) for row in _rows()]
        assert _left(tmp_path, [trace for trace in traces if not any(trace in body for body in stays)]) == []
        assert not [path for path in tmp_path.rglob("*") if path.is_file() and b"Nobody ever learned" in path.read_bytes()]


FOLLOW = "src.evaluation.sets:follow"


@pytest.mark.parametrize("storage", ["database", "local"])
@pytest.mark.parametrize("add", ["text", "file", "job", "parts"])
def test_test_questions_go_along_and_the_answer_says_which_document_it_is_now(server, storage, add, monkeypatch):
    client = server(storage)
    _signup(client, "admin")
    ann = _signup(client, "ann")
    owner = _id(client, ann)
    _as_text(client, ann, DIARY)
    changed = DIARY.replace("Nobody", "Everybody")
    was, now = compute_doc_id(DIARY, owner=owner), compute_doc_id(changed, owner=owner)
    told: List[Tuple[Any, ...]] = []

    def follow(library: Any, user_id: str, old: str, new: str) -> None:
        there = sources.segments_of(library, new, Cleaning(), viewer=user_id)
        told.append((user_id, old, new, there and there.text, library.document(old)))

    put_in_place(monkeypatch, FOLLOW, follow)
    answer = _changed(client, ann, was, changed, add)
    assert told == [(owner, was, now, "read", None)]  # once the new text is there
    kept = answer["replaced"].pop("kept")
    assert answer["replaced"] == {"doc_id": was, "by": now} and 0 < kept < answer["chunks"]


def test_a_file_without_an_owner_takes_the_questions_of_the_admin_who_replaced_it_along(client, monkeypatch):
    admin = _again(client, "admin")
    _without_an_owner(client, OTTERS)
    told: List[Tuple[Any, ...]] = []
    put_in_place(monkeypatch, FOLLOW, lambda library, *how: told.append(how))
    _changed(client, admin, compute_doc_id(OTTERS), CAMELS)
    assert told == [(_id(client, admin), compute_doc_id(OTTERS), compute_doc_id(CAMELS, owner=_id(client, admin)))]


def test_a_file_is_replaced_also_where_nothing_moves_the_questions_or_that_fails(client, monkeypatch, caplog):
    ann = _again(client, "admin")
    owner = _id(client, ann)
    _as_text(client, ann, DIARY)
    put_in_place(monkeypatch, FOLLOW, None)
    was, now = compute_doc_id(DIARY, owner=owner), compute_doc_id(CAMELS, owner=owner)
    assert _changed(client, ann, was, CAMELS)["replaced"] == {"doc_id": was, "by": now, "kept": 0}
    put_in_place(monkeypatch, FOLLOW, lambda *args: add_again._fail(ValueError(WHO))())
    with caplog.at_level(logging.DEBUG):
        assert _changed(client, ann, now, DIARY)["replaced"]["by"] == was
    assert "could not be moved to the new one (ValueError)" in caplog.text and WHO not in caplog.text
    assert _text(client, was) == DIARY


def test_what_did_not_take_a_place_does_not_say_so_and_moves_no_question(client, monkeypatch):
    ann = _again(client, "admin")
    put_in_place(monkeypatch, FOLLOW, lambda *args: pytest.fail("it was called"))
    assert "replaced" not in _as_text(client, ann, DIARY) and "replaced" not in _as_a_file(client, ann, OTTERS)
    doc_id = compute_doc_id(DIARY, owner=_id(client, ann))
    for how in ("text", "file"):  # the same text once more: it is the same document, with all of its passages
        assert _changed(client, ann, doc_id, DIARY, how)["replaced"] == {
            "doc_id": doc_id, "by": doc_id, "kept": _library(client).document(doc_id)["chunk_count"]}  # type: ignore[index]
    assert "replaced" not in _changed(client, ann, doc_id, " \n ", "file")  # nothing in it, so the old one stays
    assert "replaced" not in _changed(client, ann, doc_id, CAMELS, "file", reset="true")  # everything went, not this one alone


def test_who_may_replace_what(client):
    admin, ann, bob = _again(client, "admin"), _signup(client, "ann"), _signup(client, "bob")
    _as_text(client, ann, DIARY)
    _without_an_owner(client, OTTERS)
    hers, shared = compute_doc_id(DIARY, owner=_id(client, ann)), compute_doc_id(OTTERS)
    before = {r["chunk_id"] for r in _library(client).chunk_records}

    def refused(who: Headers, doc_id: str, **more: Any) -> Tuple[int, str]:
        r = client.post(f"{API}/ingest/text", headers=who, params={"replaces": doc_id}, json={"documents": [CAMELS], **more})
        return r.status_code, r.json()["message"]

    none_such = refused(bob, "doc_0000000000000000")
    assert none_such == (404, "No such document.")
    assert refused(bob, hers) == refused(admin, hers) == refused(bob, shared) == none_such
    assert refused(admin, shared, share=True) == (403, "Files belong to the account that adds them.")
    assert refused(ann, hers, documents=[CAMELS, "Two."])[0] == 422
    files = [("files", (f"{n}.txt", b"Text.", "text/plain")) for n in range(2)]
    assert client.post(f"{API}/ingest/files", headers=ann, params={"replaces": hers}, files=files).status_code == 422
    assert client.post(f"{API}/ingest/files", headers=bob, params={"replaces": hers}, files=files[:1]).json()["message"] == none_such[1]
    assert {r["chunk_id"] for r in _library(client).chunk_records} == before and len(_rows()) == 2
    assert _changed(client, admin, shared, CAMELS)["chunks_replaced"] == 1
    new = compute_doc_id(CAMELS, owner=_id(client, admin))
    assert _segments(client, new, viewer=_id(client, admin)) is not None and _segments(client, shared) is None


def test_what_nobody_checked_before_does_not_go_either(client):
    """The library itself puts a file only in the place of one with the same owner."""
    ann = _again(client, "admin")
    _as_text(client, ann, DIARY)
    hers = compute_doc_id(DIARY, owner=_id(client, ann))
    added = _library(client).ingest_documents([CAMELS], instead_of=hers)
    assert (added, added.replaced) == (1, 0) and _text(client, hers) == DIARY


@pytest.mark.parametrize("storage", ["database", "local"])
def test_a_new_version_that_does_not_come_in_leaves_the_old_one(server, storage, monkeypatch):
    client = server(storage)
    ann = _signup(client, "admin")
    _as_text(client, ann, DIARY)
    doc_id = compute_doc_id(DIARY, owner=_id(client, ann))
    most = len(_library(client).corpus)
    _library(client).settings.ingestion.max_chunks = most
    answer = _changed(client, ann, doc_id, _book("Storms") * 3, "file")  # no room for it
    assert answer["failures"] and answer["chunks"] == 0
    assert _changed(client, ann, doc_id, " \n ", "file")["failures"]  # nothing in it
    assert _text(client, doc_id) == DIARY and len(_library(client).corpus) == most
    _parts(client, doc_id, _id(client, ann))
    # As long as the old one, it fits, though there is no room for one more beside it.
    assert _changed(client, ann, doc_id, DIARY.replace("Nobody", "Nobodi"), "file")["failures"] == []
    assert _segments(client, doc_id) is None and len(_library(client).documents(_id(client, ann))) == 1


@pytest.mark.parametrize("storage", ["database", "local"])
def test_the_same_text_replaces_nothing_and_one_that_is_there_already_takes_the_place(server, storage):
    client = server(storage)
    ann = _signup(client, "admin")
    _as_text(client, ann, DIARY)
    _as_text(client, ann, CAMELS)
    diary, camels = (compute_doc_id(text, owner=_id(client, ann)) for text in (DIARY, CAMELS))
    answer = _changed(client, ann, diary, DIARY)
    assert (answer["chunks"], answer["chunks_replaced"]) == (0, 0) and _text(client, diary) == DIARY
    answer = _changed(client, ann, diary, CAMELS)
    assert answer["chunks"] == 0 and answer["chunks_replaced"] > 1
    assert _segments(client, diary) is None and _text(client, camels) == CAMELS and len(_rows()) == 1


def test_parts_of_a_changed_file_stay_where_all_their_words_do_and_go_with_it_later(client):
    ann = _again(client, "admin")
    owner = _id(client, ann)
    paragraphs = [f"Paragraph {n} says {n * n * 7919}." * 20 for n in range(60)]
    text, changed = "\n\n".join(paragraphs), "\n\n".join([*paragraphs[:30], "Something else.", *paragraphs[31:]])
    _as_text(client, ann, text)
    old = compute_doc_id(text, owner=owner)
    long = len(ink(text))
    starts = tuple(range(0, long, long // 12))
    _parts(client, old, owner, starts, used_at=int(time.time()) - 24 * HOUR)
    _a_set(owner)
    _changed(client, ann, old, changed)
    out = len(ink("".join(paragraphs[:30])))  # where the paragraph stood that is gone
    around = sources.AROUND_A_PART
    stays = [n for n, start in enumerate(starts) if start - around > out + len(ink(paragraphs[30])) or (starts[n + 1] if n + 1 < len(starts) else long) + around < out]
    [a_set, *kept] = _rows(PassagePart)
    assert sorted(part.n for part in kept) == stays and 3 < len(stays) < len(starts)
    assert all(time.time() - part.used_at < 600 for part in kept)  # there is an hour to take them over
    new = compute_doc_id(changed, owner=owner)
    _answer(client.delete(f"{API}/documents/{new}", headers=ann))
    assert [row.document for row in _rows(PassagePart)] == [a_set.document] == [""] and _rows() == []


def test_parts_go_when_a_heading_they_may_stand_under_is_gone(client):
    ann = _again(client, "admin")
    text = f"# {WHO}\n\n" + _book("Tides")
    _as_text(client, ann, text)
    old = compute_doc_id(text, owner=_id(client, ann))
    _parts(client, old, _id(client, ann), (8_000,))
    _changed(client, ann, old, text.replace(WHO, "Somebody"))
    assert _rows(PassagePart) == []


def test_a_named_index_that_holds_the_old_text_goes_with_it(server):
    client = server("local")
    admin = _signup(client, "admin")
    _as_text(client, admin, DIARY)
    made = _answer(client.post(f"{API}/indexes", headers=admin, json={"name": "mine", "index_type": "flat", "make_active": True}))
    add_again._finished(client, admin, f"{API}/jobs/{made['job_id']}")
    assert _changed(client, admin, compute_doc_id(DIARY, owner=_id(client, admin)), CAMELS)["not_cleaned"] == 0
    assert client.get(f"{API}/indexes/mine", headers=admin).status_code == 404
    assert _library(client).search("camels", k=1)[0]["text"] == CAMELS


# --------------------------------------------------------------------------- #
# Copies
# --------------------------------------------------------------------------- #


def test_copies_are_found_in_what_one_may_read_and_never_across_accounts(client):
    admin, ann, bob = _again(client, "admin"), _signup(client, "ann"), _signup(client, "bob")
    rent = "The rent is 900 euros and is due on the first day of each month, for as long as the lease runs."
    _as_text(client, bob, rent + " Bob has it too.")
    _as_text(client, ann, rent)
    _as_text(client, ann, OTTERS)

    def found(who: Headers, alike: int = 90) -> List[Tuple[str, str]]:
        answer = _answer(client.get(f"{API}/documents/copies", headers=who, params={"alike": alike}))
        assert len(answer["alike"]) == len(answer["pairs"]) and answer["left_out"] == 0
        return [(first["text"], other["text"]) for first, other in answer["pairs"]]

    assert found(ann, 80) == found(bob, 80) == []
    _as_text(client, ann, rent + " Yes.")
    _as_text(client, admin, rent)  # the admin's own, to compare with nobody else's
    assert found(ann, 80) == [(rent, rent + " Yes.")] and found(ann, 100) == []
    assert found(bob, 80) == found(admin, 80) == []
    assert client.get(f"{API}/documents/copies", headers=ann, params={"alike": 70}).status_code == 422
    assert client.get(f"{API}/documents/copies").status_code == 401


class _OneSecond:
    """The module ``time`` for the library: all files are added in the same second."""

    def time(self) -> int:
        return 1_790_000_000

    def __getattr__(self, name: str) -> Any:
        return getattr(time, name)


@pytest.mark.parametrize("storage", ["database", "local"])
def test_copies_go_by_the_place_of_their_files_also_where_all_were_added_in_one_second(server, storage, monkeypatch):
    """The id of a file comes from its text and its owner, so it is another one for each account. Between files of one second it
    said which came first: a file added later could stand for the others, and two that say just the same were no pair then."""
    monkeypatch.setattr(rag_pipeline, "time", _OneSecond())
    client = server(storage)
    admin = _signup(client, "admin")  # who reads their own files and those without an owner
    rent = "The rent is due on the first day of each month, for as long as the lease runs."
    heat = "The heating is on from October to April, and the tenant pays for what it takes."
    hers, shared = (lambda text: compute_doc_id(text, owner=_id(client, admin))), compute_doc_id
    words = (f"{rent} {''.join('abcdefghij'[int(digit)] for digit in str(n))}." for n in count())
    longer = next(text for text in words if hers(text) < min(hers(rent), shared(rent)))  # added later, with an id before theirs
    for text in (rent, longer, heat):
        _as_text(client, admin, text)
    for text in (heat, rent):
        _without_an_owner(client, text)

    def found(client: TestClient) -> List[Tuple[str, str]]:
        answer = _answer(client.get(f"{API}/documents/copies", headers=admin, params={"alike": 80}))
        assert answer["alike"][:2] == [1, 1] and 0.8 < answer["alike"][2] < 1
        return [(first["doc_id"], other["doc_id"]) for first, other in answer["pairs"]]

    in_order = [(hers(rent), shared(rent)), (hers(heat), shared(heat)), (hers(rent), hers(longer))]
    assert found(client) == in_order
    assert found(server(storage)) == in_order  # after a restart, or on another server


def test_an_answer_with_copies_is_bounded(client, monkeypatch):
    import src.api.routes.copies as route

    monkeypatch.setattr(route, "PAIRS", 2)
    monkeypatch.setattr(route, "TEXT_CHARS", 10)
    ann = _again(client, "admin")
    for n in range(5):
        _answer(client.post(f"{API}/ingest/text", headers=ann, json={"documents": [f"{CAMELS}{' ' * n}\n\n" + "." * n]}))
    answer = _answer(client.get(f"{API}/documents/copies", headers=ann))
    assert len(answer["pairs"]) == 2 and answer["left_out"] == 2 and all(len(one["text"]) <= 10 for pair in answer["pairs"] for one in pair)


def test_as_many_rows_as_files(client):
    """Whatever was done above in one go: each file has one text, and nothing else is there."""
    ann = _again(client, "admin")
    texts = [CAMELS, OTTERS, CAMELS, DIARY]
    _answer(client.post(f"{API}/ingest/text", headers=ann, json={"documents": texts}))
    with session_scope() as db:
        assert db.scalar(select(func.count()).select_from(SourceText)) == 3
    assert {row.document for row in _rows()} == {keeping.stand_in(compute_doc_id(text, owner=_id(client, ann))) for text in texts}
