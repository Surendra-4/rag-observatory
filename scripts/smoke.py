"""Look at a site that is up, from outside, and say whether it is all there. Stdlib only.

    python scripts/smoke.py                              the live site, everything
    python scripts/smoke.py --light                      only what a visitor meets first, without waking the server
    python scripts/smoke.py --light --server             that and the server
    python scripts/smoke.py http://localhost:3000        another address that serves the same site

It only reads, as a visitor without an account does. Each line says what was looked at, what came, and after how long; a line
that is wrong also says what was expected. Whether the site has the rooms for pipelines, a Support page, or how many chapters,
it finds out from what the site itself says, and then holds the site to that.

It ends with 0 if all is well, with 1 if something is wrong, and with 3 if nothing can be said of the site because this
machine reaches nobody else either. `.github/workflows/smoke.yml` runs it after a deployment, by way of scripts/watch.py.
"""

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from html.parser import HTMLParser
from typing import Callable, Dict, List, NamedTuple, Optional, Set, Tuple
from urllib.parse import urljoin, urlsplit
from xml.etree import ElementTree

# What the code of the site says, written down again so that this file works by itself. tests/test_smoke.py holds each to its source.
ADDRESS = "https://ragobservatory.com"
NAME = "The RAG Observatory"
NO_PAGE = "There is no page here"
#: next.config.ts gives these to every page.
HEADERS = {"X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin-when-cross-origin", "X-Frame-Options": "DENY"}
#: robots.ts turns these away, and names those as welcome.
TURNED_AWAY = ("GPTBot", "ClaudeBot", "Applebot-Extended", "Amazonbot", "CCBot")
WELCOME = (
    "Googlebot", "Bingbot", "Applebot", "OAI-SearchBot", "ChatGPT-User", "Claude-SearchBot", "Claude-User", "PerplexityBot",
    "Perplexity-User", "Amzn-SearchBot", "Amzn-User", "Google-Extended",
)
#: The pages that are there only on a site with pipelines.
ROOMS = ("/build", "/evaluate", "/p")

GOOD, WRONG, UNKNOWN = 0, 1, 3
#: How long an answer may take, in seconds. A page comes from the host's cache, near whoever asks. The server may have to start first.
PAGE_S, SERVER_S = 5.0, 25.0
#: After so long an answer is given up on.
GIVE_UP_S = 40.0
#: So many requests without any answer, or one look for so long, and the rest is not asked: it would take an hour to say the same.
ENOUGH_SILENCE, LOOK_S = 3, 300.0
#: Two that have nothing to do with the site, with its host or with GitHub. If neither answers, it is this machine that is cut off.
ELSEWHERE = ("https://example.com/", "https://www.wikipedia.org/")
WHO = f"Mozilla/5.0 (compatible; smoke-test; +{ADDRESS})"

#: A `<link>` of these kinds is there to be read. Every other kind a browser may fetch, or connect to, without being asked.
ONLY_NAMED = {"alternate", "author", "canonical", "describedby", "help", "license", "me", "next", "prev", "search"}
IN_CSS = re.compile(r"""url\(\s*["']?([^"')]+)|@import\s+["']([^"']+)""", re.I)
LOC = "{http://www.sitemaps.org/schemas/sitemap/0.9}loc"


class Answer(NamedTuple):
    status: int  # 0: none came
    headers: Dict[str, str]  # by their names in small letters
    body: bytes
    seconds: float
    error: str = ""

    @property
    def text(self) -> str:
        return self.body.decode("utf-8", "replace")

    @property
    def said(self) -> str:
        if not self.status:
            return f"no answer ({self.error})"
        turned_away = self.headers.get("x-vercel-mitigated")  # the host's own protection answered, and not the site
        return f"{self.status}{f' from the protection of the host ({turned_away})' if turned_away else ''}"


class _AsItComes(urllib.request.HTTPRedirectHandler):
    """A redirect is an answer like another: a page that sends its visitors elsewhere is not there."""

    def redirect_request(self, *_):  # type: ignore[no-untyped-def]
        return None


_open = urllib.request.build_opener(_AsItComes).open


