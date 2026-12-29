"""The smoke test finds what is wrong with a site, and nothing that is not. A server on this machine stands in for the site."""

import importlib.util
import json
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent


def script(name):
    """A file of `scripts/`, which is no package."""
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / f"{name}.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module  # so that one script finds another by its name, and it is this one
    spec.loader.exec_module(module)
    return module


smoke = script("smoke")
TEXT, CSS, XML, JSON = "text/plain; charset=utf-8", "text/css; charset=utf-8", "application/xml", "application/json"


class Site:
    """``pages`` is what it shows: by its path the status, the kind and the body of an answer. ``slow`` is how many seconds one takes."""

    def __init__(self, pipelines=False):
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                outer.asked.append(self.path)
                status, kind, body = outer.pages.get(self.path, outer.pages["else"])
                time.sleep(outer.slow.get(self.path, 0))
                self.send_response(status)
                headers = outer.headers if kind.startswith("text/html") else {}
                for name, value in {"Content-Type": kind, "Content-Length": str(len(body.encode())), **headers, **outer.more.get(self.path, {})}.items():
                    self.send_header(name, value)
                self.end_headers()
                self.wfile.write(body.encode())

            def log_message(self, *_):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.server.handle_error = lambda *_: None  # whoever asked has given up: that is what a test wanted
        self.at = f"http://127.0.0.1:{self.server.server_port}"
        self.asked, self.slow, self.more, self.headers = [], {}, {}, dict(smoke.HEADERS)
        self.listed = ["/", "/learn", "/findings", "/about", "/support", "/privacy", "/learn/what-is-rag", "/learn/glossary", "/findings/a"]
        self.pages = {path: self.page() for path in [*self.listed, "/login"]}
        self.pages["/"] = self.page(head='<link rel="stylesheet" href="/_next/a.css"/><script src="/_next/a.js?v=1" async=""></script>')
        self.pages["else"] = self.page(f"<h1>{smoke.NO_PAGE}</h1>", status=404)
        self.pages["/_next/a.css"] = 200, CSS, "@font-face{src:url(/_next/font.woff2)}"
        self.pages["/_next/a.js?v=1"] = 200, "application/javascript", "1"
        self.pages["/llms.txt"] = 200, TEXT, f"# {smoke.NAME}\n\n- [Home]({self.at}/)"
        self.robots()
        self.sitemap(self.listed)
        self.server_says(pipelines)
        threading.Thread(target=self.server.serve_forever, args=(0.05,), daemon=True).start()

    def page(self, body="", head="", status=200, title=smoke.NAME):
        return status, "text/html; charset=utf-8", f"<!DOCTYPE html><html><head><title>{title}</title>{head}</head><body>{body}</body></html>"

    def robots(self, turned_away=smoke.TURNED_AWAY, welcome=("*", *smoke.WELCOME), rule="Allow: /\nDisallow: /api/"):
        groups = [f"User-Agent: {name}\n{rule}\n" for name in welcome] + [f"User-Agent: {name}\nDisallow: /\n" for name in turned_away]
        self.pages["/robots.txt"] = 200, TEXT, "\n".join([*groups, f"Sitemap: {self.at}/sitemap.xml"])

    def sitemap(self, paths, *others):
        entries = "".join(f"<url><loc>{one}</loc></url>" for one in [*(self.at + path for path in paths), *others])
        self.pages["/sitemap.xml"] = 200, XML, f'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{entries}</urlset>'

    def server_says(self, pipelines=False, **other):
        closed = 401, JSON, json.dumps({"code": "unauthorized", "message": "Authentication required"})
        self.pages["/health"] = 200, JSON, json.dumps({"status": "ok", "preview": False})
        self.pages["/api/v1/auth/providers"] = 200, JSON, json.dumps(
            {"password": True, "auth_required": True, **({"pipelines": True} if pipelines else {}), **other})
        self.pages["/api/v1/documents"] = self.pages["/api/v1/admin/overview"] = self.pages["/api/v1/admin/accounts"] = closed
        self.pages["/api/v1/pipelines"] = closed if pipelines else (404, JSON, "{}")
        for room in smoke.ROOMS:
            self.pages[room] = self.page() if pipelines else self.pages["else"]

    def look(self, **limits):
        return smoke.Look(self.at, **limits)

    def close(self):
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def site():
    stand_in = Site()
    yield stand_in
    stand_in.close()


