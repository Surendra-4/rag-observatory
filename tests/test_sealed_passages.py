"""Stored passages encrypted in the database (``RAG_DATABASE__ENCRYPT_PASSAGES``).

With the option on, a copy of the ``chunks`` table holds no readable passage,
file name, owner, vector or row id that a guess could be checked against. Plain
and encrypted rows are read side by side, and rows stored earlier are encrypted
once. A wrong or missing key, or a row changed in the database, stops the
library from being served, says why, and changes nothing. With the option off,
nothing differs from before.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import threading
import time
import uuid
from base64 import b64decode, b64encode, urlsafe_b64decode
from contextlib import contextmanager

import numpy as np
import pytest
from cryptography.exceptions import InvalidTag
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from fastapi.testclient import TestClient
from sqlalchemy import delete, event, insert, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import object_session

from src.api.app import create_app
from src.config import PROJECT_ROOT, reset_settings_cache
from src.database_store import CHANGED, NO_KEY, OTHER_KEY, SEALED, DatabaseVectorStore, _alone
from src.db.models import AppState, Base, Chunk
from src.db.session import get_engine, init_db, reset_engine, session_scope
from src.identity import compute_chunk_id, compute_doc_id, normalize_text
from src.providers import reset_secret_store
from src.rag_pipeline import LIBRARY_UNAVAILABLE
from src.sealing import OtherKey, Sealer, Unsealable
from src.state import CORPUS, bump_version

API = "/api/v1"
DIM = 8
OWNER = uuid.uuid4().hex  # an account id
TEXTS = [
    "Penguins live in Antarctica and eat krill.",
    "Пингвины живут в Антарктиде.",
    "企鹅生活在南极洲。",
    "Camels store fat in their humps.",
]
IDS = ["doc_a:0:11111111", "doc_a:1:22222222", "doc_b:0:33333333", "doc_c:0:44444444"]
METAS = [
    {"document_id": "doc_a", "document_name": "Field notes.pdf", "owner_id": OWNER, "page": 1,
     "extra": {"nested": ["ü", {"deep": None}], "ratio": 0.1, "flag": True}},
    {"document_id": "doc_a", "document_name": "Field notes.pdf", "owner_id": OWNER, "page": 2},
    {"document_id": "doc_b", "document_name": "Заметки о пингвинах.txt", "added_at": 1765000000},
    {"document_id": "doc_c", "document_name": "camels.md"},
]


def _vectors() -> np.ndarray:
    vectors = np.random.default_rng(7).standard_normal((len(TEXTS), DIM)).astype(np.float32)
    vectors /= np.linalg.norm(vectors, axis=1, keepdims=True)
    vectors[0, 0] = -0.0  # bits a careless round trip would lose
    vectors[1, 1] = np.float32(1e-45)
    return vectors


VECTORS = _vectors()
EXPECTED = [{"text": t, "chunk_id": i, "metadata": m} for t, i, m in zip(TEXTS, IDS, METAS)]
EMPTY = {"documents": [], "distances": [], "metadatas": [], "ids": []}


def _key() -> str:
    return Fernet.generate_key().decode()


@pytest.fixture
def db(database_url, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", database_url)
    monkeypatch.setenv("RAG_SECRET_KEY", _key())
    monkeypatch.delenv("RAG_DATABASE__ENCRYPT_PASSAGES", raising=False)
    reset_settings_cache()
    reset_engine()
    init_db()
    yield database_url
    reset_engine()
    reset_settings_cache()


def _encrypting(monkeypatch, on: bool) -> None:
    monkeypatch.setenv("RAG_DATABASE__ENCRYPT_PASSAGES", "true" if on else "false")
    reset_settings_cache()


def _filled(monkeypatch, *, encrypt: bool) -> DatabaseVectorStore:
    """The library of ``TEXTS``, as another instance reads it back."""
    _encrypting(monkeypatch, encrypt)
    DatabaseVectorStore().replace_documents(TEXTS, VECTORS, METAS, IDS)
    return DatabaseVectorStore()


def _raw():
    """The table as a copy of the database shows it."""
    with session_scope() as db:
        rows = db.execute(text(
            "SELECT chunk_id, text, CAST(details AS TEXT) AS details, embedding FROM chunks ORDER BY position"
        )).all()
    return [(cid, body, json.loads(details), bytes(embedding)) for cid, body, details, embedding in rows]


def _row_id(chunk_id: str) -> str:
    """What a sealed row with this id is stored under, with this server's key."""
    return Sealer(os.environ["RAG_SECRET_KEY"]).row_id(chunk_id)


