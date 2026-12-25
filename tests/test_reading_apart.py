"""A file is read in a process of its own, so that a bad one cannot stop the server (src/loaders/apart.py)."""

from __future__ import annotations

import errno
import json
import logging
import os
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any, Dict, Iterator

import pytest
from fastapi.testclient import TestClient

from src.api.app import create_app
from src.config import get_settings, reset_settings_cache
from src.db.session import reset_engine
from src.loaders import apart, default_registry
from src.loaders.base import MOST_TEXT, TOO_MUCH_MEMORY, TOOK_TOO_LONG, Allowance, BaseLoader, LoaderError
from src.loaders.registry import LoaderRegistry
from src.rag_pipeline import RAGPipeline
from tests import loaders_that_misbehave as odd
from tests.test_loaders_formats import _make_docx, _make_pdf, _make_sqlite, _make_xlsx, _write_text

API = "/api/v1"
MINE = "-".join(["made", "up", "word"])


@pytest.fixture(autouse=True)
def fresh(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """No process has been tried yet."""
    monkeypatch.setattr(apart, "_state", apart._State())
    reset_settings_cache()
    yield
    reset_settings_cache()


@pytest.fixture
def settings(monkeypatch: pytest.MonkeyPatch) -> Any:
    def _set(**values: Any) -> None:
        for name, value in values.items():
            monkeypatch.setenv(f"RAG_INGESTION__{name}", str(value))
        reset_settings_cache()

    return _set


@pytest.fixture
def file(tmp_path: Path) -> Path:
    return _write_text(tmp_path / "Ann's file.odd", "x")


def _files(folder: Path) -> Dict[str, Path]:
    return {
        "json": _write_text(folder / "é.json", json.dumps({"b": "\ud83d", "a": [1, "é"]})),
        "csv": _write_text(folder / "a.csv", "name;said\nAnn;hello, you\n"),
        "xlsx": _make_xlsx(folder / "a.xlsx", {"One": [["a", 1], [None, 2.5]], "Two": [["é"]]}),
        "sqlite": _make_sqlite(folder / "a.db", {"birds": [("puffin", "auk")]}),
        "pdf": _make_pdf(folder / "a.pdf", ["Page one", "Page two"]),
        "docx": _make_docx(folder / "a.docx", ["First", "Second é"]),
    }


@pytest.mark.parametrize("kind", ["json", "csv", "xlsx", "sqlite", "pdf", "docx"])
def test_every_kind_is_read_the_same_apart_as_here(tmp_path, kind):
    path = _files(tmp_path)[kind]
    loader = default_registry("eng").find(path)
    assert loader.name == kind and loader.apart
    assert loader.load(path) == loader.read(path, Allowance())
    assert apart._state.tried and apart._state.problem is None  # it was another process


@pytest.mark.parametrize("loader, given, told", [
    (odd.Endless(), {"READ_SECONDS": 1}, TOOK_TOO_LONG),
    (odd.Greedy(), {"READ_MEMORY_MB": 200}, TOO_MUCH_MEMORY),
    (odd.GreedyInside(), {"READ_MEMORY_MB": 200}, TOO_MUCH_MEMORY),
    (odd.Crashing(), {}, apart.BROKE_OFF),
    (odd.Failing(), {}, "it is odd"),
], ids=lambda value: value.name if isinstance(value, BaseLoader) else "")
def test_a_file_that_is_given_up_on(settings, file, loader, given, told):
    settings(**given)
    started = time.monotonic()
    with pytest.raises(LoaderError) as info:
        loader.load(file)
    assert told in str(info.value) and time.monotonic() - started < 20
    assert apart._state.problem is None  # that was the file, and not the server


@pytest.mark.skipif(sys.platform == "win32", reason="processes are listed another way")
def test_nothing_is_left_running(settings, file):
    settings(READ_SECONDS=0.5)
    started = []
    begin = subprocess.Popen

    class Popen(begin):  # type: ignore[misc, valid-type]
        def __init__(self, *args: Any, **kwargs: Any):
            super().__init__(*args, **kwargs)
            started.append(self)

    subprocess.Popen, kept = Popen, begin  # type: ignore[misc]
    try:
        with pytest.raises(LoaderError):
            odd.Endless().load(file)
    finally:
        subprocess.Popen = kept  # type: ignore[misc]
    [process] = started
    assert process.returncode is not None
    with pytest.raises(ProcessLookupError):
        os.killpg(process.pid, 0)


def test_the_process_knows_nothing_of_the_server(monkeypatch, file, caplog, capfd):
    monkeypatch.setenv("RAG_SECRET_KEY", "k" * 44)
    monkeypatch.setenv("SOME_API_KEY", "quince")
    caplog.set_level(logging.INFO)
    said = json.loads(odd.Chatty().load(file).pages[0].text)
    assert said["process"] != os.getpid() and said["chars"] == MOST_TEXT
    assert "PATH" in said["environment"]
    assert not [name for name in said["environment"] if name.startswith(("RAG_", "SOME_", "DATABASE"))]
    # Each file waits for what is imported: not the settings, nor what they need.
    assert not {"src.config", "pydantic", "sqlalchemy", "numpy", "pypdf"} & set(said["modules"])
    # What it logged is in the log, and what its libraries say of the file is nowhere.
    assert [r.getMessage() for r in caplog.records if r.name == "src.loaders.chatty"] == ["logged by ours"]
    out, err = capfd.readouterr()
    assert "quince" not in caplog.text + out + err and "written" not in out


def _cannot(monkeypatch: pytest.MonkeyPatch, how: str) -> None:
    if how == "refused":
        def refuse(*args: Any, **kwargs: Any) -> None:
            raise PermissionError(1, "Operation not permitted")

        monkeypatch.setattr(apart.subprocess, "Popen", refuse)
    elif how == "no python":
        monkeypatch.setattr(sys, "executable", "")
    elif how == "another program":
        monkeypatch.setattr(apart, "_command", lambda needs: [sys.executable, "-c", "print('hello')"])
    elif how == "one that goes on":
        monkeypatch.setattr(apart, "_command", lambda needs: [sys.executable, "-c", "import time; print('hello', flush=True); time.sleep(60)"])


@pytest.mark.parametrize("how", ["refused", "no python", "another program", "one that goes on"])
def test_where_no_process_can_be_started_files_are_read_all_the_same(monkeypatch, tmp_path, caplog, how):
    _cannot(monkeypatch, how)
    files = _files(tmp_path)
    for path in (files["csv"], files["json"], files["pdf"]):
        loader = default_registry("eng").find(path)
        assert loader.load(path) == loader.read(path, Allowance())
    said = [r for r in caplog.records if "No separate process could be started" in r.getMessage()]
    assert len(said) == 1 and "Ann" not in caplog.text
    assert apart.how_files_are_read() == "together"


def _read_by(file: Path) -> int:
    """The process that reads the next file, whoever sends it."""
    return json.loads(odd.Chatty().load(file).pages[0].text)["process"]


def test_a_file_whose_reader_is_not_installed_fails_alone(file, caplog):
    """It was taken for a server that cannot start a process: ten minutes long everyone's files were read without limits."""
    with pytest.raises(LoaderError, match="cannot read this kind of file: a_library_that_is_not_installed, the library for it, is not"):
        odd.NotHere().load(file)
    assert _read_by(file) != os.getpid()
    assert apart.how_files_are_read() == "apart" and "No separate process" not in caplog.text


@pytest.mark.parametrize("on_import, given_up_on", [
    ("import os; os._exit(3)", True),
    ("import time; time.sleep(60)", True),
    ("raise OSError('it is broken')", False),  # the server may have it all the same, and reads such a file itself
])
def test_a_library_that_does_not_load_is_no_matter_of_other_files(monkeypatch, tmp_path, file, caplog, on_import, given_up_on):
    (tmp_path / "a_library_like_that.py").write_text(on_import, encoding="utf-8")
    monkeypatch.syspath_prepend(str(tmp_path))
    monkeypatch.setattr(apart, "START_SECONDS", 6.0)
    loader = odd.Chatty()
    loader.needs = ("a_library_like_that",)
    if given_up_on:
        with pytest.raises(LoaderError) as info:
            loader.load(file)
        assert str(info.value) == apart.NOT_NOW
    else:
        assert json.loads(loader.load(file).pages[0].text)["process"] == os.getpid()
        assert "it is broken" in caplog.text
    assert _read_by(file) != os.getpid()
    assert apart.how_files_are_read() == "apart" and "No separate process" not in caplog.text


def test_a_server_short_of_something_for_a_moment_refuses_that_file_alone(monkeypatch, file):
    begin, refusals = subprocess.Popen, [errno.EAGAIN]

    def refuse_first(*args: Any, **kwargs: Any) -> Any:
        if refusals:
            raise OSError(refusals.pop(), "for the moment")
        return begin(*args, **kwargs)

    monkeypatch.setattr(apart.subprocess, "Popen", refuse_first)
    for number in (errno.EAGAIN, errno.ENOMEM):  # the first time before any process has started here
        with pytest.raises(LoaderError, match="Try again in a minute"):
            odd.Chatty().load(file)
        assert _read_by(file) != os.getpid()
        refusals.append(number)
    # Where not one has ever started, it is not for the moment.
    refusals.extend([errno.EAGAIN] * 5)
    monkeypatch.setattr(apart, "_state", apart._State())
    assert _read_by(file) == os.getpid() and apart.how_files_are_read() == "together"


def test_a_full_disk_does_not_keep_a_process_from_starting(monkeypatch, file):
    def full(prefix: str) -> str:
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(apart, "_is_compiled", lambda library: False)
    monkeypatch.setattr(apart.tempfile, "mkdtemp", full)
    assert _read_by(file) != os.getpid()


def test_another_process_is_tried_after_a_while(monkeypatch, file):
    with monkeypatch.context() as patch:
        _cannot(patch, "refused")
        with pytest.raises(LoaderError, match="it is odd"):
            odd.Failing().load(file)
    assert json.loads(odd.Chatty().load(file).pages[0].text)["process"] == os.getpid()
    apart._state.again_at = 0.0
    assert json.loads(odd.Chatty().load(file).pages[0].text)["process"] != os.getpid()
    assert apart.how_files_are_read() == "apart"


def test_it_can_be_switched_off(settings, file):
    settings(READ_APART="false")
    assert json.loads(odd.Chatty().load(file).pages[0].text)["process"] == os.getpid()
    assert apart.how_files_are_read() == "off" and not apart._state.tried


def test_time_is_kept_here_too(settings, tmp_path):
    """As far as it can be: between two rows, not within one."""
    settings(READ_APART="false", READ_SECONDS=0.05)
    path = _write_text(tmp_path / "long.csv", "a,b,c\n" * 2_000_000)
    with pytest.raises(LoaderError, match="too long"):
        default_registry("eng").find(path).load(path)


def test_a_server_with_little_room_takes_no_text_that_could_not_fit(settings, tmp_path):
    assert apart.most_text(get_settings()) == MOST_TEXT
    settings(MAX_CHUNKS=3000)
    assert apart.most_text(get_settings()) == 15_000_000
    settings(MAX_CHUNKS=4)
    path = _write_text(tmp_path / "long.txt", "word " * 300_000)
    with pytest.raises(LoaderError, match="which is 1,000,000 characters"):
        default_registry("eng").find(path).load(path)


def test_memory_is_watched_where_the_system_does_not_keep_a_limit():
    """As on macOS and Windows. The process that starts the reader is large, as a server with its models is: the
    reader is stopped for what it takes itself, however much the one that started it holds or once held."""
    from src.loaders.child import OUT_OF_MEMORY

    large = b"x" * (600 << 20)
    # The reader stops by itself at 400 MB, so that a watcher which does not fire fails this test and does not fill the
    # machine: with a loop that had no end, two of GitHub's machines were shut down here.
    code = "from src.loaders.child import _watch_memory; _watch_memory(100 << 20); held = []\n" \
           "import time\nfor _ in range(50): held.append(b'x' * (8 << 20)); time.sleep(0.01)"
    done = subprocess.run([sys.executable, "-c", code], timeout=30, cwd=Path(__file__).parent.parent, capture_output=True)
    assert done.returncode == OUT_OF_MEMORY, done.stderr[-300:]
    assert len(large) == 600 << 20


# --------------------------------------------------------------------------- #
# On a server
# --------------------------------------------------------------------------- #


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path}/accounts.db")
    monkeypatch.setenv("RAG_AUTH__REQUIRED", "true")
    monkeypatch.setenv("RAG_AUTH__JWT_SECRET", "t" * 48)
    monkeypatch.setenv("RAG_APP__PROJECT_ROOT", str(tmp_path))
    monkeypatch.setenv("RAG_INGESTION__READ_SECONDS", "3")
    reset_settings_cache()
    reset_engine()
    app = create_app(init_pipeline=False)
    try:
        with TestClient(app) as c:
            app.state.pipeline = RAGPipeline(index_dir=str(tmp_path / "idx"))
            yield c
    finally:
        reset_engine()


