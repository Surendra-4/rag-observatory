"""The mails the site sends (``src/mailing``), how they go out (``src/auth/emails.py``), and the welcome mail.

The words here are those the owner approved: a change of words is made in ``src/mailing/words.py`` and here. The names,
places and finding are made up. The mail server is the small one of ``test_reset_mail.py``: no outside network.
"""

from __future__ import annotations

import logging
import re
import socket
import time
from email import message_from_bytes, message_from_string
from html.parser import HTMLParser
from types import SimpleNamespace
from typing import Any, Dict, Iterator, List, NamedTuple, Optional, Set, Tuple
from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient

from src.api.app import create_app
from src.auth import emails, oauth
from src.auth.oauth import OAuthUser
from src.config import NewsletterSettings, get_settings, reset_settings_cache
from src.db.session import reset_engine
from src.mailing import Mail, mails
from tests import test_reset_mail as smtp

API, SITE, TOKEN, MAIL_USER, MAIL_WORD, WRONG_WORD = smtp.API, smtp.SITE, smtp.TOKEN, smtp.MAIL_USER, smtp.MAIL_WORD, smtp.WRONG_WORD
part = smtp.part
# Its fixtures, for the tests here: the mail server, the clock that only waiting moves, and what counts connections.
mail, clock, slow, allowed = smtp.mail, smtp.clock, smtp.slow, smtp.allowed

# Made-up words, put together here so no scanner takes one for a real secret.
WORD = "-".join(["made", "up", "word"])
CODE = "48152630"
NAME, COUNTRY, PLACE = "Ada", "Atlantis", "Sunken City, Atlantis 00001"
RESET = f"{SITE}/reset?token={TOKEN}"
CONFIRM = f"{SITE}/newsletter/confirm?t={TOKEN}"
READ = f"{SITE}/findings/wet-cats"
STOP = "%%STOP_PAGE%%"
FINDING: Dict[str, Any] = {
    "slug": "wet-cats",
    "title": "Do cats mind water?",
    "date": "2026-03-05",
    "verdict": "Mostly, if the water is cold.",
    "rest": "In 40 trials, warm water was accepted in 70.0% and cold water in 15.5%.",
    "figure": {
        "caption": "Cats that stayed in the water",
        "rows_are": "Water temperature, in degrees",
        "rows": [
            {"name": "10", "value": "15.5%", "share": 0.155, "marked": False},
            {"name": "35", "value": "70.0%", "share": 0.7, "marked": True},
        ],
        "source": "Made up for a test: 40 trials.",
    },
}
MAILS = ("welcome", "sign-up code", "reset link", "account", "confirmation", "issue")
#: What stands in for a value that a real site keeps to itself. Under a plain name, so that a scanner sees no literal beside one.
MADE_UP = "g" * 8


# --------------------------------------------------------------------------- #
# What each mail says: its subject, its preheader, and the words of its HTML
# part, block by block, after the letterhead. With the name, country and place above.
# --------------------------------------------------------------------------- #

LINE = f"The RAG Observatory, run from {COUNTRY}"
FOOT = f"{LINE} · Privacy"
WORDS: Dict[str, Tuple[str, str, List[str]]] = {
    "welcome": ("Welcome to the RAG Observatory", "Three things to try first.", [
        "Welcome",
        "I'm Ada. I make the RAG Observatory, a place to learn retrieval-augmented generation (RAG) by running it on your own files.",
        "Three things to try first:",
        "I", "Add a file", "PDF, Word, a table or plain text. Only you can search it.",
        "II", "Ask it a question", "The answer names the passages it used.",
        "III", "Open the steps", "See what happened between your question and the answer.",
        "Add your first file",
        "No file to hand? Try the example on the home page.",
        "Stuck? Reply to this mail.",
        NAME,
        "Sent once, because an account was made with this address.",
        FOOT,
    ]),
    "sign-up code": ("Your code for the RAG Observatory", "It works for 60 minutes.", [
        "Your code",
        "Type it on the page where you signed up.",
        CODE,
        "It works for 60 minutes.",
        "If you didn't sign up, ignore this email: without the code, no account is made. Don't give the code to anyone.",
        LINE,
    ]),
    "reset link": ("Reset your password for the RAG Observatory", "The link works once, for 60 minutes.", [
        "A new password",
        "You asked to change the password of your account at the RAG Observatory.",
        "Set a new password",
        "The link works once, for 60 minutes.",
        "Button not working? Paste this address into your browser:",
        RESET,
        "If you didn't request this, you can ignore this email.",
        FOOT,
    ]),
    "account": ("You have an account at the RAG Observatory", "Nothing was changed.", [
        "You already have an account",
        "Someone signed up for the RAG Observatory with this address. It has an account already, so nothing was changed.",
        "If it was you, sign in. If you forgot your password, you can set a new one from there.",
        "Sign in",
        "If it wasn't you, you can ignore this email.",
        FOOT,
    ]),
    "confirmation": ("Confirm your sign-up for new findings", "Nothing is sent until you press the button.", [
        "Confirm your sign-up",
        "Someone asked for new findings from the RAG Observatory at this address. If that was you, press the button.",
        "Yes, send me new findings",
        "I'll email you when I publish a finding, a few a month at most. Every email has an unsubscribe link.",
        "If it wasn't you, just ignore this. Nothing else will be sent, and the address is deleted after 7 days.",
        FOOT,
    ]),
    "issue": ("Do cats mind water?", "Mostly, if the water is cold.", [
        "Do cats mind water?",
        "5 March 2026",
        "Mostly, if the water is cold.",
        "In 40 trials, warm water was accepted in 70.0% and cold water in 15.5%.",
        "Cats that stayed in the water",
        "Water temperature, in degrees",
        "10", "15.5%", "35", "70.0%",
        "Made up for a test: 40 trials.",
        "Read the finding",
        NAME,
        "You asked for new findings from the RAG Observatory. Unsubscribe",
        f"{NAME}, The RAG Observatory, {PLACE}",
        "Privacy",
    ]),
}
# The three account mails keep the subjects they had.
TODAYS_SUBJECTS = {
    "sign-up code": "Your code for the RAG Observatory",
    "reset link": "Reset your password for the RAG Observatory",
    "account": "You have an account at the RAG Observatory",
}
# The text part of the code mail is the text the site has always sent, to the letter.
CODE_TEXT = (
    "Your code to finish signing up for the RAG Observatory:\n\n48152630\n\n"
    "Type it on the page where you signed up. It works for 60 minutes.\n\n"
    "If you didn't sign up, ignore this email: without the code, no account is made. Don't give the code to anyone.\n"
)