def _sealed_flags():
    """Which rows are sealed: their details are the one key, holding a string."""
    return [list(d) == [SEALED] and isinstance(d[SEALED], str) for _, _, d, _ in _raw()]


def _version() -> int:
    with session_scope() as db:
        state = db.get(AppState, CORPUS)
        return state.version if state else 0


@contextmanager
def _rows_updated():
    """How many rows each UPDATE of the chunks table writes, while in use."""
    counts: list = []

    def count(conn, cursor, statement, parameters, context, executemany):
        if statement.lstrip().upper().startswith("UPDATE CHUNKS"):
            counts.append(len(parameters) if executemany else 1)

    event.listen(get_engine(), "before_cursor_execute", count)
    try:
        yield counts
    finally:
        event.remove(get_engine(), "before_cursor_execute", count)


# --------------------------------------------------------------------------- #
# The sealed format
# --------------------------------------------------------------------------- #


def test_a_sealed_value_is_bound_to_its_key_row_and_column():
    secret = _key()
    sealer = Sealer(secret)
    value = "Пингвины, ü and 企鹅".encode("utf-8")
    sealed = sealer.seal(value, "doc_a:0:1", "text")

    assert sealed[0] == 2 and len(sealed) == 1 + 4 + 12 + len(value) + 16
    assert sealer.seal(value, "doc_a:0:1", "text") != sealed  # a fresh nonce each time
    assert sealer.open(sealed, "doc_a:0:1", "text") == value
    for row, column in (("doc_a:0:2", "text"), ("doc_a:0:1", "details"), ("doc_a:0:", "1text")):
        with pytest.raises(Unsealable):
            sealer.open(sealed, row, column)
    with pytest.raises(OtherKey):
        Sealer(_key()).open(sealed, "doc_a:0:1", "text")

    # The key is HKDF-SHA256 of RAG_SECRET_KEY under a label of its own ...
    header, nonce, body = sealed[:5], sealed[5:17], sealed[17:]
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=None,
               info=b"vectorflow-rag stored passages: key").derive(secret.encode())
    assert AESGCM(key).decrypt(nonce, body, header + b"text\x00doc_a:0:1") == value
    # ... so not the key the provider-key store uses.
    with pytest.raises(InvalidTag):
        AESGCM(urlsafe_b64decode(secret)).decrypt(nonce, body, header + b"text\x00doc_a:0:1")

    # A row is stored under an HMAC of its id, keyed under a label of its own:
    # the same for the same id, unrelated to it without the key.
    row_key = HKDF(algorithm=hashes.SHA256(), length=32, salt=None,
                   info=b"vectorflow-rag stored passages: row id").derive(secret.encode())
    assert sealer.row_id("doc_a:0:1") == hmac.new(row_key, b"doc_a:0:1", hashlib.sha256).hexdigest()
    assert sealer.row_id("doc_a:0:1") == Sealer(secret).row_id("doc_a:0:1") != sealer.row_id("doc_a:0:2")
    assert sealer.row_id("doc_a:0:1") != Sealer(_key()).row_id("doc_a:0:1")


# --------------------------------------------------------------------------- #
# Round trip and what is at rest
# --------------------------------------------------------------------------- #


def test_what_goes_in_comes_out_the_same_and_searches_the_same(db, monkeypatch):
    plain = _filled(monkeypatch, encrypt=False)
    sealed = _filled(monkeypatch, encrypt=True)
    assert _sealed_flags() == [True] * 4
    assert [cid for cid, *_ in _raw()] == [_row_id(cid) for cid in IDS]  # never the real ids

    _encrypting(monkeypatch, False)  # turned off later: what was sealed still reads
    for store in (sealed, DatabaseVectorStore()):
        assert store.load_error is None and store.encrypted == "all"
        assert store.records() == EXPECTED
        assert store.get_embeddings(IDS).tobytes() == VECTORS.tobytes()  # bit for bit
        for query in (VECTORS[0], VECTORS[2] + VECTORS[3], -VECTORS[1]):
            for scope in (None, {"doc_a"}, {"doc_b", "doc_c"}, {"doc_x"}):
                assert store.search(query, n_results=3, doc_ids=scope) == plain.search(query, n_results=3, doc_ids=scope)


