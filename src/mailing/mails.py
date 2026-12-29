"""The six mails. Each is a function of its arguments and the settings, and does nothing else: no sending, no database.

The text part says what the HTML part says, but for its title: the subject says that already. Some mail programs take
the line they show beside the subject from the text part and not from the HTML's hidden first line, so a text part
begins with what is worth showing there: the first sentence of a mail, and of an issue the finding's answer.

What comes from outside (a link, a finding's words, a name or a place in the settings) is made one line here, so that it
can break neither a header nor a line of the text, and is escaped for HTML in ``frame.py``.
"""

from __future__ import annotations

import datetime
import textwrap
import unicodedata
from typing import Any, List, Mapping, Tuple

from src.config import get_settings
from src.mailing import frame, words
from src.mailing.mail import Mail
from src.mailing.style import GROUP, OVER_ADDRESS, OVER_BARS, UNDER_DOME, WITHIN

#: In a newsletter issue, where the address of the page that stops the mails goes, for each reader.
STOP_PAGE = "%%STOP_PAGE%%"
MOST_BARS = 8
TEXT_WIDTH = 72


def welcome() -> Mail:
    w = words.Welcome
    name = _signed_by()
    hello = w.signed.format(name=name, about=w.about) if name else w.unsigned.format(about=w.about)
    files, example = _site() + w.button_path, _site() + w.example_path
    body = (
        frame.dome(UNDER_DOME)
        + frame.title(w.title)
        + frame.text(hello, WITHIN)
        + frame.text(w.first, GROUP)
        + frame.steps(w.steps, WITHIN)
        + frame.button(files, w.button)
        + frame.small(frame.escape(w.no_file).replace("{example}", frame.link(example, w.example)), GROUP)
        + frame.text(w.stuck, GROUP)
        + (frame.signature(name, GROUP) if name else "")
    )
    foot, foot_text = _footer(w.once)
    plain = _plain(
        _wrap(hello),
        w.first,
        *(f"{numeral}. {head}\n{_wrap(said)}" for numeral, head, said in w.steps),
        f"{w.button}:\n{files}",
        f"{w.no_file.format(example=w.example)}\n{example}",
        w.stuck,
        name,
        foot_text,
    )
    return _mail(w.subject, w.preheader, plain, body, foot)


def signup_code(code: str, minutes: int) -> Mail:
    """No link and no domain anywhere in it: a mail that holds nothing to press cannot be used against whoever gets it."""
    w = words.SignUpCode
    code, works = _link(code), w.works.format(minutes=minutes)
    body = (
        frame.title(w.title)
        + frame.text(w.how, WITHIN)
        + frame.code_field(code, GROUP)
        + frame.text(works, WITHIN)
        + frame.small(frame.escape(w.safety), GROUP)
    )
    site_line, _ = _site_line()
    plain = f"{w.opening}\n\n{code}\n\n{w.how} {works}\n\n{w.safety}\n"
    return _mail(w.subject, w.preheader.format(minutes=minutes), plain, body, frame.footer([site_line]), linked=False)


def password_reset(link: str, minutes: int) -> Mail:
    w = words.NewPassword
    link, works = _link(link), w.works.format(minutes=minutes)
    body = (
        frame.title(w.title)
        + frame.text(w.asked, WITHIN)
        + frame.button(link, w.button)
        + frame.text(works, GROUP)
        + frame.small(frame.escape(w.not_working), GROUP)
        + frame.small(frame.address(link), OVER_ADDRESS)
        + frame.small(frame.escape(w.ignore), GROUP)
    )
    foot, foot_text = _footer()
    plain = _plain(_wrap(w.asked), f"{w.button}:\n{link}", works, w.ignore, foot_text)
    return _mail(w.subject, works, plain, body, foot)


def account_exists(login: str) -> Mail:
    w = words.AccountExists
    login = _link(login)
    body = (
        frame.title(w.title)
        + frame.text(w.said, WITHIN)
        + frame.text(w.if_you, WITHIN)
        + frame.button(login, w.button)
        + frame.small(frame.escape(w.not_you), GROUP)
    )
    foot, foot_text = _footer()
    plain = _plain(_wrap(w.said), _wrap(w.if_you), f"{w.button}:\n{login}", w.not_you, foot_text)
    return _mail(w.subject, w.preheader, plain, body, foot)


def newsletter_confirm(link: str) -> Mail:
    """Nothing in it promotes anything: a mail that asks to confirm may not."""
    w = words.ConfirmNewsletter
    link = _link(link)
    nothing = w.nothing.format(days=_newsletter("unconfirmed_days", w.days))
    body = (
        frame.title(w.title)
        + frame.text(w.someone, WITHIN)
        + frame.button(link, w.button)
        + frame.text(w.how_often, GROUP)
        + frame.small(frame.escape(nothing), GROUP)
    )
    foot, foot_text = _footer()
    plain = _plain(_wrap(w.someone), f"{w.button}:\n{link}", _wrap(w.how_often), _wrap(nothing), foot_text)
    return _mail(w.subject, w.preheader, plain, body, foot)