class _Read(HTMLParser):
    """An HTML part as a reader meets it: the words block by block, the addresses to press, and the tags. The head and
    the hidden first line are not words a reader sees."""

    BLOCKS = {"table", "tr", "td", "p", "h1", "div", "br"}

    def __init__(self, html: str) -> None:
        super().__init__(convert_charrefs=True)
        self.links: List[str] = []
        self.tags: Set[str] = set()
        self._said: List[str] = []
        self._hidden = 0
        self.feed(html)
        self.close()
        lines = (" ".join(line.split()) for line in "".join(self._said).split("\n"))
        self.blocks = [line for line in lines if any(c.isalnum() for c in line)]  # not the stars of the drawings

    def handle_starttag(self, tag: str, attrs: List[Tuple[str, Optional[str]]]) -> None:
        given = dict(attrs)
        self.tags.add(tag)
        if tag == "head" or (tag == "div" and "display:none" in (given.get("style") or "")):
            self._hidden += 1
        if tag == "a":
            self.links.append(given.get("href") or "")
        if tag in self.BLOCKS:
            self._said.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if self._hidden and tag in ("head", "div"):
            self._hidden -= 1
        if tag in self.BLOCKS:
            self._said.append("\n")

    def handle_data(self, data: str) -> None:
        if not self._hidden:
            self._said.append(data.replace("\n", " "))


def _for_others(html: str) -> str:
    """The HTML as every program but Outlook for Windows reads it: its comments are gone."""
    return re.sub(r"<!--.*?-->", "", html, flags=re.S)


def _for_word(html: str) -> str:
    """The HTML as Outlook for Windows reads it: what is not for it (``!mso``) is gone, what is for it alone is opened."""
    kept = re.sub(r"<!--\[if !mso\]><!-->.*?<!--<!\[endif\]-->", "", html, flags=re.S)
    return re.sub(r"<!--\[if mso\]>(.*?)<!\[endif\]-->", r"\1", kept, flags=re.S)


def _words(made: Mail) -> List[str]:
    """The blocks of the HTML part after the letterhead."""
    blocks = _Read(made.html).blocks
    assert blocks[0] == "The RAG Observatory"
    return blocks[1:]


def _all() -> Dict[str, Mail]:
    return dict(zip(MAILS, (
        mails.welcome(),
        mails.signup_code(CODE, 60),
        mails.password_reset(RESET, 60),
        mails.account_exists(f"{SITE}/login"),
        mails.newsletter_confirm(CONFIRM),
        mails.newsletter_issue(FINDING, READ),
    )))


@pytest.fixture
def settings(monkeypatch) -> Iterator[Any]:
    """``settings()`` sets the site's address and what else is asked: the name, the country and, as the newsletter's own
    settings would, ``newsletter``. Without that, the server has no newsletter."""

    def _set(signed_by: str = NAME, run_from: str = COUNTRY, newsletter: Optional[Dict[str, Any]] = None) -> None:
        monkeypatch.setenv("RAG_AUTH__FRONTEND_URL", SITE)
        monkeypatch.setenv("RAG_MAIL__SIGNED_BY", signed_by)
        monkeypatch.setenv("RAG_MAIL__RUN_FROM", run_from)
        reset_settings_cache()
        real = get_settings()
        given = SimpleNamespace(auth=real.auth, mail=real.mail)
        if newsletter is not None:
            given.newsletter = SimpleNamespace(**newsletter)
        monkeypatch.setattr(mails, "get_settings", lambda: given)

    yield _set
    reset_settings_cache()


# --------------------------------------------------------------------------- #
# The words and the two parts
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("name", MAILS)
def test_each_mail_says_the_approved_words_and_no_others(settings, name):
    settings(newsletter={"sent_from": PLACE})
    made = _all()[name]
    subject, preheader, words = WORDS[name]
    assert (made.subject, made.preheader) == (subject, preheader)
    assert _words(made) == words
    # The preheader is the hidden first line of the HTML.
    hidden = re.search(r'<div style="display:none[^"]*">([^&]*)&#847;', made.html.replace("&#x27;", "'"))
    assert hidden and hidden[1] == preheader


def test_the_subjects_of_the_account_mails_are_those_the_site_had(settings):
    settings()
    made = _all()
    assert {name: made[name].subject for name in TODAYS_SUBJECTS} == TODAYS_SUBJECTS