def test_a_copy_of_the_table_shows_no_passage_file_name_owner_or_vector(db, monkeypatch):
    _filled(monkeypatch, encrypt=True)
    rows = _raw()
    for (row, body, details, embedding), cid, passage, meta, vector in zip(rows, IDS, TEXTS, METAS, VECTORS):
        assert list(details) == [SEALED]
        stored = row + body + json.dumps(details) + json.dumps(details, ensure_ascii=False)
        clues = (passage, passage.split()[0], json.dumps(passage)[1:-1], meta["document_name"], OWNER, cid,
                 meta["document_id"], cid.rsplit(":", 1)[1])
        for clue in clues:
            assert clue not in stored, clue
        assert vector.tobytes() not in embedding and vector[2:4].tobytes() not in embedding


def test_a_copy_of_the_table_gives_nothing_to_check_a_guess_at_a_passage_against(db, monkeypatch):
    # A row id is the document's hash (its text and owner) and the passage's
    # own: with those in the clear, a short passage can be found by trying
    # every candidate, as a review of this store did.
    passage = "Door code for the flat is 4721."
    doc = compute_doc_id(passage, owner=OWNER)
    cid = compute_chunk_id(doc, 0, passage)
    _encrypting(monkeypatch, True)
    DatabaseVectorStore().add_documents(
        [passage], VECTORS[:1], [{"owner_id": OWNER, "document_id": doc, "document_name": "codes.txt", "chunk_index": 0}], [cid],
    )
    [(row, body, details, _)] = _raw()
    shown = row + body + json.dumps(details)
    for clue in (cid, doc, doc.split("_", 1)[1], cid.rsplit(":", 1)[1], hashlib.sha256(cid.encode()).hexdigest()):
        assert clue not in shown, clue

    # The review's method: read the document and passage hashes off the stored
    # id, and hash every candidate with the owner's id (in the accounts table).
    doc_part, text_part = row.split(":")[0], row.rsplit(":", 1)[-1]
    found = [
        guess for guess in (f"Door code for the flat is {n:04d}." for n in range(10000))
        if hashlib.sha256(normalize_text(guess).encode()).hexdigest()[:8] == text_part
        or compute_doc_id(guess, owner=OWNER) == doc_part
    ]
    assert found == []
    assert DatabaseVectorStore().records()[0]["chunk_id"] == cid  # the app still sees the real id


# --------------------------------------------------------------------------- #
# Plain and sealed rows side by side
# --------------------------------------------------------------------------- #


def test_plain_and_sealed_rows_are_read_together_and_the_plain_ones_sealed_once(db, monkeypatch):
    _encrypting(monkeypatch, True)
    DatabaseVectorStore().add_documents(TEXTS[:2], VECTORS[:2], METAS[:2], IDS[:2])
    _encrypting(monkeypatch, False)  # turned off: new rows are written plain
    off = DatabaseVectorStore()
    off.add_documents(TEXTS[2:], VECTORS[2:], METAS[2:], IDS[2:])
    assert _sealed_flags() == [True, True, False, False]
    assert [cid for cid, *_ in _raw()] == [_row_id(IDS[0]), _row_id(IDS[1]), IDS[2], IDS[3]]
    assert off.records() == EXPECTED and off.encrypted == "some"
    version = _version()

    _encrypting(monkeypatch, True)
    with _rows_updated() as updated:
        on = DatabaseVectorStore()
        assert sum(updated) == 2
        again = DatabaseVectorStore()  # finds nothing left to do
    assert sum(updated) == 2
    assert _sealed_flags() == [True] * 4 and [cid for cid, *_ in _raw()] == [_row_id(cid) for cid in IDS]
    for store in (on, again):
        assert store.records() == EXPECTED and store.encrypted == "all"
        assert store.get_embeddings(IDS).tobytes() == VECTORS.tobytes()
    # The ids other instances delete by changed, so they are made to read the table again, once.
    assert _version() == version + 1 == on.version == again.version


