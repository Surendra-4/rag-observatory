"""Tests for ``scripts/fetch_models.py``: what it tries again, when it gives up, and what it writes.

No network and no real waiting: ``Upstream`` answers in place of huggingface.co,
and the script's clock moves only when something waits on it.
"""

from __future__ import annotations

import hashlib
import http.client
import importlib.util
import io
import urllib.error
from email.message import Message
from pathlib import Path

import pytest

# scripts/ is not a package, so the script is loaded by its path.
_spec = importlib.util.spec_from_file_location(
    "fetch_models", Path(__file__).resolve().parent.parent / "scripts" / "fetch_models.py"
)
fetch_models = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(fetch_models)

GOOD = b"the pinned bytes"
URL = "https://huggingface.co/org/model/resolve/abc123/onnx/model.onnx"
STALL = "nothing arrives until the request times out"


class Clock:
    """Stands in for the ``time`` module."""

    def __init__(self):
        self.now = 1000.0
        self.waits = []

    def monotonic(self):
        return self.now

    def sleep(self, seconds):
        self.waits.append(seconds)
        self.now += seconds


class BrokenBody(io.BytesIO):
    """An answer that starts well and fails while its body is read."""

    def __init__(self, error):
        super().__init__()
        self.error = error

    def read(self, *_):
        raise self.error


class SlowBody(io.BytesIO):
    """A healthy answer that takes its time to arrive."""

    def __init__(self, body, clock, seconds):
        super().__init__(body)
        self.clock = clock
        self.seconds = seconds

    def read(self, *_):
        self.clock.now += self.seconds
        return super().read()


class Upstream:
    """Stands in for ``urlopen``. Gives ``answers`` in turn, and the last one from then on."""

    def __init__(self, clock):
        self.clock = clock
        self.answers = [GOOD]
        self.requests = []

    def __call__(self, url, timeout):
        assert timeout > 0
        self.requests.append(url)
        answer = self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
        if answer is STALL:
            self.clock.now += timeout
            raise urllib.error.URLError(TimeoutError("timed out"))
        if isinstance(answer, Exception):
            raise answer
        return io.BytesIO(answer) if isinstance(answer, bytes) else answer


def http_error(code, **headers):
    message = Message()
    for name, value in headers.items():
        message[name.replace("_", "-")] = value
    return urllib.error.HTTPError(URL, code, http.client.responses[code], message, None)


def pinned(*names):
    """One repository in the shape of ``MODELS``, where every file should be ``GOOD``."""
    return ("org/model", "abc123", {name: hashlib.sha256(GOOD).hexdigest() for name in names})


@pytest.fixture
def clock(monkeypatch):
    clock = Clock()
    monkeypatch.setattr(fetch_models, "time", clock)
    return clock


@pytest.fixture
def upstream(clock, monkeypatch):
    upstream = Upstream(clock)
    monkeypatch.setattr(fetch_models.urllib.request, "urlopen", upstream)
    return upstream


@pytest.fixture
def model(tmp_path, monkeypatch):
    """Where the one file that the script has to fetch belongs. It is not there yet."""
    monkeypatch.setattr(fetch_models, "TARGET", tmp_path / "models")
    monkeypatch.setattr(fetch_models, "MODELS", {"embedder": pinned("onnx/model.onnx")})
    return tmp_path / "models" / "embedder" / "model.onnx"


def test_a_healthy_download_takes_one_request_per_file(upstream, clock, model, monkeypatch, capsys):
    monkeypatch.setattr(fetch_models, "MODELS", {"embedder": pinned("onnx/model.onnx", "tokenizer.json")})
    fetch_models.main()
    assert model.read_bytes() == model.with_name("tokenizer.json").read_bytes() == GOOD
    assert upstream.requests == [URL, "https://huggingface.co/org/model/resolve/abc123/tokenizer.json"]
    assert clock.waits == []
    assert capsys.readouterr().out == "models/embedder/model.onnx: 0 MB\nmodels/embedder/tokenizer.json: 0 MB\n"


@pytest.mark.parametrize("code", [408, 429, 500, 502, 503, 504])
def test_a_passing_http_error_is_tried_again(code, upstream, clock, model, capsys):
    upstream.answers = [http_error(code), GOOD]
    fetch_models.main()
    assert model.read_bytes() == GOOD
    assert upstream.requests == [URL, URL] and clock.waits == [2]
    retry, done = capsys.readouterr().out.splitlines()
    assert URL in retry and f"HTTP Error {code}" in retry
    assert done == "models/embedder/model.onnx: 0 MB"