def wrong(look):
    return [f"{line.what}: {line.got}" for line in look.wrong]


# ---- What it holds the site to is what the code of the site says ---- #


def source(path):
    return (ROOT / "frontend" / path).read_text(encoding="utf-8")


def test_the_address_the_name_and_the_page_for_no_page_are_those_of_the_code():
    assert smoke.ADDRESS == script("indexnow").address()
    assert f'SITE_NAME = "{smoke.NAME}"' in source("src/lib/site.ts")
    assert f'title="{smoke.NO_PAGE}"' in source("src/app/not-found.tsx")


def test_so_are_the_crawlers_that_are_turned_away_and_those_that_are_not():
    robots = source("src/app/robots.ts")

    def listed(name):
        return re.findall(r'"([\w-]+)"', re.sub(r"//.*", "", robots.split(f"const {name} = [")[1].split("]")[0]))

    assert tuple(listed("TRAINING")) == smoke.TURNED_AWAY
    assert tuple(listed("WELCOME")) == smoke.WELCOME


def test_so_are_the_headers_and_the_rooms():
    config = source("next.config.ts")
    assert [name for name, value in smoke.HEADERS.items() if f'{{ key: "{name}", value: "{value}" }}' not in config] == []
    assert f"[{', '.join(json.dumps(room) for room in smoke.ROOMS)}]" in config


# ---- A site as it should be ---- #


@pytest.mark.parametrize("pipelines", [False, True])
def test_all_is_well_with_the_rooms_and_without_them(pipelines):
    site = Site(pipelines)
    look = site.look().whole()
    site.close()
    assert wrong(look) == []
    assert {"/", "/login", "/learn/what-is-rag", "/support", "/_next/a.js?v=1", "/health", *smoke.ROOMS} <= set(site.asked)
    assert len(site.asked) == len(set(site.asked))  # nothing twice


def test_the_light_look_leaves_the_server_asleep_unless_told_to_ask_it(site):
    assert wrong(site.look().light(server=False)) == []
    assert site.asked == ["/", "/login"]
    assert wrong(site.look().light(server=True)) == []
    assert "/health" in site.asked


def test_a_site_without_a_support_page_is_none_the_worse(site):
    site.sitemap([path for path in site.listed if path != "/support"])
    del site.pages["/support"]
    assert wrong(site.look().whole()) == []


def test_a_copy_may_speak_of_itself_by_another_address(site):
    named = "https://example.org"
    for path in ("/sitemap.xml", "/robots.txt", "/llms.txt"):
        status, kind, body = site.pages[path]
        site.pages[path] = status, kind, body.replace(site.at, named)
    site.pages["/health"] = 200, JSON, json.dumps({"status": "ok", "preview": True})  # a preview may say so
    assert wrong(site.look(named=named).whole()) == []


@pytest.mark.parametrize("html", [
    '<link rel="canonical" href="https://other.example/"/><link rel="alternate" type="text/markdown" href="https://other.example/"/>',
    '<a href="https://other.example/">a link that a person has to press</a>',
    '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="/><img src="/own.png" srcset="/own.png 1x, /own2.png 2x"/>',
    '<script>const an_address = "https://other.example/x.js"</script>',
])
def test_what_no_browser_asks_by_itself_is_no_other_host(site, html):
    site.pages["/about"] = site.page(html)
    assert wrong(site.look().whole()) == []


# ---- What can be wrong ---- #


def failing(name, change, *found):
    return pytest.param(change, found, id=name)


def shows(path, status=200, kind="text/html; charset=utf-8", body=None, **page):
    return lambda site: site.pages.__setitem__(path, (status, kind, body) if body is not None else site.page(status=status, **page))