def fetch(url: str, give_up_s: float = GIVE_UP_S) -> Answer:
    began = time.monotonic()

    def answer(response, status: int) -> Answer:  # type: ignore[no-untyped-def]
        body = b""
        while part := response.read1(1 << 16):
            body += part
            if time.monotonic() - began > give_up_s:  # the limit of a socket is for each part, and a slow site can send many
                raise TimeoutError("timed out")
        return Answer(status, {name.lower(): value for name, value in response.headers.items()}, body, time.monotonic() - began)

    try:
        try:
            with _open(urllib.request.Request(url, headers={"User-Agent": WHO}), timeout=give_up_s) as response:
                return answer(response, response.status)
        except urllib.error.HTTPError as refused:
            with refused:
                return answer(refused, refused.code)
    except (OSError, ValueError, urllib.error.URLError) as error:  # http.client's own errors are among them, or below
        return Answer(0, {}, b"", time.monotonic() - began, str(getattr(error, "reason", error)) or type(error).__name__)
    except Exception as error:  # a connection cut in the middle of an answer: http.client.HTTPException
        return Answer(0, {}, b"", time.monotonic() - began, type(error).__name__)


class Page(HTMLParser):
    """The title of a page, its words, and the addresses that a browser asks by itself when it shows the page."""

    def __init__(self, html: str) -> None:
        super().__init__(convert_charrefs=True)
        self.title, self.words, self._in = "", "", ""
        self.asked: List[str] = []
        self.code: List[str] = []  # its scripts and styles, which are among them
        self.feed(html)
        self.close()

    def handle_starttag(self, tag: str, attrs: List[Tuple[str, Optional[str]]]) -> None:
        self._in = tag if tag in ("title", "style", "script") else self._in
        given = {name: value or "" for name, value in attrs}
        found = [given[name] for name in ("src", "poster", *(("data",) if tag == "object" else ())) if name in given]
        kinds = set(given.get("rel", "").lower().split())
        if tag == "link" and "href" in given and not (kinds and kinds <= ONLY_NAMED):
            found.append(given["href"])
        if tag in ("image", "use"):  # inside a drawing
            found += [given[name] for name in ("href", "xlink:href") if name in given]
        for name in ("srcset", "imagesrcset"):
            found += [one.split()[0] for one in given.get(name, "").split(",") if one.strip()]
        self.asked += [*found, *in_css(given.get("style", ""))]
        if (tag == "script" and "src" in given) or (tag == "link" and "stylesheet" in kinds):
            self.code.append(given.get("src") or given.get("href", ""))

    def handle_endtag(self, tag: str) -> None:
        self._in = "" if tag == self._in else self._in

    def handle_data(self, data: str) -> None:
        if self._in == "title":
            self.title += data
        elif self._in == "style":
            self.asked += in_css(data)
        elif not self._in:
            self.words += data


def in_css(css: str) -> List[str]:
    return [one or other for one, other in IN_CSS.findall(css)]


class Line(NamedTuple):
    ok: bool
    what: str
    got: str
    expected: str = ""


