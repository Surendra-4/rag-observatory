"""The frame of every mail and the blocks that go on its sheet.

Three parts, top to bottom: the letterhead (mark and name over a double rule), one white sheet with one left edge, and a
small footer on that same edge. Tables and inline styles, because mail programs keep little else; the dark theme is in
the head, once for programs that take it from the media query and once for Outlook.com, which sets attributes instead.

Outlook for Windows draws with Word's engine. What is for it alone stands in ``<!--[if mso]>`` comments or is named
``mso-``, which every other program skips: a drawn button, its own fonts, exact line heights and a gap in the code.

Every function here takes plain text and escapes it. The few that take HTML say so (``para``, ``footer``, ``page``).
"""

from __future__ import annotations

import html
import math
import re
from typing import Iterable, List, NamedTuple, Optional, Sequence, Tuple

from src.mailing import engraving, words
from src.mailing.style import (
    BAR_HEIGHT,
    BAR_NAME_WIDTH,
    BAR_NAME_WRAPS_OVER,
    BEFORE_BUTTON,
    BUTTON_LINE,
    BUTTON_PADDING,
    BUTTON_RADIUS,
    CODE,
    DARK,
    KEPT_TOGETHER_UP_TO,
    LETTERHEAD,
    LIGHT,
    NUMERAL,
    PHONE_PADDING,
    PHONE_WIDTH,
    RADIUS,
    SANS,
    SERIF,
    SHEET_PADDING,
    SIGNATURE,
    SMALL,
    TEXT,
    TITLE,
    VERDICT,
    WITHIN,
    WORD_SANS,
    WORD_SERIF,
)

#: Word may take a line height for the least a line has to be; this holds it to the number.
EXACTLY = "mso-line-height-rule:exactly;"


class Bar(NamedTuple):
    """One row of a finding's figure."""

    name: str
    value: str
    share: float  # of the whole track, 0 to 1
    marked: bool


def escape(value: str) -> str:
    return html.escape(value, quote=True)


def kept_together(value: str) -> str:
    """``value`` escaped, on one line where it is short enough to fit one on a phone."""
    escaped = escape(value)
    return escaped.replace(" ", "&nbsp;") if len(value) <= KEPT_TOGETHER_UP_TO else escaped


# --------------------------------------------------------------------------- #
# The blocks of the sheet. ``gap`` is the space above, the top padding of a
# table cell, which every mail program keeps.
# --------------------------------------------------------------------------- #


def block(content: str, gap: int = 0, *, extra: str = "") -> str:
    return f'<tr><td align="left" style="padding:{gap}px 0 0 0;{extra}">{content}</td></tr>\n'


def para(inner: str, *, colour: str, kind: Tuple[int, int], face: str = SANS, more: str = "") -> str:
    """A paragraph of HTML, ``colour`` being "fg" or "muted"."""
    size, line = kind
    serif = " serif" if face == SERIF else ""  # by this Word finds its serif (_head)
    return (
        f'<p class="d-{colour}{serif}" style="margin:0;font-family:{face};font-size:{size}px;{EXACTLY}line-height:{line}px;'
        f'color:{LIGHT[colour]};{more}">{inner}</p>'
    )


def title(said: str) -> str:
    size, line = TITLE
    return block(
        f'<h1 class="d-fg" style="margin:0;font-family:{SERIF};font-size:{size}px;{EXACTLY}line-height:{line}px;'
        f'font-weight:400;letter-spacing:-0.3px;color:{LIGHT["fg"]};">{escape(said)}</h1>'
    )


def text(said: str, gap: int) -> str:
    # The usual name of the thing is not broken at its hyphen. Word knows no nowrap: it is given a hyphen that does not break.
    whole = (
        f'<!--[if mso]>{words.KEPT_WHOLE.replace("-", "&#8209;")}<![endif]-->'
        f'<!--[if !mso]><!--><span style="white-space:nowrap;">{words.KEPT_WHOLE}</span><!--<![endif]-->'
    )
    return block(para(escape(said).replace(words.KEPT_WHOLE, whole), colour="fg", kind=TEXT), gap)