@pytest.mark.parametrize("change, found", [
    failing("a page that fails", shows("/about", 500), "/about: 500"),
    failing("a page that is gone", shows("/login", 404), "/login: 404"),
    failing("a page that sends people elsewhere", shows("/", 307), "/: 307"),
    failing("the page of something else", shows("/privacy", title="Domain for sale"), "/privacy: title: 'Domain for sale'"),
    failing("a page as a download", shows("/about", kind="application/octet-stream", body="x"), "/about: kind: application/octet-stream"),
    failing("a header that is missing", lambda site: site.headers.pop("X-Frame-Options"), "/: headers", "/no-such-page-smoke-test: headers"),
    failing("a header that says something else", lambda site: site.more.update({"/about": {"Referrer-Policy": "unsafe-url"}}), "/about: headers"),
    failing("a program that is gone", lambda site: site.pages.pop("/_next/a.js?v=1"), "/: its scripts and styles: /_next/a.js?v=1: 404"),
    failing("a style that asks another host", shows("/_next/a.css", kind=CSS, body='@import "//fonts.example/a.css";'), "/_next/a.css: other hosts: fonts.example"),
    failing("a crawler for training that is let in", lambda site: site.robots(smoke.TURNED_AWAY[1:]), "/robots.txt: training: lets in GPTBot"),
    failing("a search engine that is shut out", lambda site: site.robots((*smoke.TURNED_AWAY, "Bingbot"), ("*",)), "/robots.txt: search: shuts out Bingbot"),
    failing("the API open to crawlers", lambda site: site.robots(rule="Allow: /"), "/robots.txt: /api/: open to Googlebot"),
    failing("a sitemap with a page of another site", lambda site: site.sitemap(site.listed, "https://other.example/x"),
            "/sitemap.xml: addresses: elsewhere: https://other.example/x"),
    failing("a sitemap that cannot be read", shows("/sitemap.xml", kind=XML, body="<urlset>"), "/sitemap.xml: form"),
    failing("a sitemap with a page that is not there", lambda site: site.pages.pop("/findings/a"), "/findings/a: 404"),
    failing("a course without chapters", lambda site: site.sitemap(["/", "/learn"]), "the course: 0 chapters"),
    failing("an llms.txt of something else", shows("/llms.txt", kind=TEXT, body="# Another site"), "/llms.txt: text"),
    failing("a page at every address", shows("else"), "/no-such-page-smoke-test: 200"),
    failing("the host's page for no page", shows("else", 404, body=f"<title>{smoke.NAME}</title>NOT_FOUND"), "/no-such-page-smoke-test: text"),
    failing("a server that does not start", shows("/health", 500, JSON, "{}"), "/health: 500"),
    failing("a live site that takes itself for a preview", shows("/health", kind=JSON, body='{"status": "ok", "preview": true}'), "/health: preview: True"),
    failing("the page of the host in place of the API", shows("/health", body="<html>"), "/health: kind: text/html"),
    failing("a server that asks nobody to sign in", lambda site: site.server_says(auth_required=False), "/api/v1/auth/providers: sign-in"),
    failing("files without a sign-in", shows("/api/v1/documents", kind=JSON, body="[]"), "/api/v1/documents: 200"),
    failing("the admin's numbers without a sign-in", shows("/api/v1/admin/overview", kind=JSON, body="{}"), "/api/v1/admin/overview: 200"),
    failing("the accounts without a sign-in", shows("/api/v1/admin/accounts", kind=JSON, body='{"accounts": []}'), "/api/v1/admin/accounts: 200"),
    failing("the accounts not there", shows("/api/v1/admin/accounts", 404, JSON, "{}"), "/api/v1/admin/accounts: 404"),
    failing("a sign-in check that breaks", shows("/api/v1/documents", 500, JSON, "{}"), "/api/v1/documents: 500"),
    failing("the rooms in the site and not in the server", lambda site: site.pages.update({"/build": site.page()}), "/build: 200"),
])
def test_finds(site, change, found):
    change(site)
    said = wrong(site.look().whole())
    assert [one for one in found if not any(line.startswith(one) for line in said)] == [], said


def test_finds_the_rooms_in_the_server_and_not_in_the_site():
    site = Site(pipelines=True)
    for room in smoke.ROOMS:
        site.pages[room] = site.pages["else"]
    look = site.look().whole()
    site.close()
    assert [line.split(",")[0] for line in wrong(look)] == ["/build: 404", "/evaluate: 404", "/p: 404"]