def _signup(client: TestClient, email: str) -> Dict[str, str]:
    r = client.post(f"{API}/auth/signup", json={"email": email, "password": MINE})
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def test_a_file_without_an_end_is_told_of_while_others_are_answered(client, monkeypatch):
    admin = _signup(client, "admin@example.com")

    def registry(ocr_lang: Any = None) -> LoaderRegistry:
        ours = default_registry(ocr_lang)
        ours.register(odd.Endless())
        return ours

    monkeypatch.setattr("src.loaders.default_registry", registry)
    told: Dict[str, Any] = {}

    def add() -> None:
        files = [("files", ("a.odd", b"x")), ("files", ("b.csv", b"a,b\n1,2\n"))]
        told.update(client.post(f"{API}/ingest/files", headers=admin, files=files, data={"reset": "false"}).json())

    adding = threading.Thread(target=add)
    adding.start()
    slowest = 0.0
    while adding.is_alive():
        started = time.monotonic()
        assert client.get("/health").status_code == 200
        slowest = max(slowest, time.monotonic() - started)
        time.sleep(0.05)
    assert slowest < 2.0  # it was three seconds, all of them
    assert told["failures"] == [{"path": "a.odd", "reason": TOOK_TOO_LONG}]
    assert told["successes"] == ["b.csv"]