@pytest.mark.parametrize("name", MAILS)
def test_the_text_part_says_what_the_html_part_says_but_for_its_title(settings, name):
    settings(newsletter={"sent_from": PLACE})
    made = _all()[name]
    said = " ".join(made.text.split())
    title = WORDS[name][2][0]
    for block in _words(made):
        # The text has no button, so nothing about one that does not work; the code mail's text is the old one, which
        # names no country. Nor has the text a title: the subject says that (the test below).
        if block.startswith("Button not working?") or (name == "sign-up code" and block == LINE) or block == title:
            continue
        assert block.removesuffix(" · Privacy") in said
    for href in _Read(made.html).links:
        if href != f"{SITE}/":  # the name in the letterhead
            assert href in made.text


# What stands first in each text part. Some mail programs show it beside the subject, whatever the HTML hides for that.
BEGINS = {
    "welcome": "I'm Ada. I make the RAG Observatory, a place to learn retrieval-augmented generation (RAG) by running it on your own files.",
    "sign-up code": "Your code to finish signing up for the RAG Observatory:",
    "reset link": "You asked to change the password of your account at the RAG Observatory.",
    "account": "Someone signed up for the RAG Observatory with this address. It has an account already, so nothing was changed.",
    "confirmation": "Someone asked for new findings from the RAG Observatory at this address. If that was you, press the button.",
    "issue": "Mostly, if the water is cold.",
}


@pytest.mark.parametrize("name", MAILS)
def test_the_text_part_begins_with_what_an_inbox_may_show_and_never_with_its_title(settings, name):
    settings(newsletter={"sent_from": PLACE})
    made = _all()[name]
    first = " ".join(made.text.split("\n\n")[0].split())
    assert first == BEGINS[name]
    assert first != made.subject
    title = WORDS[name][2][0]
    if name != "sign-up code":  # whose text is the one the site always sent
        assert title not in made.text.splitlines()


def test_the_text_of_an_issue_begins_with_the_answer_and_is_dated_under_the_name(settings):
    settings(newsletter={"sent_from": PLACE})
    text = mails.newsletter_issue(FINDING, READ).text
    assert text.startswith("Mostly, if the water is cold.\n\nIn 40 trials, warm water was accepted in 70.0% and cold water in 15.5%.\n\n")
    assert FINDING["title"] not in text  # it is the subject
    assert f"Read the finding:\n{READ}\n\n{NAME}\n5 March 2026\n\n" in text
    # Unsigned, the day stands alone.
    settings(signed_by="", newsletter={"sent_from": PLACE})
    assert f"Read the finding:\n{READ}\n\n5 March 2026\n\n" in mails.newsletter_issue(FINDING, READ).text


def test_the_text_part_of_the_code_mail_is_the_one_the_site_always_sent(settings):
    settings()
    assert mails.signup_code(CODE, 60).text == CODE_TEXT


def test_the_code_mail_holds_nothing_to_press(settings):
    """No link and no domain: whoever gets it for another's sign-up has nothing that would finish it for them."""
    settings(newsletter={"sent_from": PLACE})
    made = mails.signup_code(CODE, 60)
    for body in (made.subject, made.preheader, made.text, made.html):
        assert "http" not in body and "href" not in body and urlsplit(SITE).hostname not in body
    seen = " ".join(_Read(made.html).blocks) + made.text
    assert re.search(r"[a-z0-9-]+\.(com|org|net|io|ai|dev|app|in)\b", seen, re.I) is None
    assert CODE not in made.subject + made.preheader  # it would show on a locked screen
    assert CODE in made.text.splitlines()  # on a line of its own
    # Two groups parted by padding, with nothing between them: what is copied is eight digits.
    assert f'<span style="padding-right:14px;">{CODE[:4]}</span><span>{CODE[4:]}</span></span>' in _for_others(made.html)
    assert CODE in _Read(made.html).blocks


@pytest.mark.parametrize("name", MAILS)
def test_a_mail_fetches_nothing_and_leads_nowhere_else(settings, name):
    settings(newsletter={"sent_from": PLACE})
    html = _all()[name].html
    for never in ("<img", "<script", "<form", "<link", "<iframe", "url(", "src=", "@import", "background="):
        assert never not in html.lower()
    for href in _Read(html).links:
        assert href == STOP or href.startswith(f"{SITE}/") and href.startswith("https://")
    for address in re.findall(r"https?://[^\s\"'<>)]+", html):
        assert urlsplit(address).hostname == urlsplit(SITE).hostname


# --------------------------------------------------------------------------- #
# Outlook for Windows (Word's engine) and Apple Mail
# --------------------------------------------------------------------------- #

#: Each mail's button: its words and where it leads. The code mail has none.
BUTTONS = {
    "welcome": ("Add your first file", f"{SITE}/files"),
    "reset link": ("Set a new password", RESET),
    "account": ("Sign in", f"{SITE}/login"),
    "confirmation": ("Yes, send me new findings", CONFIRM),
    "issue": ("Read the finding", READ),
}


@pytest.mark.parametrize("name", BUTTONS)
def test_outlook_for_windows_draws_the_button_as_a_shape_of_its_own_and_the_rest_as_a_link(settings, name):
    """Word keeps no padding on a link, so only its words could be pressed: it is given a shape that is a link all over,
    rounded as the other is. Each program sees one button."""
    settings(newsletter={"sent_from": PLACE})
    said, href = BUTTONS[name]
    html = _all()[name].html

    word, others = _for_word(html), _for_others(html)

    shape = re.findall(r"<v:roundrect [^>]*>.*?</v:roundrect>", word, flags=re.S)
    assert len(shape) == 1 and 'class="btn-a' not in word
    assert f'href="{href}"' in shape[0] and f">{said}</center>" in shape[0] and "<w:anchorlock/>" in shape[0]
    assert 'fillcolor="#D63C16"' in shape[0] and 'arcsize="12%"' in shape[0] and "height:50px" in shape[0]
    assert "v:roundrect" not in others and others.count('class="btn-a d-btn-a"') == 1
    assert f'<a class="btn-a d-btn-a" href="{href}"' in others