@pytest.mark.parametrize("failure", [
    STALL,
    urllib.error.URLError(ConnectionRefusedError(111, "Connection refused")),
    http.client.RemoteDisconnected("Remote end closed connection without response"),
    http.client.BadStatusLine("garbled"),
    BrokenBody(TimeoutError("The read operation timed out")),
    BrokenBody(ConnectionResetError(104, "Connection reset by peer")),
    BrokenBody(http.client.IncompleteRead(GOOD[:5], len(GOOD) - 5)),
    b"garbled",
    GOOD[:5],
])
def test_a_failed_connection_or_body_is_tried_again(failure, upstream, clock, model):
    upstream.answers = [failure, GOOD]
    fetch_models.main()
    assert model.read_bytes() == GOOD
    assert upstream.requests == [URL, URL] and clock.waits == [2]


@pytest.mark.parametrize("failure, reason, tries", [
    (http_error(504), "HTTP Error 504: Gateway Timeout", 6),
    (b"garbled", "checksum mismatch, 7 bytes received", 6),
    (STALL, "timed out", 5),
])
def test_a_lasting_failure_ends_the_script_after_two_minutes_at_most(
    failure, reason, tries, upstream, clock, model, capsys
):
    started = clock.now
    upstream.answers = [failure]
    with pytest.raises(SystemExit) as stop:
        fetch_models.main()
    # A text as the exit code is printed to stderr, and the exit status is then 1.
    assert stop.value.code.startswith(URL) and reason in stop.value.code and f"try {tries})" in stop.value.code
    assert len(upstream.requests) == tries
    assert clock.waits == [2, 4, 8, 16, 32][:tries - 1]
    assert len(capsys.readouterr().out.splitlines()) == tries - 1  # one line per retry
    assert clock.now - started <= 120 + fetch_models.TIMEOUT  # the last try may still stall
    assert not model.exists()


@pytest.mark.parametrize("code", [400, 401, 403, 404, 410])
def test_a_permanent_http_error_is_not_tried_again(code, upstream, clock, model):
    upstream.answers = [http_error(code), GOOD]
    with pytest.raises(SystemExit) as stop:
        fetch_models.main()
    assert URL in stop.value.code and f"HTTP Error {code}" in stop.value.code and "try 1)" in stop.value.code
    assert upstream.requests == [URL] and clock.waits == []
    assert not model.exists()


def test_all_files_together_share_the_two_minutes(upstream, clock, model, monkeypatch):
    names = ["a.json", "b.json", "c.json", "d.json"]
    monkeypatch.setattr(fetch_models, "MODELS", {"embedder": pinned(*names)})
    started = clock.now
    upstream.answers = [STALL, STALL, GOOD] * len(names)
    with pytest.raises(SystemExit):
        fetch_models.main()
    assert clock.now - started <= 120 + fetch_models.TIMEOUT
    # What did arrive is kept, so the next run goes on from there.
    assert sorted(path.name for path in model.parent.iterdir()) == ["a.json", "b.json"]


def test_a_slow_download_that_works_takes_nothing_from_the_two_minutes(upstream, clock, model, monkeypatch):
    monkeypatch.setattr(fetch_models, "MODELS", {"embedder": pinned("onnx/model.onnx", "tokenizer.json")})
    hiccup = http_error(504)
    upstream.answers = [hiccup, SlowBody(GOOD, clock, 300), hiccup, hiccup, hiccup, hiccup, hiccup, GOOD]
    fetch_models.main()
    # The second file still gets every try it would get in a run that had been quick so far.
    assert clock.waits == [2] + [2, 4, 8, 16, 32]
    assert model.read_bytes() == model.with_name("tokenizer.json").read_bytes() == GOOD


@pytest.mark.parametrize("asked, wait", [
    ("7", 7),
    ("1", 2),  # never sooner than without the header
    ("3600", 30),
    ("Wed, 23 Dec 2026 07:28:00 GMT", 2),
    ("-5", 2),
])
def test_a_wait_the_server_asks_for_is_respected_within_reason(asked, wait, upstream, clock, model):
    upstream.answers = [http_error(503, Retry_After=asked), GOOD]
    fetch_models.main()
    assert model.read_bytes() == GOOD
    assert clock.waits == [wait]


def test_a_file_that_is_already_right_is_not_requested(upstream, model, capsys):
    model.parent.mkdir(parents=True)
    model.write_bytes(GOOD)
    fetch_models.main()
    assert upstream.requests == []
    assert capsys.readouterr().out == ""


def test_a_damaged_file_is_fetched_again(upstream, model):
    model.parent.mkdir(parents=True)
    model.write_bytes(GOOD[:5])
    fetch_models.main()
    assert upstream.requests == [URL]
    assert model.read_bytes() == GOOD