class Look:
    """One look at the site at ``site``. ``named`` is the address by which it speaks of itself, which on a copy is another."""

    def __init__(self, site: str, named: str = "", page_s: float = PAGE_S, server_s: float = SERVER_S, give_up_s: float = GIVE_UP_S) -> None:
        self.site, self.named = site.rstrip("/"), (named or site).rstrip("/")
        self.page_s, self.server_s, self.give_up_s = page_s, server_s, give_up_s
        self.until = time.monotonic() + LOOK_S
        self.lines: List[Line] = []
        self.answers: Dict[str, Answer] = {}
        self.pages: Dict[str, Page] = {}

    # ---- What came of it ---- #

    @property
    def wrong(self) -> List[Line]:
        return [line for line in self.lines if not line.ok]

    @property
    def silent(self) -> bool:
        """Not one answer came, not even a refusal."""
        return bool(self.answers) and not any(answer.status for answer in self.answers.values())

    def hold(self, ok: bool, what: str, got: str, expected: str) -> bool:
        self.lines.append(Line(ok, what, got, "" if ok else expected))
        return ok

    # ---- Asking ---- #

    def ask(self, path: str) -> Answer:
        if path not in self.answers:
            if self.silent and len(self.answers) >= ENOUGH_SILENCE:
                return Answer(0, {}, b"", 0.0, f"not asked: {ENOUGH_SILENCE} before it had none")
            if time.monotonic() > self.until:
                return Answer(0, {}, b"", 0.0, f"not asked: the others have taken {LOOK_S / 60:.0f} minutes")
            self.answers[path] = fetch(self.site + path, self.give_up_s)
        return self.answers[path]

    def answers_with(self, path: str, status: int, kind: str, limit_s: float) -> Optional[Answer]:
        """The answer at ``path`` if it is ``status``, of the ``kind`` and in time, each of which is held."""
        came = self.ask(path)
        got = f"{came.said}, {len(came.body) / 1024:.0f} KB, {came.seconds * 1000:.0f} ms"
        if not self.hold(came.status == status, path, got, str(status)):
            return None
        if came.seconds > limit_s:
            self.hold(False, f"{path}: time", f"{came.seconds:.1f} s", f"at most {limit_s:g} s")
        sent_as = came.headers.get("content-type", "nothing")
        if not sent_as.startswith(kind):
            self.hold(False, f"{path}: kind", sent_as, kind)
            return None
        return came

    def page(self, path: str, status: int = 200) -> Optional[Page]:
        """A page of the site: with the site's name in its title, its headers, and nothing in it from another host."""
        came = self.answers_with(path, status, "text/html", self.page_s)
        if came is None:
            return None
        page = self.pages[path] = Page(came.text)
        if NAME not in page.title:
            self.hold(False, f"{path}: title", repr(page.title), f"one with {NAME!r}")
        self.headers(path, came)
        self.own_hosts(path, page.asked)
        return page

    def headers(self, path: str, came: Answer) -> None:
        wanted = dict(HEADERS)
        if self.site.startswith("https:"):
            wanted["Strict-Transport-Security"] = ""  # the host sets it, and how long it holds is its affair
        there = {name: came.headers.get(name.lower(), "missing").strip() for name in wanted}
        off = [name for name, value in wanted.items() if there[name] == "missing" or (value and there[name].lower() != value.lower())]
        if off:
            self.hold(False, f"{path}: headers", "; ".join(f"{name}: {there[name]}" for name in off), "; ".join(f"{name}: {wanted[name] or 'any'}" for name in off))

    def own_hosts(self, path: str, asked: List[str]) -> None:
        """The Privacy page says that a visitor's browser asks nobody but the site."""
        own = {urlsplit(self.site).netloc, urlsplit(self.named).netloc}
        hosts: Set[str] = set()
        for one in asked:
            to = urlsplit(urljoin(self.site + path, one.strip()))
            if to.scheme in ("http", "https", "ws", "wss") and to.netloc not in own:
                hosts.add(to.netloc)
        if hosts:
            self.hold(False, f"{path}: other hosts", ", ".join(sorted(hosts)), "none: a page asks its own site only")

    # ---- What there is to look at ---- #

    def first_pages(self) -> None:
        for path in ("/", "/about", "/privacy", "/login"):
            self.page(path)

    def code(self) -> None:
        """A page can come whole while the programs it names are gone, and then nothing on it works."""
        home = self.pages.get("/")
        if home is None:
            return
        paths = sorted({urlsplit(one).path + (f"?{urlsplit(one).query}" if urlsplit(one).query else "")
                        for one in home.code if urlsplit(urljoin(self.site, one)).netloc == urlsplit(self.site).netloc})
        gone = [f"{path}: {self.ask(path).said}" for path in paths if self.ask(path).status != 200]
        self.hold(bool(paths) and not gone, "/: its scripts and styles", "; ".join(gone) or f"{len(paths)} files, all there", "200 for each, and at least one")
        for path in paths:
            if self.ask(path).headers.get("content-type", "").startswith("text/css"):
                self.own_hosts(path, in_css(self.ask(path).text))

    def robots(self) -> None:
        came = self.answers_with("/robots.txt", 200, "text/plain", self.page_s)
        if came is None:
            return
        groups, sitemaps = _groups(came.text)
        let_in = [name for name in TURNED_AWAY if _may(groups, name, "/")]
        shut_out = [name for name in (*WELCOME, "anyone else") if not _may(groups, name, "/")]
        to_the_api = [name for name in (*WELCOME, "anyone else") if _may(groups, name, "/api/v1/ask")]
        self.hold(not let_in, "/robots.txt: training", f"lets in {', '.join(let_in)}" if let_in else f"{len(TURNED_AWAY)} turned away", "all of them turned away")
        self.hold(not shut_out, "/robots.txt: search", f"shuts out {', '.join(shut_out)}" if shut_out else "welcome", "all others welcome")
        self.hold(not to_the_api, "/robots.txt: /api/", f"open to {', '.join(to_the_api)}" if to_the_api else "closed", "closed to all")
        self.hold(sitemaps == [f"{self.named}/sitemap.xml"], "/robots.txt: sitemap", ", ".join(sitemaps) or "none", f"{self.named}/sitemap.xml")

    def sitemap(self) -> List[str]:
        """The paths in it."""
        came = self.answers_with("/sitemap.xml", 200, "application/xml", self.page_s)
        if came is None:
            return []
        try:
            listed = [(one.text or "").strip() for one in ElementTree.fromstring(came.body).iter(LOC)]
        except ElementTree.ParseError as error:
            self.hold(False, "/sitemap.xml: form", str(error), "XML that can be read")
            return []
        elsewhere = [one for one in listed if not one.startswith(f"{self.named}/")]
        self.hold(bool(listed) and not elsewhere, "/sitemap.xml: addresses", f"elsewhere: {', '.join(elsewhere)}" if elsewhere else f"{len(listed)}",
                  f"at least one, and all of them under {self.named}/")
        return [one[len(self.named):] for one in listed if one not in elsewhere]

    def listed_pages(self, listed: List[str]) -> None:
        """The first page of the course, one chapter, the Support page where there is one, and a few more from all over the list."""
        self.page("/learn")
        chapters = [path for path in listed if path.startswith("/learn/") and path != "/learn/glossary"]
        if self.hold(bool(chapters), "the course", f"{len(chapters)} chapters in the sitemap", "at least one"):
            self.page(chapters[0])
        self.lines.append(Line(True, "Support", "in the sitemap" if "/support" in listed else "not in the sitemap: no way to give is set"))
        if "/support" in listed:
            self.page("/support")
        more = [path for path in listed if path not in self.answers]
        for path in more[:: max(1, -(-len(more) // 5))]:
            self.page(path)

    def llms(self) -> None:
        came = self.answers_with("/llms.txt", 200, "text/plain", self.page_s)
        if came is not None:
            links = came.text.count(f"]({self.named}/")
            self.hold(came.text.startswith(f"# {NAME}\n") and links > 0, "/llms.txt: text", f"{came.text[:40]!r}…, {links} links to the site",
                      f"'# {NAME}' in its first line, and links to {self.named}/")

    def no_such_page(self) -> None:
        path = "/no-such-page-smoke-test"
        page = self.page(path, 404)
        if page is not None:
            self.hold(NO_PAGE in page.words, f"{path}: text", "the site’s own page" if NO_PAGE in page.words else "another page", f"the site’s own, with {NO_PAGE!r}")

    def server(self) -> bool:
        """Whether it has pipelines."""
        health, says = self.told("/health"), self.told("/api/v1/auth/providers")
        if health is not None:
            self.hold(health.get("status") == "ok", "/health: status", repr(health.get("status")), "'ok'")
            # A preview keeps its accounts and files apart. The live site showing that would mean everyone's are out of sight.
            if self.site == self.named:
                self.hold(health.get("preview") is False, "/health: preview", repr(health.get("preview")), "False")
        if says is not None:
            self.hold(says.get("password") is True and says.get("auth_required") is True, "/api/v1/auth/providers: sign-in",
                      f"password {says.get('password')}, required {says.get('auth_required')}", "password True, required True")
        pipelines = bool(says and says.get("pipelines") is True)
        self.closed("/api/v1/documents")
        # The admin's view of the accounts, which names people: whoever has not signed in is told so, and given none of it.
        for path in ("/api/v1/admin/overview", "/api/v1/admin/accounts"):
            self.closed(path)
        if says is not None:
            if pipelines:
                self.closed("/api/v1/pipelines")
            else:
                self.answers_with("/api/v1/pipelines", 404, "application/json", self.server_s)
        return pipelines

    def told(self, path: str) -> Optional[dict]:
        came = self.answers_with(path, 200, "application/json", self.server_s)
        if came is None:
            return None
        try:
            told = json.loads(came.body)
        except ValueError:
            told = None
        return told if self.hold(isinstance(told, dict), f"{path}: form", "read" if isinstance(told, dict) else "not a JSON object", "a JSON object") else None

    def closed(self, path: str) -> None:
        """Someone who has not signed in is told so, and gets nothing."""
        came = self.answers_with(path, 401, "application/json", self.server_s)
        if came is not None:
            self.hold(b'"unauthorized"' in came.body, f"{path}: refusal", "says so" if b'"unauthorized"' in came.body else "says something else", "the code 'unauthorized'")

    def rooms(self, pipelines: bool) -> None:
        self.lines.append(Line(True, "pipelines", "the server says it has them" if pipelines else "the server does not say it has them"))
        for path in ROOMS:
            self.page(path, 200 if pipelines else 404)

    # ---- All of it, or a little ---- #

    def whole(self) -> "Look":
        self.first_pages()
        self.code()
        self.robots()
        self.listed_pages(self.sitemap())
        self.llms()
        self.no_such_page()
        self.rooms(self.server())
        return self

    def light(self, server: bool) -> "Look":
        self.page("/")
        self.page("/login")
        if server:
            self.server()
        return self


def _groups(robots: str) -> Tuple[Dict[str, List[Tuple[bool, str]]], List[str]]:
    """What a robots.txt allows (True) and forbids (False) to whom, and the sitemaps it names."""
    groups: Dict[str, List[Tuple[bool, str]]] = {}
    names: List[str] = []
    sitemaps, naming = [], False
    for line in robots.splitlines():
        field, _, value = (part.strip() for part in line.split("#")[0].partition(":"))
        field = field.lower()
        if field == "user-agent":
            names = [*names, value.lower()] if naming else [value.lower()]
            groups.setdefault(value.lower(), [])
        elif field in ("allow", "disallow") and value:
            for name in names:
                groups[name].append((field == "allow", value))
        elif field == "sitemap":
            sitemaps.append(value)
        naming = field == "user-agent"
    return groups, sitemaps


def _may(groups: Dict[str, List[Tuple[bool, str]]], name: str, path: str) -> bool:
    """By the longest rule that fits, as RFC 9309 has it. Python's own reader goes by the first."""
    fitting = [(len(rule), allowed) for allowed, rule in groups.get(name.lower(), groups.get("*", [])) if path.startswith(rule)]
    return max(fitting)[1] if fitting else True


def look_at(look: Callable[[], Look], tries: int, wait_s: float, say: Callable[[str], None] = print) -> Tuple[int, Look]:
    """Look until all is well, ``tries`` times at most: a site that is well again half a minute later is no news."""
    for n in range(1, tries + 1):
        seen = look()
        if not seen.wrong:
            return GOOD, seen
        if n < tries:
            say(f"Look {n} of {tries}: {len(seen.wrong)} wrong, the first {seen.wrong[0].what} ({seen.wrong[0].got}). Again in {wait_s:g} seconds.")
            time.sleep(wait_s)
    if seen.silent and not any(fetch(url, 15.0).status for url in ELSEWHERE):
        return UNKNOWN, seen
    return WRONG, seen


def report(verdict: int, look: Look) -> str:
    lines = [f"{'ok   ' if line.ok else 'WRONG'}  {line.what}: {line.got}{'' if line.ok else f'. Expected: {line.expected}'}" for line in look.lines]
    return "\n".join([f"Looked at {look.site}", *lines, summary(verdict, look)])


def summary(verdict: int, look: Look) -> str:
    if verdict == UNKNOWN:
        return "Nothing can be said of the site: this machine reaches nobody else either."
    slowest = sorted(look.answers.items(), key=lambda one: -one[1].seconds)[:3]
    return (f"{len(look.lines)} checks, {len(look.wrong)} wrong. {len(look.answers)} requests; the slowest: "
            + ", ".join(f"{path} {came.seconds * 1000:.0f} ms" for path, came in slowest) + ".")


def as_markdown(verdict: int, look: Look) -> str:
    """For the page of a run on GitHub. What a site answers is not trusted to be plain text."""
    def plain(text: str) -> str:
        return re.sub(r"[|`<>\r\n]", " ", text)[:300]

    rows = "".join(f"| {'ok' if line.ok else '**wrong**'} | `{plain(line.what)}` | {plain(line.got)} | {plain(line.expected)} |\n"
                   for line in sorted(look.lines, key=lambda line: line.ok))
    return f"### {plain(look.site)}\n\n{plain(summary(verdict, look))}\n\n| | What | Came | Expected |\n|---|---|---|---|\n{rows}\n"


def note_for_the_run(markdown: str) -> None:
    """GitHub shows what is written to this file on the page of the run."""
    file = os.environ.get("GITHUB_STEP_SUMMARY")
    if file:
        with open(file, "a", encoding="utf-8") as page:
            page.write(markdown)


def main(args: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("site", nargs="?", default=ADDRESS, help="(default: %(default)s)")
    parser.add_argument("--named", help="the address the site speaks of itself by, where that is another (a copy, a site on this machine)")
    parser.add_argument("--light", action="store_true", help="the home page and the sign-in page only")
    parser.add_argument("--server", action="store_true", help="with --light: the server too")
    parser.add_argument("--tries", type=int, default=1)
    parser.add_argument("--wait", type=float, default=30.0, help="seconds between two tries (default: %(default)s)")
    asked = parser.parse_args(args)

    def look() -> Look:
        fresh = Look(asked.site, asked.named or "")
        return fresh.light(asked.server) if asked.light else fresh.whole()

    verdict, seen = look_at(look, max(1, asked.tries), asked.wait)
    print(report(verdict, seen))
    note_for_the_run(as_markdown(verdict, seen))
    return verdict


if __name__ == "__main__":
    sys.exit(main())