@pytest.mark.parametrize("name", MAILS)
def test_no_line_of_the_html_is_longer_than_a_line_of_mail_may_be(settings, name):
    settings(newsletter={"sent_from": PLACE})
    assert max(len(line) for line in _all()[name].html.split("\n")) <= 998


def test_the_shape_is_as_wide_as_its_words_in_the_wider_font_and_24_px_on_each_side(settings):
    # As wide as the same words measured in Arial Bold at 16 px (Liberation Sans Bold, the same widths), and 48 px.
    settings(newsletter={"sent_from": PLACE})
    wide = {name: int(re.search(r"width:(\d+)px;\"\s+arcsize", _all()[name].html)[1]) for name in BUTTONS}
    assert wide == {"welcome": 181, "reset link": 201, "account": 102, "confirmation": 253, "issue": 174}


@pytest.mark.parametrize("name", MAILS)
def test_outlook_for_windows_is_given_its_fonts_and_its_line_heights(settings, name):
    settings(newsletter={"sent_from": PLACE})
    word = _for_word(_all()[name].html)

    # Its own fonts: Word may set a stack whose first name it does not have in Times New Roman.
    assert "body, table, td, p, a, span, div { font-family: 'Segoe UI', Arial, sans-serif !important; }" in word
    assert "h1, .serif { font-family: Georgia, 'Times New Roman', serif !important; }" in word
    for tag, attributes in re.findall(r"<(\w+)((?:\s+[\w:-]+=\"[^\"]*\")*)\s*>", word):
        given = dict(re.findall(r"([\w:-]+)=\"([^\"]*)\"", attributes))
        style = given.get("style", "")
        if "font-family:Castoro" in style:  # every serif is found by the rule above
            assert tag == "h1" or "serif" in given.get("class", "").split(), (tag, given)
        if tag in ("td", "p", "h1") and "line-height:" in style:  # and a cell or a paragraph is as high as it is set
            assert style.index("mso-line-height-rule:exactly;") < style.index("line-height:", style.index("exactly")), style


def test_the_code_is_parted_for_outlook_for_windows_without_a_character_between(settings):
    settings()
    html = mails.signup_code(CODE, 60).html
    # Word keeps no padding on a span: a wide space after the fourth digit, which is no character.
    assert f'<span style="letter-spacing:18px;">{CODE[3]}</span>' in _for_word(html)
    for seen in (_for_word(html), _for_others(html)):
        field = re.search(r'<span class="code d-fg"[^>]*>(.*?)</td>', seen, flags=re.S)[1]
        assert re.sub(r"<[^>]+>", "", field) == CODE


def test_the_name_of_the_method_is_not_broken_at_its_hyphen_in_outlook_for_windows_either(settings):
    settings()
    html = mails.welcome().html
    assert "retrieval&#8209;augmented" in _for_word(html) and "retrieval-augmented" not in _for_word(html)
    assert '<span style="white-space:nowrap;">retrieval-augmented</span>' in _for_others(html)


@pytest.mark.parametrize("name", MAILS)
def test_what_apple_mail_takes_for_a_date_or_an_address_keeps_the_look_of_its_line(settings, name):
    settings(newsletter={"sent_from": PLACE})
    head = _all()[name].html.split("</head>")[0]
    rule = re.search(r"a\[x-apple-data-detectors\] \{([^}]*)\}", head)[1]
    for kept in ("color", "text-decoration", "font-size", "font-family", "font-weight", "line-height"):
        assert f"{kept}:" in rule
    assert max(len(sheet) for sheet in re.findall(r"<style>(.*?)</style>", head, flags=re.S)) < 16_000  # more, and Gmail drops it


def test_the_figure_marks_its_row_and_stops_at_eight(settings):
    settings()
    rows = [{"name": f"row {n}", "value": f"{n}%", "share": n / 100, "marked": n == 3} for n in range(12)]
    made = mails.newsletter_issue({**FINDING, "figure": {**FINDING["figure"], "rows": rows}}, READ)
    assert [block for block in _words(made) if block.startswith("row ")] == [f"row {n}" for n in range(8)]
    assert made.html.count('class="d-bar" ') == 1 and made.html.count('class="d-bar2"') == 7
    assert 'width="3%" height="14" bgcolor="#D63C16"' in made.html  # the accent
    assert "row 3   3%" in made.text and "row 8" not in made.text


def test_long_names_of_rows_wrap_instead_of_pushing_the_bars_away(settings):
    settings()
    short = mails.newsletter_issue(FINDING, READ).html
    long_name = {**FINDING["figure"], "rows": [{"name": "No second reading", "value": "1%", "share": 0.01}]}
    wrapped = mails.newsletter_issue({**FINDING, "figure": long_name}, READ).html
    assert "word-break:break-word" in wrapped and 'width="120"' in wrapped
    assert "word-break:break-word" not in short and 'width="120"' not in short