def test_two_instances_starting_together_seal_each_row_once(db, monkeypatch):
    if not db.startswith("postgresql"):
        pytest.skip("row locks: Postgres only (set RAG_TEST_DATABASE_URL); SQLite has one writer at a time")
    count = 60
    texts = [f"Passage number {i}, ü." for i in range(count)]
    ids = [f"doc_{i % 7}:{i}:{i:08x}" for i in range(count)]
    metas = [{"document_id": f"doc_{i % 7}", "page": i} for i in range(count)]
    vectors = np.random.default_rng(3).standard_normal((count, DIM)).astype(np.float32)
    _encrypting(monkeypatch, False)
    DatabaseVectorStore().add_documents(texts, vectors, metas, ids)
    version = _version()

    _encrypting(monkeypatch, True)
    # Both have read every row as plain before either seals one, and sealing
    # is slow enough that each runs into the other's locks.
    both_have_read = threading.Barrier(2, timeout=10)
    seal_stored_rows, seal = DatabaseVectorStore._seal_stored_rows, Sealer.seal

    def together(self):
        both_have_read.wait()
        return seal_stored_rows(self)

    def slowly(self, *args):
        time.sleep(0.002)
        return seal(self, *args)

    monkeypatch.setattr(DatabaseVectorStore, "_seal_stored_rows", together)
    monkeypatch.setattr(Sealer, "seal", slowly)
    started, failed = [], []

    def start():
        try:
            started.append(DatabaseVectorStore())
        except Exception as exc:  # reported below
            failed.append(exc)

    with _rows_updated() as updated:
        threads = [threading.Thread(target=start) for _ in range(2)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=60)
    assert not any(t.is_alive() for t in threads) and not failed, failed
    assert sum(updated) == count  # each row once, whichever instance sealed it
    assert _sealed_flags() == [True] * count and [cid for cid, *_ in _raw()] == [_row_id(cid) for cid in ids]
    expected = [{"text": t, "chunk_id": i, "metadata": m} for t, i, m in zip(texts, ids, metas)]
    assert DatabaseVectorStore().records() == expected
    assert _version() > version


def test_no_plain_row_can_pass_for_a_sealed_one(db, monkeypatch):
    _filled(monkeypatch, encrypt=True)
    _, looks_sealed, details, _ = _raw()[0]
    _encrypting(monkeypatch, False)
    store = DatabaseVectorStore()
    # Text that is a sealed value, and metadata carrying the sealed-row key, as a caller may send them.
    tricks = [{"document_id": "doc_x", SEALED: details[SEALED]}, {"document_id": "doc_y", SEALED: {"a": 1}, "page": 2}]
    store.add_documents([looks_sealed, "Ordinary text."], VECTORS[:2], tricks, ["doc_x:0:0", "doc_y:0:0"])
    assert [SEALED in d for _, _, d, _ in _raw()] == [True] * 4 + [False, False]  # never stored as given
    assert [cid for cid, *_ in _raw()][4:] == ["doc_x:0:0", "doc_y:0:0"]

    added = [
        {"text": looks_sealed, "chunk_id": "doc_x:0:0", "metadata": {"document_id": "doc_x"}},
        {"text": "Ordinary text.", "chunk_id": "doc_y:0:0", "metadata": {"document_id": "doc_y", "page": 2}},
    ]
    assert DatabaseVectorStore().records() == EXPECTED + added

    # Sealed too, the key is taken out first.
    _encrypting(monkeypatch, True)
    on = DatabaseVectorStore()  # seals the two plain rows
    on.add_documents(["Another."], VECTORS[2:3], [{"document_id": "doc_z", SEALED: "x"}], ["doc_z:0:0"])
    assert DatabaseVectorStore().records() == EXPECTED + added + [
        {"text": "Another.", "chunk_id": "doc_z:0:0", "metadata": {"document_id": "doc_z"}},
    ]


# Metadata as a release before this one stored it: a member's own keys as they
# came, the sealed-row key among them, next to the pipeline's stamps.
EARLIER = {
    "doc_m:0:55555555": {
        "document_id": "doc_m", "chunk_id": "doc_m:0:55555555", "chunk_index": 0, "document_name": "harmless.txt",
        "source_path": None, "page_number": None, "added_at": 1765000000, SEALED: "x",
    },
    "odd:0:0": {SEALED: 5},
    "odd:1:0": {SEALED: "AQ" + "x" * 40, "extra": 1},
}
EARLIER_TEXTS = ["Harmless looking text.", "Odd one.", "Odd two."]