@pytest.mark.parametrize("html", [
    '<script src="https://cdn.example/a.js"></script>',
    '<script src="//cdn.example/a.js"></script>',
    '<link rel="stylesheet" href="https://cdn.example/a.css"/>',
    '<link rel="preconnect" href="https://cdn.example"/>',
    '<link rel="alternate stylesheet" href="https://cdn.example/a.css"/>',
    '<link rel="shortcut icon" href="https://cdn.example/a.ico"/>',
    '<img src="https://cdn.example/a.png"/>',
    '<img src="/a.png" srcset="/a.png 1x, https://cdn.example/a.png 2x"/>',
    '<iframe src="https://cdn.example/"></iframe>',
    '<video poster="https://cdn.example/a.png"></video>',
    '<object data="https://cdn.example/a.svg"></object>',
    '<svg><use href="https://cdn.example/a.svg#x"/></svg>',
    '<p style="background: url(\'https://cdn.example/a.png\')">x</p>',
    '<style>@import url(https://cdn.example/a.css);</style>',
])
def test_finds_a_page_that_asks_another_host(site, html):
    site.pages["/about"] = site.page(html)
    assert wrong(site.look().whole()) == ["/about: other hosts: cdn.example"]


def test_finds_a_slow_answer_and_gives_up_on_one_that_takes_too_long(site):
    # Far apart, for a machine that has much else to do.
    site.slow = {"/about": 2.0}
    assert [line.split(": 2.")[0] for line in wrong(site.look(page_s=1.5).whole())] == ["/about: time"]
    site.slow = {"/about": 3.0}
    assert [line.split(",")[0] for line in wrong(site.look(give_up_s=1.5).whole())] == ["/about: no answer (timed out)"]


# ---- Trying again, and whose fault it is ---- #


def nobody():
    """An address at which nobody is."""
    server = ThreadingHTTPServer(("127.0.0.1", 0), BaseHTTPRequestHandler)
    server.server_close()
    return f"http://127.0.0.1:{server.server_port}"


def test_what_is_well_again_at_the_second_look_is_no_news(site, capsys):
    looks = []

    def look():
        looks.append(site.look())
        site.pages["/about"] = site.page(status=500 if len(looks) == 1 else 200)
        return looks[-1].whole()

    assert smoke.look_at(look, 3, 0.0)[0] == smoke.GOOD
    assert len(looks) == 2
    assert "Look 1 of 3: 1 wrong, the first /about (500" in capsys.readouterr().out


def test_no_answer_is_the_sites_fault_if_others_answer_and_else_this_machines(site, monkeypatch):
    gone = nobody()
    monkeypatch.setattr(smoke, "ELSEWHERE", (nobody(), site.at))
    verdict, look = smoke.look_at(lambda: smoke.Look(gone).whole(), 2, 0.0)
    assert verdict == smoke.WRONG
    assert len(look.answers) == smoke.ENOUGH_SILENCE  # and not a quarter of an hour of the same
    monkeypatch.setattr(smoke, "ELSEWHERE", (nobody(), nobody()))
    assert smoke.look_at(lambda: smoke.Look(gone).whole(), 1, 0.0)[0] == smoke.UNKNOWN


def test_a_refusal_is_an_answer(site, monkeypatch):
    monkeypatch.setattr(smoke, "ELSEWHERE", (nobody(), nobody()))
    site.pages = dict.fromkeys([*site.pages], site.page(status=503))
    assert smoke.look_at(lambda: site.look().light(server=False), 1, 0.0)[0] == smoke.WRONG


def test_the_command_says_it_all_and_ends_with_it(site, capsys, monkeypatch, tmp_path):
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(tmp_path / "summary.md"))
    assert smoke.main([site.at]) == smoke.GOOD
    assert re.search(r"\d+ checks, 0 wrong\. \d+ requests; the slowest: ", capsys.readouterr().out)
    site.pages["/about"] = site.page('<img src="https://cdn.example|x/"/>')
    assert smoke.main([site.at]) == smoke.WRONG
    assert "WRONG  /about: other hosts: cdn.example|x. Expected: none" in capsys.readouterr().out
    assert "| **wrong** | `/about: other hosts` | cdn.example x | none: a page asks its own site only |" in (tmp_path / "summary.md").read_text()