@pytest.mark.parametrize("figure", [None, {}, {**FINDING["figure"], "rows": []}])
def test_a_finding_without_a_figure_has_none(settings, figure):
    settings(newsletter={"sent_from": PLACE})
    made = mails.newsletter_issue({**FINDING, "figure": figure}, READ)
    assert "d-track\" bgcolor" not in made.html
    assert "Cats that stayed" not in made.html + made.text and "Made up for a test" not in made.html + made.text
    words = _words(made)
    assert words[words.index("Read the finding") - 1] == FINDING["rest"]


def test_an_issue_holds_the_place_for_each_readers_way_to_stop_it(settings):
    settings()
    made = mails.newsletter_issue(FINDING, READ)
    assert made.text.count(STOP) == 1 and made.html.count(STOP) == 1
    assert f'href="{STOP}"' in made.html and f"Unsubscribe: {STOP}" in made.text
    for other in MAILS[:-1]:
        assert STOP not in _all()[other].html + _all()[other].text


# Markup, quotes, a line break with a header after it, and the line break that is no control character.
NASTY = 'A<b>&"\'\r\nBcc: someone@elsewhere.example\u2028end'


def test_words_from_outside_can_break_neither_the_html_nor_a_header(settings):
    settings(newsletter={"sent_from": PLACE})
    clean = set()
    for made in _all().values():
        clean |= _Read(made.html).tags
    settings(signed_by=NASTY, run_from=NASTY, newsletter={"sent_from": NASTY})
    finding = {
        "title": NASTY, "verdict": NASTY, "rest": NASTY, "date": NASTY,
        "figure": {
            "caption": NASTY, "rows_are": NASTY, "source": NASTY,
            "rows": [{"name": NASTY, "value": NASTY, "share": 7, "marked": True}],
        },
    }
    link = f'{SITE}/x?a="><b>&\n'
    for made in (
        mails.welcome(), mails.signup_code('1<b>"\n2345678', 60), mails.password_reset(link, 60), mails.account_exists(link),
        mails.newsletter_confirm(link), mails.newsletter_issue(finding, link),
    ):
        assert "<b>" not in made.html and _Read(made.html).tags <= clean
        assert all(len(line.splitlines()) <= 1 for line in (made.subject, made.preheader))
        assert not any(line.startswith("Bcc:") for line in made.text.splitlines())
        sent = message_from_bytes(emails._message(MAIL_USER, "r@example.com", made.subject, made.text, html=made.html).as_bytes())
        assert sent["Bcc"] is None and sent["To"] == "r@example.com"
    assert 'width="100%" height="14"' in mails.newsletter_issue(finding, link).html  # a share over one is the whole track


@pytest.mark.parametrize("subject, headers", [
    ("Hello\nBcc: someone@elsewhere.example", None),
    ("Hello", {"List-Unsubscribe": "<x>\r\nBcc: someone@elsewhere.example"}),
])
def test_a_subject_or_header_with_a_line_break_is_never_sent(mail, caplog, subject, headers):
    server = mail()
    good = mails.welcome()
    with emails.many(deadline_seconds=20) as post:
        assert post("r@example.com", good._replace(subject=subject), headers=headers) is False
        assert post("r@example.com", good) is True
    (message,) = server.messages
    assert "elsewhere" not in message["text"]
    assert "A mail could not be sent (ValueError)" in caplog.text


# --------------------------------------------------------------------------- #
# The settings
# --------------------------------------------------------------------------- #


def test_without_a_name_nothing_is_signed(settings):
    settings(signed_by="", run_from="")
    welcome, issue = mails.welcome(), mails.newsletter_issue(FINDING, READ)
    about = "a place to learn retrieval-augmented generation (RAG) by running it on your own files."
    assert _words(welcome)[1] == f"This is the RAG Observatory, {about}"
    assert "I'm" not in welcome.text + welcome.html.replace("&#x27;", "'")
    for made in (welcome, issue):
        assert "font-style:italic" not in made.html and "\n\n\n" not in made.text
    assert _words(welcome)[-2:] == ["Sent once, because an account was made with this address.", "The RAG Observatory · Privacy"]
    assert "run from" not in welcome.html.replace("&nbsp;", " ") + welcome.text
    assert _words(issue)[-2:] == ["You asked for new findings from the RAG Observatory. Unsubscribe", "Privacy"]


@pytest.mark.parametrize("name, place, line", [
    (NAME, PLACE, f"{NAME}, The RAG Observatory, {PLACE}"),
    (NAME, "", f"{NAME}, The RAG Observatory"),
    ("", PLACE, f"The RAG Observatory, {PLACE}"),
    ("", "", None),
])
def test_an_issues_footer_names_who_sends_it_and_from_where(settings, name, place, line):
    settings(signed_by=name, newsletter={"sent_from": place})
    made = mails.newsletter_issue(FINDING, READ)
    middle = [line] if line else []
    words = _words(made)
    assert words[words.index("You asked for new findings from the RAG Observatory. Unsubscribe") + 1:] == [*middle, "Privacy"]
    assert f"\nUnsubscribe: {STOP}\n" + "".join(f"{said}\n" for said in middle) + f"Privacy: {SITE}/privacy\n" in made.text


def test_a_server_without_a_newsletter_names_no_place_and_says_seven_days(settings):
    settings()
    assert PLACE not in mails.newsletter_issue(FINDING, READ).text
    assert "deleted after 7 days." in mails.newsletter_confirm(CONFIRM).text.replace("\n", " ")


def test_the_confirmation_says_the_days_the_server_keeps_an_unconfirmed_address(settings):
    settings(newsletter={"unconfirmed_days": 3})
    assert "deleted after 3 days." in " ".join(mails.newsletter_confirm(CONFIRM).text.split())


