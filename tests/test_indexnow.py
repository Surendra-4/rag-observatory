"""The script never meets the real endpoint here: a server on this machine stands in for it and for the site."""

import importlib.util
import json
import re
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("indexnow", ROOT / "scripts" / "indexnow.py")
assert spec and spec.loader
indexnow = importlib.util.module_from_spec(spec)
spec.loader.exec_module(indexnow)
KEY = indexnow.public_key()


class StandIn:
    """``pages`` is what the site shows, ``answer`` what the search engines say, ``told`` what they were sent."""

    def __init__(self):
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def reply(self, status, body=b""):
                self.send_response(status)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                page = outer.pages.get(self.path)
                self.reply(404 if page is None else 200, (page or "").encode())

            def do_POST(self):
                body = self.rfile.read(int(self.headers["Content-Length"]))
                outer.told.append((self.path, self.headers["Content-Type"], json.loads(body)))
                self.reply(outer.answer)

            def log_message(self, *_):
                pass

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.host = f"127.0.0.1:{self.server.server_port}"
        self.site = f"http://{self.host}"
        self.answer, self.told, self.pages = 202, [], {f"/{KEY}.txt": KEY}
        self.list("/", "/learn")
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def list(self, *paths, site=None):
        entries = "".join(f"<url><loc>{site or self.site}{path}</loc></url>" for path in paths)
        self.pages["/sitemap.xml"] = f'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{entries}</urlset>'


@pytest.fixture
def world(monkeypatch):
    stand_in = StandIn()
    monkeypatch.setattr(indexnow, "ENDPOINT", f"{stand_in.site}/indexnow")
    yield stand_in
    stand_in.server.shutdown()
    stand_in.server.server_close()


def test_the_key_is_as_the_protocol_wants_it():
    assert re.fullmatch(r"[A-Za-z0-9-]{8,128}", KEY)


def test_the_site_is_the_one_that_the_pages_name():
    assert indexnow.address() == "https://ragobservatory.com"


def test_sends_every_page_of_the_sitemap_or_those_that_are_named(world, capsys):
    indexnow.main(["--site", world.site, "--send"])
    indexnow.main(["--site", f"{world.site}/", "--send", "/learn"])
    whole = {"host": world.host, "key": KEY, "urlList": [f"{world.site}/", f"{world.site}/learn"]}
    assert world.told == [("/indexnow", "application/json; charset=utf-8", body) for body in (whole, {**whole, "urlList": [f"{world.site}/learn"]})]
    assert "The answer was 202." in capsys.readouterr().out


def test_sends_nothing_unless_told_to(world, capsys):
    indexnow.main(["--site", world.site])
    assert world.told == []
    assert f"{world.site}/learn\nNothing was sent." in capsys.readouterr().out


def test_names_no_page_that_is_not_there_to_be_found_and_none_of_another_site(world):
    with pytest.raises(SystemExit, match="Not a page in the sitemap.*/files"):
        indexnow.main(["--site", world.site, "--send", "/files"])
    world.list("/learn", site="https://other.example")
    with pytest.raises(SystemExit, match="Not a page in the sitemap"):
        indexnow.main(["--site", world.site, "--send"])
    assert world.told == []


@pytest.mark.parametrize("answer", [400, 403, 422, 429, 503])
def test_a_refusal_is_a_line_in_the_log_and_no_error(world, capsys, answer):
    world.answer = answer
    indexnow.main(["--site", world.site, "--send"])
    assert re.search(rf"were not told: .*{answer}", capsys.readouterr().out)


def test_so_is_a_site_that_cannot_be_read(world, capsys):
    del world.pages["/sitemap.xml"]
    indexnow.main(["--site", world.site, "--send"])
    assert world.told == [] and "were not told" in capsys.readouterr().out