def small(inner: str, gap: int) -> str:
    """Small muted print of HTML."""
    return block(para(inner, colour="muted", kind=SMALL), gap)


def verdict(said: str, gap: int) -> str:
    return block(para(escape(said), colour="fg", kind=VERDICT, face=SERIF), gap)


def signature(name: str, gap: int) -> str:
    return block(para(escape(name), colour="fg", kind=SIGNATURE, face=SERIF, more="font-style:italic;"), gap)


def link(href: str, said: str) -> str:
    return (
        f'<a class="d-link" href="{escape(href)}" style="color:{LIGHT["accenttext"]};text-decoration:underline;'
        f'text-underline-offset:3px;">{escape(said)}</a>'
    )


def address(href: str) -> str:
    """A link written out, to paste: it may break anywhere."""
    return (
        f'<a class="d-link" href="{escape(href)}" style="color:{LIGHT["accenttext"]};text-decoration:underline;'
        f'word-break:break-all;">{escape(href)}</a>'
    )


#: How wide Arial Bold sets a character, in thousandths of the type's size (Helvetica Bold's own table). Word's button is
#: drawn at a set width; Segoe UI, its first font, is the narrower of the two, so the label always has its room.
_ARIAL_BOLD = {
    **dict.fromkeys(" ,./Iijl\\", 278), **dict.fromkeys("!()-:;`[]ft", 333), **dict.fromkeys("*r{}", 389), "'": 238, '"': 474,
    "z": 500, **dict.fromkeys("#$0123456789J_aceksvxy", 556), **dict.fromkeys("+<=>^~", 584), "|": 280,
    **dict.fromkeys("?FLTZbdghnopqu", 611), **dict.fromkeys("EPSVXY", 667), **dict.fromkeys("&ABCDHKNRU", 722),
    **dict.fromkeys("GOQw", 778), "M": 833, "%": 889, "m": 889, "W": 944, "@": 975,
}


def _word_button(href: str, said: str) -> str:
    """The button as Outlook for Windows draws it: a shape of its own (VML), with rounded corners, all of it pressable. Word
    keeps no padding on a link, so the link of the other button is only as large as its words."""
    (above, aside), size = BUTTON_PADDING, TEXT[0]
    width = math.ceil(sum(_ARIAL_BOLD.get(c, 778) for c in said) * size / 1000) + 2 * aside
    height = BUTTON_LINE + 2 * above
    return (
        '<!--[if mso]>'
        '<v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" '
        f'href="{escape(href)}"\nstyle="height:{height}px;v-text-anchor:middle;width:{width}px;" '
        f'arcsize="{round(100 * BUTTON_RADIUS / height)}%" stroke="f" fillcolor="{LIGHT["accent"]}">'
        '<w:anchorlock/>'
        f'<center style="color:{LIGHT["accentfg"]};font-family:{WORD_SANS};font-size:{size}px;font-weight:600;">'
        f'{escape(said)}</center></v:roundrect>\n'  # a line of mail is not to grow past 998 characters (page)
        '<![endif]-->'
    )


def button(href: str, said: str) -> str:
    """The one action of a mail: a table cell with a link, at least 48 px high. Outlook for Windows has its own."""
    accent, (above, aside) = LIGHT["accent"], BUTTON_PADDING
    return block(
        _word_button(href, said)
        + '<!--[if !mso]><!-->'
        f'<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>'
        f'<td class="d-btn" align="center" bgcolor="{accent}" '
        f'style="border-radius:{BUTTON_RADIUS}px;background-color:{accent};">'
        f'<a class="btn-a d-btn-a" href="{escape(href)}" style="display:inline-block;padding:{above}px {aside}px;'
        f'font-family:{SANS};font-size:{TEXT[0]}px;line-height:{BUTTON_LINE}px;font-weight:600;color:{LIGHT["accentfg"]};'
        f'text-decoration:none;border-radius:{BUTTON_RADIUS}px;">{escape(said)}</a></td></tr></table>'
        '<!--<![endif]-->',
        BEFORE_BUTTON,
    )