def test_a_short_place_stays_on_one_line_and_a_long_one_may_break(settings):
    settings(run_from="Atlantis")
    assert "run&nbsp;from&nbsp;Atlantis" in mails.welcome().html
    long_name = "the United Provinces of the Sunken Atlantis"
    settings(run_from=long_name)
    assert f"run from {long_name}" in mails.welcome().html


# --------------------------------------------------------------------------- #
# Many mails over one connection, and the headers of an issue
# --------------------------------------------------------------------------- #


def _recipients(server) -> List[str]:
    return [to.partition(":")[2] for message in server.messages for to in message["to"]]


def test_many_mails_go_over_one_connection(mail):
    server = mail()
    made = mails.welcome()
    with emails.many(deadline_seconds=20) as post:
        assert [post(f"{name}@example.com", made) for name in ("ann", "bo", "cy")] == [True, True, True]
    assert server.connections == 1 and len(server.logins) == 1
    assert _recipients(server) == ["<ann@example.com>", "<bo@example.com>", "<cy@example.com>"]


def test_a_mail_the_server_refuses_answers_false_and_the_next_still_goes(mail, caplog):
    server = mail(refuses=("gone@example.com",))
    made = mails.welcome()
    with caplog.at_level(logging.INFO), emails.many(deadline_seconds=20) as post:
        took = [post(f"{name}@example.com", made, what="An issue") for name in ("ann", "gone", "bo")]
    assert took == [True, False, True]
    assert server.connections == 1 and _recipients(server) == ["<ann@example.com>", "<bo@example.com>"]
    assert "An issue could not be sent (SMTPRecipientsRefused)" in caplog.text
    assert caplog.text.count("An issue was sent") == 2 and "example.com" not in caplog.text


def test_a_connection_that_drops_between_mails_is_made_again(mail):
    server = mail(hangs_up_after=1)
    made = mails.welcome()
    with emails.many(deadline_seconds=20) as post:
        assert [post(f"{name}@example.com", made) for name in ("ann", "bo", "cy")] == [True, True, True]
    assert server.connections == 2 and len(server.messages) == 3


def test_a_mail_server_that_is_away_is_tried_once(monkeypatch, allowed, caplog):
    with socket.create_server(("127.0.0.1", 0)) as unused:
        port = unused.getsockname()[1]
    monkeypatch.setenv("RAG_AUTH__SMTP_HOST", "127.0.0.1")
    monkeypatch.setenv("RAG_AUTH__SMTP_PORT", str(port))
    reset_settings_cache()
    try:
        with emails.many(deadline_seconds=20) as post:
            assert [post("r@example.com", mails.welcome()) for _ in range(3)] == [False, False, False]
    finally:
        reset_settings_cache()
    assert len(allowed) == 1
    assert caplog.text.count("A mail could not be sent (ConnectionRefusedError)") == 3


def test_many_mails_have_one_deadline_between_them(mail, clock, slow, caplog):
    server = mail()
    until = slow(1)  # nine answers for the first mail, with the greeting and the login; five for each after it
    made = mails.welcome()
    with emails.many(deadline_seconds=17) as post:
        took = [post(f"{name}@example.com", made) for name in ("ann", "bo", "cy", "di")]
    assert took == [True, True, False, False]
    assert len(server.messages) == 2 and server.connections == 1
    assert max(until) == pytest.approx(17)  # no answer was waited for past it
    assert "A mail could not be sent (TimeoutError)" in caplog.text


def test_without_a_mail_server_many_says_so(monkeypatch):
    monkeypatch.setenv("RAG_AUTH__SMTP_HOST", "")
    reset_settings_cache()
    with pytest.raises(emails.NoMailServer):
        with emails.many(deadline_seconds=1):
            pytest.fail("nothing to send with")
    reset_settings_cache()


def test_a_long_address_to_stop_them_goes_out_whole_on_one_line(mail):
    """Folded into encoded words, no mail program could use it to unsubscribe."""
    server = mail()
    stop = f"{SITE}/api/v1/newsletter/stop?t={'x' * 90}"
    issue = mails.newsletter_issue(FINDING, READ)
    issue = issue._replace(text=issue.text.replace(STOP, stop), html=issue.html.replace(STOP, stop))
    headers = {"List-Unsubscribe": f"<{stop}>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"}
    with emails.many(deadline_seconds=20) as post:
        assert post("r@example.com", issue, headers=headers, what="An issue") is True
    raw = server.messages[0]["text"]
    lines = raw.split("\r\n")
    head = lines[:lines.index("")]
    assert f"List-Unsubscribe: <{stop}>" in head and "List-Unsubscribe-Post: List-Unsubscribe=One-Click" in head
    assert "=?" not in "".join(head)
    assert message_from_string(raw).get_content_type() == "multipart/alternative"
    assert stop in part(raw) and f'href="{stop}"' in part(raw, "html")