@pytest.mark.parametrize("encrypting", [False, True], ids=["option off", "option on"])
def test_rows_an_earlier_release_stored_with_the_sealed_row_key_are_plain(db, monkeypatch, encrypting):
    _Before().add_documents(TEXTS[:1], VECTORS[:1], METAS[:1], IDS[:1])
    _Before().add_documents(EARLIER_TEXTS, VECTORS[1:4], list(EARLIER.values()), list(EARLIER))
    expected = EXPECTED[:1] + [
        {"text": t, "chunk_id": i, "metadata": m} for t, i, m in zip(EARLIER_TEXTS, EARLIER, EARLIER.values())
    ]

    _encrypting(monkeypatch, encrypting)
    store = DatabaseVectorStore()
    # The whole library is served, those rows as they were stored. With the
    # option on they are sealed as they are found, the stray key kept with the
    # rest of their metadata, so they still read the same.
    assert store.load_error is None and store.records() == expected
    assert _sealed_flags() == [encrypting] * 4
    assert DatabaseVectorStore().records() == expected


def test_a_plain_row_whose_sealed_twin_is_stored_is_dropped_not_sealed_again(db, monkeypatch):
    # Two instances on either side of the option added the same passage at once.
    _encrypting(monkeypatch, True)
    DatabaseVectorStore().add_documents(TEXTS[:1], VECTORS[:1], METAS[:1], IDS[:1])
    _encrypting(monkeypatch, False)
    DatabaseVectorStore().add_documents(TEXTS, VECTORS, METAS, IDS)
    assert [cid for cid, *_ in _raw()] == [_row_id(IDS[0])] + IDS

    _encrypting(monkeypatch, True)
    store = DatabaseVectorStore()
    assert store.load_error is None and store.records() == EXPECTED
    assert [cid for cid, *_ in _raw()] == [_row_id(cid) for cid in IDS] and _sealed_flags() == [True] * 4


def test_rows_are_deleted_by_their_real_ids_whether_sealed_or_plain(db, monkeypatch):
    _sealed_and_plain(monkeypatch)  # IDS[:2] sealed, IDS[2:] plain
    _encrypting(monkeypatch, False)
    off = DatabaseVectorStore()
    off.delete([IDS[0], IDS[2], "no-such-id"])
    assert off.records() == [EXPECTED[1], EXPECTED[3]]

    _encrypting(monkeypatch, True)
    on = DatabaseVectorStore()  # seals the plain one left
    _encrypting(monkeypatch, False)
    DatabaseVectorStore().add_documents(TEXTS[2:3], VECTORS[2:3], METAS[2:3], IDS[2:3])  # plain again
    on.delete([IDS[1], IDS[2]])
    assert on.records() == [EXPECTED[3]] and [cid for cid, *_ in _raw()] == [_row_id(IDS[3])]


@pytest.mark.parametrize("encrypting", [False, True], ids=["option off", "option on"])
def test_the_same_row_id_is_still_stored_once(db, monkeypatch, encrypting):
    store = _filled(monkeypatch, encrypt=encrypting)
    with pytest.raises(IntegrityError):
        store.add_documents(TEXTS[1:2], VECTORS[1:2], METAS[1:2], IDS[1:2])
    assert DatabaseVectorStore().records() == EXPECTED


# --------------------------------------------------------------------------- #
# Rows changed in the database
# --------------------------------------------------------------------------- #


def _flipped(data: bytes, at: int) -> bytes:
    changed = bytearray(data)
    changed[at] ^= 0x01
    return bytes(changed)


def _flipped_b64(value: str, at: int) -> str:
    return b64encode(_flipped(b64decode(value), at)).decode()


def _swap_texts(rows):
    rows[0].text, rows[1].text = rows[1].text, rows[0].text


def _swap_text_and_details(rows):
    rows[0].text, rows[0].details = rows[0].details[SEALED], {SEALED: rows[0].text}


def _swap_vectors(rows):
    rows[0].embedding, rows[2].embedding = rows[2].embedding, rows[0].embedding


def _flip_text(rows):
    rows[1].text = _flipped_b64(rows[1].text, at=20)


def _flip_details(rows):
    rows[2].details = {SEALED: _flipped_b64(rows[2].details[SEALED], at=-1)}


def _flip_vector(rows):
    rows[3].embedding = _flipped(rows[3].embedding, at=30)


def _flip_version(rows):
    rows[3].embedding = _flipped(rows[3].embedding, at=0)


def _cut_short(rows):
    rows[0].text = rows[0].text[:12]


def _swap_ids(rows):
    first, second, session = rows[0].chunk_id, rows[1].chunk_id, object_session(rows[0])
    for row, value in ((rows[0], "moving"), (rows[1], first), (rows[0], second)):
        row.chunk_id = value
        session.flush()  # one at a time: the column is unique