def steps(items: Sequence[Tuple[str, str, str]], gap: int) -> str:
    """Numbered steps, each a short head and one line under it."""
    size, line = NUMERAL
    out = ['<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">']
    for i, (numeral, head, said) in enumerate(items):
        top = 0 if i == 0 else WITHIN
        out.append(
            f'<tr><td class="d-accent serif" valign="top" align="left" width="32" style="width:32px;padding:{top}px 0 0 0;'
            f'font-family:{SERIF};font-size:{size}px;{EXACTLY}line-height:{line}px;color:{LIGHT["accenttext"]};">'
            f'{escape(numeral)}</td>'
            f'<td valign="top" align="left" style="padding:{top}px 0 0 0;">'
            + para(escape(head), colour="fg", kind=TEXT, more="font-weight:600;")
            + para(escape(said), colour="muted", kind=TEXT)
            + "</td></tr>"
        )
    out.append("</table>")
    return block("".join(out), gap)


def code_field(code: str, gap: int) -> str:
    """The sign-up code, centred in its tinted field. Two groups of digits, parted by padding and not by a space, so that
    what is copied is the digits alone. Word keeps no padding there: it has the digits written for it, with a wide space
    after the last of the first group, which adds no character either."""
    size, line = CODE
    half = len(code) // 2
    first, last, rest = escape(code[:half - 1]), escape(code[half - 1:half]), escape(code[half:])
    digits = (
        f'<!--[if mso]>{first}<span style="letter-spacing:18px;">{last}</span>{rest}<![endif]-->'
        f'<!--[if !mso]><!--><span style="padding-right:14px;">{escape(code[:half])}</span><span>{rest}</span><!--<![endif]-->'
    )
    return block(
        f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>'
        f'<td class="d-soft" align="center" bgcolor="{LIGHT["soft"]}" style="background-color:{LIGHT["soft"]};'
        f'border-radius:{BUTTON_RADIUS}px;padding:20px 8px;">'
        f'<span class="code d-fg" style="font-family:{SANS};font-size:{size}px;line-height:{line}px;font-weight:600;'
        f'letter-spacing:4px;padding-left:4px;color:{LIGHT["fg"]};">{digits}</span></td></tr></table>',
        gap,
    )


def bars(rows: Sequence[Bar], gap: int) -> str:
    """A finding's figure: a name, a bar and its value in each row, the marked one in the accent colour."""
    size, line = SMALL
    wraps = max(len(row.name) for row in rows) > BAR_NAME_WRAPS_OVER
    name_width = BAR_NAME_WIDTH if wraps else 44
    out = ['<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">']
    for i, row in enumerate(rows):
        colour, turned, weight = (LIGHT["accent"], "d-bar", 600) if row.marked else (LIGHT["edge"], "d-bar2", 400)
        width = round(min(max(row.share, 0.0), 1.0) * 100)
        top = 0 if i == 0 else 8
        type_ = (
            f"font-family:{SANS};font-size:{size}px;{EXACTLY}line-height:{line}px;font-weight:{weight};color:{LIGHT['fg']};"
        )
        name_type = type_ + ("word-break:break-word;" if wraps else "white-space:nowrap;")
        out.append(
            f'<tr><td class="d-fg" align="left" width="{name_width}" style="width:{name_width}px;padding:{top}px 8px 0 0;'
            f'{name_type}">{escape(row.name)}</td>'
            f'<td style="padding:{top}px 0 0 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" '
            f'border="0" class="d-track" bgcolor="{LIGHT["sunken"]}" style="background-color:{LIGHT["sunken"]};border-radius:3px;">'
            f'<tr><td class="{turned}" width="{width}%" height="{BAR_HEIGHT}" bgcolor="{colour}" style="width:{width}%;'
            f'height:{BAR_HEIGHT}px;{EXACTLY}line-height:{BAR_HEIGHT}px;font-size:0;background-color:{colour};'
            'border-radius:3px;">&nbsp;</td>'
            f'<td height="{BAR_HEIGHT}" style="height:{BAR_HEIGHT}px;{EXACTLY}line-height:{BAR_HEIGHT}px;font-size:0;">'
            '&nbsp;</td>'
            f"</tr></table></td>"
            f'<td class="d-fg" align="right" width="44" style="width:44px;padding:{top}px 0 0 10px;{type_}white-space:nowrap;">'
            f"{escape(row.value)}</td></tr>"
        )
    out.append("</table>")
    return block("".join(out), gap)