def test_new_findings_by_mail_come_from_a_sender_of_their_own_where_one_is_set(mail, monkeypatch):
    """The mail that confirms and each issue. The codes and links keep theirs."""
    own = "Findings of a Site <findings@mail.example.org>"
    server = mail()
    monkeypatch.setenv("RAG_NEWSLETTER__SENDER", own)
    reset_settings_cache()
    assert emails.findings_sender() == own
    assert emails.send_newsletter_confirm("new@example.com", CONFIRM) is True
    with emails.many(deadline_seconds=20, sender=emails.findings_sender()) as post:
        assert post("r@example.com", mails.newsletter_issue(FINDING, READ), what="An issue") is True
    assert emails.send_password_reset("new@example.com", TOKEN) is True

    confirming, issue, reset = server.messages
    for message in (confirming, issue):
        assert message_from_string(message["text"])["From"] == own
        assert message["from"].partition(":")[2].startswith("<findings@mail.example.org>")
    assert "findings@" not in message_from_string(reset["text"])["From"] and "findings@" not in reset["from"]

    # Without one, they come from whom all mail comes.
    monkeypatch.delenv("RAG_NEWSLETTER__SENDER")
    reset_settings_cache()
    assert emails.findings_sender() is None
    assert emails.send_newsletter_confirm("new@example.com", CONFIRM) is True
    assert message_from_string(server.messages[-1]["text"])["From"] == message_from_string(reset["text"])["From"]


@pytest.mark.parametrize("value", ["findings", "Findings <findings>", "a@b", "Findings <f@mail.example.org>\nBcc: x@example.org", "two words@example.org"])
def test_a_sender_that_is_none_stops_the_server_from_starting(value):
    with pytest.raises(ValueError, match="RAG_NEWSLETTER__SENDER"):
        NewsletterSettings(sender=value)


def test_a_sender_is_kept_as_written_but_for_the_space_around_it():
    assert NewsletterSettings(sender="  Findings <f@mail.example.org> ").sender == "Findings <f@mail.example.org>"
    assert NewsletterSettings(sender="f@mail.example.org").sender == "f@mail.example.org"
    assert NewsletterSettings().sender == ""


def test_a_mail_without_them_has_no_headers_to_unsubscribe(mail):
    server = mail()
    with emails.many(deadline_seconds=20) as post:
        post("r@example.com", mails.welcome())
    assert "List-Unsubscribe" not in server.messages[0]["text"]


# --------------------------------------------------------------------------- #
# The welcome mail
# --------------------------------------------------------------------------- #

WELCOME = "Welcome to the RAG Observatory"


class Started(NamedTuple):
    client: TestClient
    server: Any  # the mail server

    def welcomed(self) -> List[str]:
        return [
            to.partition(":")[2]
            for message in self.server.messages if message_from_string(message["text"])["Subject"] == WELCOME
            for to in message["to"]
        ]


@pytest.fixture
def start(temp_dir, monkeypatch, database_url, mail):
    """A site people sign in to, with a mail server and Google and GitHub, which say what the test says."""
    clients: List[TestClient] = []

    def _start(**env: str) -> Started:
        server = mail()
        for name, value in {
            "DATABASE_URL": database_url,
            "RAG_AUTH__REQUIRED": "true",
            "RAG_AUTH__JWT_SECRET": "t" * 48,
            "RAG_APP__PROJECT_ROOT": str(temp_dir),
            "RAG_AUTH__GOOGLE_CLIENT_ID": "gid",
            "RAG_AUTH__GOOGLE_CLIENT_SECRET": MADE_UP,
            "RAG_AUTH__GITHUB_CLIENT_ID": "hid",
            "RAG_AUTH__GITHUB_CLIENT_SECRET": MADE_UP,
            **env,
        }.items():
            monkeypatch.setenv(name, value)
        reset_settings_cache()
        reset_engine()
        client = TestClient(create_app(init_pipeline=False), follow_redirects=False)
        clients.append(client.__enter__())
        return Started(client, server)

    monkeypatch.setattr(oauth, "exchange_code", lambda provider, code: "made-up")
    yield _start
    for client in clients:
        client.__exit__(None, None, None)
    reset_engine()
    reset_settings_cache()


def _with_provider(site: Started, monkeypatch, provider: str, email: str):
    """Come back from Google or GitHub, which vouch for ``email``, with a name a stranger could have chosen."""
    monkeypatch.setattr(oauth, "fetch_user", lambda provider, token: OAuthUser(email=email, name="Stranger"))
    site.client.cookies.set("rag_oauth_state", "s1")
    answer = site.client.get(f"{API}/{provider}/callback", params={"code": "c", "state": "s1"})
    assert answer.status_code == 307 and "#access_token=" in answer.headers["location"], answer.headers
    return answer


def _with_code(site: Started, email: str):
    """Sign up, read the code the mail server got, and type it."""
    asked = site.client.post(f"{API}/signup", json={"email": email, "password": WORD, "name": "Stranger"})
    assert asked.status_code == 202, asked.text
    code = next(line for line in part(site.server.messages[-1]["text"]).splitlines() if line.isdigit())
    done = site.client.post(f"{API}/signup/confirm", json={"signup_id": asked.json()["signup_id"], "code": code})
    assert done.status_code == 201, done.text
    return done


@pytest.mark.parametrize("way", ["code", "google", "github"])
def test_a_new_account_with_a_confirmed_address_is_welcomed_once(start, monkeypatch, way):
    site = start()
    email = "new@example.com"
    if way == "code":
        _with_code(site, email)
    else:
        _with_provider(site, monkeypatch, way, email)
    assert site.welcomed() == [f"<{email}>"]
    welcome = site.server.messages[-1]["text"]
    assert "Stranger" not in part(welcome) + part(welcome, "html")  # nothing anyone typed
    # A later sign-in by another way, or a second sign-up, makes no account.
    for provider in ("google", "github"):
        _with_provider(site, monkeypatch, provider, email)
    again = site.client.post(f"{API}/signup", json={"email": email, "password": WORD})
    assert again.status_code == 202
    assert site.welcomed() == [f"<{email}>"]