def _real_id_back(rows):
    rows[2].chunk_id = IDS[2]


@pytest.mark.parametrize("change", [
    _swap_texts, _swap_text_and_details, _swap_vectors, _flip_text, _flip_details, _flip_vector, _flip_version, _cut_short,
    _swap_ids, _real_id_back,
])
def test_a_row_changed_in_the_database_is_not_served(db, monkeypatch, change):
    _filled(monkeypatch, encrypt=True)
    with session_scope() as session:
        change(session.execute(select(Chunk).order_by(Chunk.position)).scalars().all())
    before = _raw()

    store = DatabaseVectorStore()
    assert store.load_error == CHANGED
    assert (store.ids, store.documents, store.encrypted) == ([], [], "all")
    assert store.search(VECTORS[0]) == EMPTY and store.get_embeddings(IDS[:1]) is None
    with pytest.raises(RuntimeError, match="changed or damaged"):
        store.records()
    assert _raw() == before


# --------------------------------------------------------------------------- #
# Keys
# --------------------------------------------------------------------------- #


def _sealed_and_plain(monkeypatch) -> None:
    """Two rows sealed, then two written while the option was off."""
    _encrypting(monkeypatch, True)
    DatabaseVectorStore().add_documents(TEXTS[:2], VECTORS[:2], METAS[:2], IDS[:2])
    _encrypting(monkeypatch, False)
    DatabaseVectorStore().add_documents(TEXTS[2:], VECTORS[2:], METAS[2:], IDS[2:])


@pytest.mark.parametrize("key, encrypting, problem", [
    ("another", True, OTHER_KEY),
    ("another", False, OTHER_KEY),
    ("none", False, NO_KEY),  # with the option on, the server does not start: see the next test
], ids=["another key, encrypting", "another key, not encrypting", "no key"])
def test_without_the_right_key_nothing_is_served_or_changed_and_everything_can_be_deleted(
    db, monkeypatch, key, encrypting, problem,
):
    _sealed_and_plain(monkeypatch)
    before, version = _raw(), _version()

    if key == "none":
        monkeypatch.delenv("RAG_SECRET_KEY")
    else:
        monkeypatch.setenv("RAG_SECRET_KEY", _key())
    _encrypting(monkeypatch, encrypting)
    store = DatabaseVectorStore()
    assert store.load_error == problem and store.encrypted == "some"
    assert store.ids == [] and store.search(VECTORS[0]) == EMPTY
    with pytest.raises(RuntimeError) as refused:
        store.records()
    assert str(refused.value) == problem
    assert (_raw(), _version()) == (before, version)  # not even the plain rows were sealed

    store.delete_collection()
    assert store.load_error is None and store.records() == [] and _raw() == []
    store.add_documents(TEXTS, VECTORS, METAS, IDS)
    assert DatabaseVectorStore().records() == EXPECTED


def test_encrypting_without_a_key_refuses_to_start(db, monkeypatch):
    monkeypatch.delenv("RAG_SECRET_KEY")
    _encrypting(monkeypatch, True)
    with pytest.raises(RuntimeError, match="RAG_DATABASE__ENCRYPT_PASSAGES is on, but RAG_SECRET_KEY is not set"):
        DatabaseVectorStore()


# --------------------------------------------------------------------------- #
# Off means off
# --------------------------------------------------------------------------- #