def dome(gap_under: int) -> str:
    """The one plate, above the welcome's title; Outlook for Windows is not shown it."""
    plate = block(f'<div aria-hidden="true">{engraving.dome()}</div>', extra=f"padding-bottom:{gap_under}px;")
    return f"<!--[if !mso]><!-->{plate}<!--<![endif]-->\n"


def footer(lines: Iterable[str]) -> str:
    """The small print under the sheet: lines of HTML."""
    return para("<br>".join(lines), colour="muted", kind=SMALL)


# --------------------------------------------------------------------------- #
# The page
# --------------------------------------------------------------------------- #


def _dark_rules() -> List[Tuple[str, str]]:
    """(selector, declarations) of the dark theme."""
    d = DARK
    return [
        (".d-page", f"background-color:{d['ground']}!important"),
        (".d-bg", f"background-color:{d['ground']}!important"),
        (".d-sheet", f"background-color:{d['surface']}!important;border-color:{d['border']}!important"),
        (".d-soft", f"background-color:{d['soft']}!important"),
        (".d-marker", f"background-color:{d['marker']}!important;color:{d['markerfg']}!important"),
        (".d-track", f"background-color:{d['track']}!important"),
        (".d-bar", f"background-color:{d['accent']}!important"),
        (".d-bar2", f"background-color:{d['edge']}!important"),
        (".d-rule", f"background-color:{d['accent']}!important"),
        (".d-hair", f"border-color:{d['border']}!important"),
        (".d-edge", f"border-color:{d['edge']}!important"),
        (".d-head", f"border-color:{d['accent']}!important"),
        (".d-fg", f"color:{d['fg']}!important"),
        (".d-muted", f"color:{d['muted']}!important"),
        (".d-accent", f"color:{d['accenttext']}!important"),
        (".d-link", f"color:{d['accenttext']}!important"),
        (".d-btn", f"background-color:{d['accent']}!important"),
        (".d-btn-a", f"color:{d['accentfg']}!important"),
        (".d-mark", f"background-color:{d['accentfg']}!important"),
        (".d-star", f"color:{d['marker']}!important"),
        (".d-gold", f"color:{d['gold']}!important"),
    ]


def _head(subject: str) -> str:
    rules = _dark_rules()
    dark = "\n".join(f"    {selector} {{ {said} }}" for selector, said in rules)
    outlook = "\n".join(f"  [data-ogsc] {selector}, [data-ogsb] {selector} {{ {said} }}" for selector, said in rules)
    foot = PHONE_PADDING + 1  # the sheet's padding and its border
    return f"""<!DOCTYPE html>
<html lang="en-GB" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no, date=no, address=no, email=no">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>{escape(subject)}</title>
<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->
<style>
  :root {{ color-scheme: light dark; supported-color-schemes: light dark; }}
  body {{ margin:0; padding:0; width:100%!important; -webkit-text-size-adjust:100%; -ms-text-size-adjust:100%; }}
  table {{ border-collapse:separate; mso-table-lspace:0; mso-table-rspace:0; }}
  h1 {{ text-wrap:balance; }}
  p {{ text-wrap:pretty; }}
  a[x-apple-data-detectors] {{ color:inherit!important; text-decoration:none!important; font-size:inherit!important;
    font-family:inherit!important; font-weight:inherit!important; line-height:inherit!important; }}
  @media only screen and (max-width:{PHONE_WIDTH}px) {{
    .outer {{ padding:12px 8px!important }}
    .sheet {{ padding:{PHONE_PADDING}px!important }}
    .foot {{ padding-left:{foot}px!important; padding-right:{foot}px!important }}
  }}
  @media (prefers-color-scheme: dark) {{
{dark}
  }}
{outlook}
</style>
<!--[if mso]>
<style>
  body, table, td, p, a, span, div {{ font-family: {WORD_SANS} !important; }}
  h1, .serif {{ font-family: {WORD_SERIF} !important; }}
</style>
<![endif]-->
</head>
"""