def test_an_account_made_without_a_confirmed_address_is_not_welcomed_then_or_later(start, monkeypatch):
    site = start(RAG_AUTH__REQUIRED="false")  # there, sign-up asks for no code
    made = site.client.post(f"{API}/signup", json={"email": "new@example.com", "password": WORD})
    assert made.status_code == 201 and made.json()["user"]["email_verified"] is False
    _with_provider(site, monkeypatch, "google", "new@example.com")  # takes the account over: it was there
    assert site.server.messages == []


def test_without_a_mail_server_a_new_account_gets_no_mail_and_nothing_is_logged(start, monkeypatch, caplog):
    site = start(RAG_AUTH__SMTP_HOST="")
    _with_provider(site, monkeypatch, "google", "new@example.com")
    assert site.server.messages == [] and "elcome" not in caplog.text


@pytest.mark.parametrize("way", ["code", "google"])
def test_a_mail_server_that_fails_changes_nothing_about_the_answer(start, monkeypatch, caplog, way):
    site = start()
    email = "new@example.com"
    real = emails.send_welcome

    def refused(to: str, *, deadline: float) -> bool:
        monkeypatch.setattr(get_settings().auth, "smtp_password", WRONG_WORD)  # the server turns the login down now
        return real(to, deadline=deadline)

    monkeypatch.setattr("src.api.routes.auth.send_welcome", refused)
    with caplog.at_level(logging.INFO):
        if way == "code":
            answer = _with_code(site, email)
            assert answer.json()["user"]["email"] == email
        else:
            _with_provider(site, monkeypatch, way, email)
    assert site.welcomed() == []
    assert "Welcome mail could not be sent (SMTPAuthenticationError 535)" in caplog.text
    monkeypatch.setattr(get_settings().auth, "smtp_password", MAIL_WORD)
    monkeypatch.setattr("src.api.routes.auth.send_welcome", real)
    _with_provider(site, monkeypatch, "google", email)  # not tried again: the account is there now
    assert site.welcomed() == []


def test_a_welcome_that_cannot_be_built_is_logged_by_kind_and_no_more(start, monkeypatch, caplog):
    def broken(email: str, *, deadline: float) -> bool:
        raise RuntimeError(f"something about {email}")

    monkeypatch.setattr("src.api.routes.auth.send_welcome", broken)
    site = start()
    assert _with_code(site, "new@example.com").status_code == 201
    assert "Welcome mail could not be sent (RuntimeError)" in caplog.text and "new@example.com" not in caplog.text


def test_the_welcome_goes_before_the_answer_with_five_seconds_for_it(start, monkeypatch):
    events: List[str] = []
    waited: List[float] = []

    def noted(email: str, *, deadline: float) -> bool:
        waited.append(deadline - time.monotonic())
        events.append("mail")
        return True

    monkeypatch.setattr("src.api.routes.auth.send_welcome", noted)
    site = start()
    app = site.client.app

    async def recording(scope, receive, send):
        async def send_and_note(message):
            await send(message)
            if message["type"] == "http.response.body" and not message.get("more_body"):
                events.append("answer")

        await app(scope, receive, send_and_note if scope["type"] == "http" else send)

    watched = Started(TestClient(recording, follow_redirects=False), site.server)  # the same app, started above
    _with_provider(watched, monkeypatch, "github", "new@example.com")
    assert events[:2] == ["mail", "answer"]
    assert waited == [pytest.approx(5, abs=1)] and waited[0] <= 5


def test_over_the_days_limit_no_welcome_goes_and_only_the_log_says_so(start, monkeypatch, caplog):
    site = start(RAG_LIMITS__WELCOME_MAILS_PER_DAY="[1, 86400]")
    monkeypatch.setattr(get_settings().auth, "smtp_password", WRONG_WORD)
    _with_provider(site, monkeypatch, "google", "ann@example.com")  # a mail that did not go counts for nothing
    monkeypatch.setattr(get_settings().auth, "smtp_password", MAIL_WORD)
    _with_provider(site, monkeypatch, "google", "bo@example.com")
    with caplog.at_level(logging.INFO):
        _with_provider(site, monkeypatch, "google", "cy@example.com")  # the answer is as ever
    assert site.welcomed() == ["<bo@example.com>"]
    said = "No welcome mail was sent: this site has sent all it may for today (RAG_LIMITS__WELCOME_MAILS_PER_DAY)"
    assert said in caplog.text and "cy@example.com" not in "".join(
        record.getMessage() for record in caplog.records if record.name.startswith("src.")
    )


def test_no_log_line_holds_an_address_a_link_or_a_code(start, monkeypatch, caplog):
    site = start()
    caplog.set_level(logging.DEBUG)
    _with_code(site, "new@example.com")
    code = next(line for line in part(site.server.messages[0]["text"]).splitlines() if line.isdigit())
    _with_provider(site, monkeypatch, "google", "other@example.com")
    emails.send_password_reset("new@example.com", TOKEN)
    emails.send_account_exists("new@example.com")
    emails.send_newsletter_confirm("new@example.com", CONFIRM)
    with emails.many(deadline_seconds=20) as post:
        post("new@example.com", mails.newsletter_issue(FINDING, READ), headers={"List-Unsubscribe": f"<{CONFIRM}>"})
    said = "\n".join(record.getMessage() for record in caplog.records if record.name.startswith("src."))
    assert "Sent a welcome mail" in said  # there was something to look through
    for private in ("new@example.com", "other@example.com", code, TOKEN, "reset?token", "newsletter/confirm", SITE):
        assert private not in said