def newsletter_issue(finding: Mapping[str, Any], read: str) -> Mail:
    """An issue about one finding (an object of ``src/newsletter/findings.json``), ``read`` being the post's address.
    It holds ``STOP_PAGE`` where each reader's address to stop the mails goes."""
    w = words.Issue
    name, read = _signed_by(), _link(read)
    title, date = _line(finding["title"]), _day(finding["date"])
    verdict, rest = _line(finding["verdict"]), _line(finding["rest"])
    figure = finding.get("figure") or {}
    rows = [
        frame.Bar(_line(row["name"]), _line(row["value"]), float(row["share"]), bool(row.get("marked")))
        for row in (figure.get("rows") or [])[:MOST_BARS]
    ]
    caption, rows_are, source = (_line(figure.get(key)) if rows else "" for key in ("caption", "rows_are", "source"))

    body = (
        frame.title(title)
        + frame.small(frame.escape(date), WITHIN)
        + frame.verdict(verdict, GROUP)
        + (frame.text(rest, WITHIN) if rest else "")
    )
    figure_text = ""
    if rows:
        # The caption, then the name of what the rows are, which sits with the bars.
        if caption:
            body += frame.small(frame.escape(caption), GROUP)
        if rows_are:
            body += frame.small(frame.escape(rows_are), WITHIN if caption else GROUP)
        body += frame.bars(rows, OVER_BARS if rows_are else WITHIN if caption else GROUP)
        if source:
            body += frame.small(frame.escape(source), WITHIN)
        wide = max(len(row.name) for row in rows)
        figure_text = "\n".join(filter(None, (caption, rows_are, *(f"{row.name:>{wide}}   {row.value}" for row in rows))))
    body += frame.button(read, w.button) + (frame.signature(name, GROUP) if name else "")

    # Footer: why it came and how to stop it, who sends it and from where, and the Privacy page.
    privacy = _site() + words.PRIVACY_PATH
    why = frame.escape(w.why).replace(words.SHORT_NAME, words.SHORT_NAME.replace(" ", "&nbsp;"))
    lines = [f"{why}&nbsp;{frame.link(STOP_PAGE, w.unsubscribe)}"]
    said = [w.why, f"{w.unsubscribe}: {STOP_PAGE}"]
    place = _line(_newsletter("sent_from", ""))
    if name or place:
        sender = ", ".join(filter(None, (name, words.NAME)))
        lines.append(", ".join(filter(None, (frame.escape(sender), frame.kept_together(place)))))
        said.append(", ".join(filter(None, (sender, place))))
    lines.append(frame.link(privacy, words.PRIVACY))
    said.append(f"{words.PRIVACY}: {privacy}")

    plain = _plain(
        _wrap(verdict),
        _wrap(rest),
        figure_text,
        _wrap(source),
        f"{w.button}:\n{read}",
        "\n".join(filter(None, (name, date))),  # as under a letter
        "\n".join(said),
    )
    return _mail(title, verdict, plain, body, frame.footer(lines))


# --------------------------------------------------------------------------- #


def _mail(subject: str, preheader: str, text: str, body: str, footer: str, *, linked: bool = True) -> Mail:
    """``linked``: whether the name in the letterhead leads to the site."""
    home = f"{_site()}/" if linked else None
    html = frame.page(subject=subject, preheader=preheader, body=body, foot=footer, home=home)
    return Mail(subject, preheader, text, html)


def _site() -> str:
    return get_settings().auth.frontend_url.rstrip("/")


def _signed_by() -> str:
    """The name the welcome mail and an issue are signed with, or nothing (``RAG_MAIL__SIGNED_BY``)."""
    return _line(get_settings().mail.signed_by)


def _newsletter(name: str, unset: Any) -> Any:
    """A setting of the newsletter; ``unset`` on a server that has none."""
    return getattr(getattr(get_settings(), "newsletter", None), name, unset)


def _site_line() -> Tuple[str, str]:
    """The footer's line about the site, as HTML and as text: with the country it is run from, where that is set."""
    country = _line(get_settings().mail.run_from)
    if not country:
        return frame.escape(words.NAME), words.NAME
    run = words.RUN_FROM.format(country=country)
    return f"{frame.escape(words.NAME)}, {frame.kept_together(run)}", f"{words.NAME}, {run}"


def _footer(*above: str) -> Tuple[str, str]:
    """The footer, as HTML and as text: the lines ``above``, the site's line and the link to the Privacy page."""
    site_line, site_said = _site_line()
    privacy = _site() + words.PRIVACY_PATH
    lines: List[str] = [frame.escape(line) for line in above]
    lines.append(f"{site_line}&nbsp;&middot;&nbsp;{frame.link(privacy, words.PRIVACY)}")
    return frame.footer(lines), "\n".join((*above, site_said, f"{words.PRIVACY}: {privacy}"))


def _line(value: Any) -> str:
    """``value`` as one line of words, without control characters."""
    said = " ".join(str(value or "").split())
    return "".join(c for c in said if unicodedata.category(c) != "Cc")


def _link(value: str) -> str:
    """An address (or a code) as it is, without spaces, line breaks or control characters."""
    return "".join(c for c in value if not c.isspace() and unicodedata.category(c) != "Cc")


def _day(value: str) -> str:
    """"2026-12-24" as "24 December 2026"."""
    try:
        day = datetime.date.fromisoformat(value)
    except ValueError:
        return _line(value)
    return f"{day.day} {words.MONTHS[day.month - 1]} {day.year}"


def _wrap(said: str) -> str:
    return "\n".join(textwrap.wrap(said, TEXT_WIDTH, break_long_words=False, break_on_hyphens=False))


def _plain(*parts: str) -> str:
    """The text part: the parts that say something, a blank line between them. The first is what an inbox may show
    beside the subject, so it is never the mail's title."""
    return "\n\n".join(part.rstrip("\n") for part in parts if part) + "\n"