class _Before:
    """The store's reads and writes as they were before encryption existed
    (b1c4ea1), kept to show that with the option off they are the same. Reading has
    changed once since: the store asks for the note on who made the vectors as well."""

    def __init__(self) -> None:
        self.reload()

    def reload(self) -> None:
        with session_scope() as db:
            db.scalars(select(AppState).where(AppState.key.in_([CORPUS, "vectors"]))).all()
            rows = db.execute(
                select(Chunk.chunk_id, Chunk.text, Chunk.details, Chunk.embedding, Chunk.position).order_by(Chunk.position)
            ).all()
        self.ids = [r[0] for r in rows]

    def _write(self, texts, embeddings, metadatas, ids, *, replace: bool) -> None:
        vectors = np.asarray(embeddings, dtype=np.float32)
        metas = list(metadatas) if metadatas is not None else [{} for _ in texts]
        keys = list(ids) if ids is not None else [f"id_{len(self.ids) + i}" for i in range(len(texts))]
        with session_scope() as db:
            if replace:
                db.execute(delete(Chunk))
            db.execute(insert(Chunk), [
                {"chunk_id": key, "text": text, "details": meta, "embedding": vector.tobytes()}
                for key, text, meta, vector in zip(keys, texts, metas, vectors)
            ])
            bump_version(db, CORPUS)
        self.reload()

    def add_documents(self, texts, embeddings, metadatas=None, ids=None) -> None:
        self._write(texts, embeddings, metadatas, ids, replace=False)

    def replace_documents(self, texts, embeddings, metadatas=None, ids=None) -> None:
        self._write(texts, embeddings, metadatas, ids, replace=True)

    def delete(self, ids) -> None:
        keys = list(ids)
        if not keys:
            return
        with session_scope() as db:
            _alone(db)  # it takes turns with other instances since, as adding does
            db.get(AppState, CORPUS)
            for start in range(0, len(keys), 500):
                db.execute(delete(Chunk).where(Chunk.chunk_id.in_(keys[start:start + 500])))
            bump_version(db, CORPUS)
        self.reload()

    def delete_collection(self) -> None:
        with session_scope() as db:
            db.execute(delete(Chunk))
            bump_version(db, CORPUS)
        self.reload()


def _comparable(parameters):
    """Statement parameters by value: psycopg2 wraps bytes in objects that compare by identity."""
    if isinstance(parameters, dict):
        return {k: _comparable(v) for k, v in parameters.items()}
    if isinstance(parameters, (list, tuple)):
        return [_comparable(v) for v in parameters]
    return bytes(parameters.adapted) if hasattr(parameters, "adapted") else parameters


def _statements_and_rows(make):
    """Every statement a store sends, with its parameters, and the rows it leaves."""
    Base.metadata.drop_all(get_engine())
    init_db()
    sent: list = []

    def record(conn, cursor, statement, parameters, context, executemany):
        sent.append((statement, _comparable(parameters)))

    event.listen(get_engine(), "before_cursor_execute", record)
    try:
        store = make()
        store.replace_documents(TEXTS[:2], VECTORS[:2], METAS[:2], IDS[:2])
        store.add_documents(TEXTS[2:], VECTORS[2:], None, None)
        store.add_documents(["Nested ü."], VECTORS[:1], [{"a": [{"b": "企"}], "n": None}], ["doc_d:0:0"])
        make()  # another instance reads it
        store.delete([IDS[0], "no-such-id"])
        rows = _raw()
        store.delete_collection()
    finally:
        event.remove(get_engine(), "before_cursor_execute", record)
    return sent, rows


def test_with_the_option_off_the_store_sends_and_stores_exactly_what_it_did(db, monkeypatch):
    _encrypting(monkeypatch, False)  # and RAG_SECRET_KEY is set: having a key changes nothing either
    before = _statements_and_rows(_Before)
    after = _statements_and_rows(DatabaseVectorStore)
    assert after == before
    assert len(before[0]) > 10 and len(before[1]) == 4


# --------------------------------------------------------------------------- #
# Through the API: what the admin is told, and the way out
# --------------------------------------------------------------------------- #

needs_models = pytest.mark.skipif(
    not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists(),
    reason="run scripts/fetch_models.py first",
)


@pytest.fixture
def hosted(tmp_path, monkeypatch, db):
    for name, value in {
        "RAG_STORAGE": "database",
        "RAG_EMBEDDER__ENGINE": "onnx",
        "RAG_AUTH__REQUIRED": "true",
        "RAG_AUTH__JWT_SECRET": "t" * 48,
        "RAG_APP__PROJECT_ROOT": str(tmp_path / "read-only"),
        "RAG_DATABASE__ENCRYPT_PASSAGES": "true",
    }.items():
        monkeypatch.setenv(name, value)
    reset_settings_cache()
    reset_secret_store()
    clients = []

    def start() -> TestClient:
        reset_settings_cache()
        reset_secret_store()
        c = TestClient(create_app())
        c.__enter__()
        clients.append(c)
        return c

    yield start
    for c in clients:
        c.__exit__(None, None, None)
    reset_secret_store()


def _signup(client, email):
    r = client.post(f"{API}/auth/signup", json={"email": email, "password": "password1"})
    assert r.status_code == 201
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _login(client, email):
    r = client.post(f"{API}/auth/login", json={"email": email, "password": "password1"})
    assert r.status_code == 200
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _add(client, who, passage, name):
    body = {"documents": [passage], "metadatas": [{"document_name": name}], "reset": False}
    return client.post(f"{API}/ingest/text", headers=who, json=body)