def _rule(height: int) -> str:
    return (
        f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="d-rule" height="{height}" '
        f'bgcolor="{LIGHT["accent"]}" style="height:{height}px;{EXACTLY}line-height:{height}px;font-size:0;'
        f'background-color:{LIGHT["accent"]};">&nbsp;</td></tr></table>\n'
    )


def _spacer(height: int) -> str:
    return (
        f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td height="{height}" '
        f'style="height:{height}px;{EXACTLY}line-height:{height}px;font-size:0;">&nbsp;</td></tr></table>\n'
    )


def _letterhead(home: Optional[str]) -> str:
    """The mark and the name over a double rule; the name is a link to ``home`` unless there is none."""
    size, line = LETTERHEAD
    look = (
        f"font-family:{SERIF};font-size:{size}px;line-height:{line}px;color:{LIGHT['fg']};"
        "text-decoration:none;white-space:nowrap;"
    )
    if home:
        name = f'<a class="d-fg serif" href="{escape(home)}" style="{look}">{words.NAME}</a>'
    else:
        name = f'<span class="d-fg serif" style="{look}">{words.NAME}</span>'
    wordmark = (
        '<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>'
        f'<td valign="middle" style="padding-right:11px;">{engraving.mark()}</td><td valign="middle">{name}</td></tr></table>\n'
    )
    return (
        '<tr><td align="center" style="padding:4px 0 14px 0;"><table role="presentation" cellpadding="0" cellspacing="0" '
        'border="0" align="center" style="margin:0 auto;">'
        f"<tr><td>{wordmark}</td></tr></table></td></tr>\n"
        f'<tr><td style="padding:0 0 18px 0;">{_rule(3)}{_spacer(2)}{_rule(1)}</td></tr>\n'
    )


def _preheader(said: str) -> str:
    """The hidden first line, which an inbox shows after the subject. What follows it keeps the first words of the
    mail out of that line."""
    filler = "\n".join(["&#847;&zwnj;&nbsp;" * 10] * 6)
    return (
        '<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;'
        f'mso-hide:all;">{escape(said)}{filler}</div>\n'
    )


def page(*, subject: str, preheader: str, body: str, foot: str, home: Optional[str]) -> str:
    """The whole HTML part: ``body`` is the sheet's rows and ``foot`` the small print under it, both HTML."""
    ground, surface = LIGHT["ground"], LIGHT["surface"]
    edge = SHEET_PADDING + 1  # the sheet's padding and its border: one left edge for both
    whole = (
        _head(subject)
        + f'<body class="d-page" style="margin:0;padding:0;background-color:{ground};">\n'
        + _preheader(preheader)
        + f'<table role="presentation" class="d-page" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="{ground}" '
        f'style="background-color:{ground};">\n'
        + '<tr><td class="outer" align="center" style="padding:24px 12px;">\n'
        + '<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" align="center"><tr><td><![endif]-->\n'
        + '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;margin:0 auto;">\n'
        + _letterhead(home)
        + f'<tr><td class="d-sheet sheet" align="left" bgcolor="{surface}" style="background-color:{surface};'
        f'border:1px solid {LIGHT["border"]};border-radius:{RADIUS}px;padding:{SHEET_PADDING}px;text-align:left;">\n'
        + f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">\n{body}</table></td></tr>\n'
        + f'<tr><td class="foot" align="left" style="padding:20px {edge}px 8px {edge}px;text-align:left;">\n{foot}</td></tr>\n'
        + "</table>\n"
        + "<!--[if mso]></td></tr></table><![endif]-->\n"
        + "</td></tr>\n</table>\n</body>\n</html>\n"
    )
    # A line of mail holds 998 characters at most: break after what closes a row, a cell or a block, where it shows nothing.
    return re.sub(r"(</(?:tr|td|table|p|h1|div)>)(?!\n)", "\\1\n", whole)