def test_one_members_picture_leaves_the_reading_of_others_alone(client, monkeypatch):
    """As on the hosted site, which has no Pillow."""
    admin, ann, bob = (_signup(client, f"{name}@example.com") for name in ("admin", "ann", "bob"))
    monkeypatch.setattr("src.loaders.image_ocr_loader.shutil.which", lambda name: "/usr/bin/tesseract")
    monkeypatch.setattr("src.loaders.image_ocr_loader.ImageOCRLoader.needs", ("a_library_that_is_not_installed",))

    def add(who: Dict[str, str], *files: Any) -> Dict[str, Any]:
        sent = [("files", file) for file in files]
        return client.post(f"{API}/ingest/files", headers=who, files=sent, data={"reset": "false"}).json()

    told = add(ann, ("photo.png", b"\x89PNG"), ("a.csv", b"a,b\n1,2\n"))
    assert told["successes"] == ["a.csv"] and told["failures"] == [{
        "path": "photo.png",
        "reason": "This server cannot read text in pictures: a_library_that_is_not_installed, a library for it, is not installed here.",
    }]
    assert client.get(f"{API}/status", headers=admin).json()["files_read"] == "apart"
    monkeypatch.setattr("src.loaders.csv_loader.CSVLoader.read", None)  # in this process
    assert add(bob, ("b.csv", b"c,d\n3,4\n"))["successes"] == ["b.csv"]


def test_the_admin_is_told_how_files_are_read(client, monkeypatch):
    admin, ann = _signup(client, "admin@example.com"), _signup(client, "ann@example.com")
    assert client.get(f"{API}/status", headers=admin).json()["files_read"] == "apart"
    _cannot(monkeypatch, "refused")
    monkeypatch.setattr(apart, "_state", apart._State())
    assert client.get(f"{API}/status", headers=admin).json()["files_read"] == "together"
    assert client.get(f"{API}/status", headers=ann).json()["files_read"] is None