def _status(client, who):
    return client.get(f"{API}/status", headers=who).json()


def _found(client, who, query):
    results = client.post(f"{API}/search", headers=who, json={"query": query, "k": 3}).json()["results"]
    return [r["text"] for r in results]


@needs_models
def test_the_admin_sees_whether_files_are_encrypted_and_is_told_when_the_key_is_wrong(hosted, monkeypatch):
    one = hosted()
    admin, ann = _signup(one, "admin@example.com"), _signup(one, "ann@example.com")
    assert _status(one, admin)["passages_encrypted"] == "all"  # nothing stored yet, and all will be
    assert _add(one, ann, TEXTS[0], "Ann's penguins").status_code == 200
    assert (_status(one, admin)["passages_encrypted"], _status(one, ann)["passages_encrypted"]) == ("all", None)
    assert _found(one, ann, "penguins") == [TEXTS[0]]
    stored = _raw()
    assert "Penguins" not in stored[0][1] and "Ann's penguins" not in json.dumps(stored[0][2])

    # The server comes back with another key: it starts, serves nothing, says why, and changes nothing.
    monkeypatch.setenv("RAG_SECRET_KEY", _key())
    two = hosted()
    admin, ann = _login(two, "admin@example.com"), _login(two, "ann@example.com")
    assert _status(two, admin)["library_problem"] == OTHER_KEY
    assert _status(two, ann)["library_problem"] == LIBRARY_UNAVAILABLE
    assert _found(two, ann, "penguins") == []
    assert _add(two, ann, TEXTS[3], "Camels").status_code == 400
    assert _raw() == stored

    # Deleting everything is the way out.
    assert two.delete(f"{API}/index?confirm=true", headers=admin).status_code == 200
    assert _status(two, admin)["library_problem"] is None and _raw() == []
    assert _add(two, ann, TEXTS[3], "Camels").status_code == 200
    assert _found(two, ann, "camels") == [TEXTS[3]]


@needs_models
def test_the_admin_sees_files_stored_before_encryption_was_on_and_a_server_without_a_key_will_not_start(
    hosted, monkeypatch,
):
    monkeypatch.setenv("RAG_DATABASE__ENCRYPT_PASSAGES", "false")
    one = hosted()
    admin, ann = _signup(one, "admin@example.com"), _signup(one, "ann@example.com")
    _add(one, ann, TEXTS[0], "Ann's penguins")
    before = _status(one, admin)
    assert before["passages_encrypted"] == "none" and before["corpus_fingerprint"]

    monkeypatch.setenv("RAG_DATABASE__ENCRYPT_PASSAGES", "true")
    two = hosted()  # seals what is there as it starts
    after = _status(two, _login(two, "admin@example.com"))
    # Made from the real row ids, so cached searches stay valid.
    assert (after["passages_encrypted"], after["corpus_fingerprint"]) == ("all", before["corpus_fingerprint"])
    assert _found(one, ann, "penguins") == _found(two, ann, "penguins") == [TEXTS[0]]

    # Adding the same file again adds nothing, and a file is deleted whole,
    # sealed or not. (Both instances run in this process and read the option
    # from one place, so it is set before each one is asked.)
    assert _add(two, ann, TEXTS[0], "Ann's penguins").json()["chunks"] == 0
    _encrypting(monkeypatch, False)
    assert _add(one, ann, TEXTS[0], "Ann's penguins").json()["chunks"] == 0
    assert _add(one, ann, TEXTS[3], "Camels").json()["chunks"] == 1
    assert _add(one, ann, TEXTS[3], "Camels").json()["chunks"] == 0
    assert _sealed_flags() == [True, False]
    for doc in one.get(f"{API}/documents", headers=ann).json()["documents"]:
        assert one.delete(f"{API}/documents/{doc['doc_id']}", headers=ann).json()["chunks_removed"] == 1
    assert _raw() == [] and _found(two, ann, "penguins") == []
    monkeypatch.setenv("RAG_DATABASE__ENCRYPT_PASSAGES", "true")

    monkeypatch.delenv("RAG_SECRET_KEY")
    with pytest.raises(RuntimeError, match="RAG_SECRET_KEY is not set"):
        hosted()
