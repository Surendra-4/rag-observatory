"""The two drawings of the letterhead and the welcome: the site's mark and the engraved dome.

No mail holds a picture file: a remote picture is a request to the site each time a mail is opened, and the site tracks
nothing. Both are drawn with table cells and one star of type.
"""

from __future__ import annotations

from typing import List, Tuple

from src.mailing.style import LIGHT, SERIF

#: From x, to x.
Stretch = Tuple[int, int]
#: A row: its height in pixels and the stretches of it that are filled.
Row = Tuple[int, List[Stretch]]


def mark() -> str:
    """The crest in small: a coral shield, a star, and the dome standing open. Outlook for Windows rounds no corner, so
    it gets a plain coral bar in its place, not a box that reads as something else."""
    accent, white = LIGHT["accent"], LIGHT["accentfg"]

    def cell(width: int, height: int, *, filled: bool = False, radius: str = "0") -> str:
        fill = f' class="d-mark" bgcolor="{white}"' if filled else ""
        back = f"background-color:{white};border-radius:{radius};" if filled else ""
        return (
            f'<td{fill} width="{width}" height="{height}" style="width:{width}px;height:{height}px;font-size:1px;'
            f'line-height:{height}px;{back}">&nbsp;</td>'
        )

    def row(width: int, cells: str) -> str:
        return (
            f'<table role="presentation" width="{width}" cellpadding="0" cellspacing="0" border="0" align="center" '
            f'style="width:{width}px;margin:0 auto;"><tr>{cells}</tr></table>'
        )

    shield = (
        '<table role="presentation" aria-hidden="true" width="28" cellpadding="0" cellspacing="0" border="0" style="width:28px;">'
        f'<tr><td class="d-btn" width="28" height="33" valign="top" bgcolor="{accent}" style="width:28px;height:33px;'
        f'background-color:{accent};border-radius:3px 3px 14px 14px;">'
        f'<div class="d-star" style="height:11px;padding:2px 0 0 5px;font-family:{SERIF};font-size:10px;line-height:10px;'
        f'color:{LIGHT["marker"]};">&#10022;</div>'
        + row(18, cell(7, 9, filled=True, radius="9px 0 0 0") + cell(2, 9) + cell(9, 9, filled=True, radius="0 9px 0 0"))
        + row(20, cell(20, 2))
        + row(20, cell(20, 2, filled=True))
        + "</td></tr></table>"
    )
    bar = (
        '<table role="presentation" aria-hidden="true" width="4" cellpadding="0" cellspacing="0" border="0"><tr>'
        f'<td width="4" height="26" bgcolor="{accent}" style="width:4px;height:26px;font-size:1px;mso-line-height-rule:exactly;'
        'line-height:26px;">'
        "&nbsp;</td></tr></table>"
    )
    return f"<!--[if mso]>{bar}<![endif]--><!--[if !mso]><!-->{shield}<!--<![endif]-->"


def _without(a: int, b: int, hole_from: int, hole_to: int) -> List[Stretch]:
    """The stretch a..b with hole_from..hole_to taken out of it."""
    return [(x, y) for x, y in ((a, min(b, hole_from)), (max(a, hole_to), b)) if y > x]


def _drawn(width: int, rows: List[Row]) -> str:
    """A drawing made of table cells, in one table, so that no program opens a gap between the rows."""
    edges = sorted({0, width} | {x for _, filled in rows for stretch in filled for x in stretch})

    def cell(a: int, b: int, height: int, fill: str = "") -> str:
        span = edges.index(b) - edges.index(a)
        spans = f' colspan="{span}"' if span > 1 else ""
        return (
            f'<td{spans} width="{b - a}" height="{height}"{fill} style="height:{height}px;font-size:1px;'
            f'line-height:{height}px;mso-line-height-rule:exactly;">&nbsp;</td>'
        )

    out = [
        f'<table role="presentation" aria-hidden="true" width="{width}" cellpadding="0" cellspacing="0" border="0" '
        f'style="width:{width}px;margin:0;border-collapse:collapse;table-layout:fixed;">'
    ]
    # The first row holds the widths of the columns, for the cells below that span several of them.
    out.append("<tr>" + "".join(
        f'<td width="{b - a}" height="0" style="width:{b - a}px;height:0;font-size:0;line-height:0;"></td>'
        for a, b in zip(edges, edges[1:])
    ) + "</tr>")
    accent = f' class="d-rule" bgcolor="{LIGHT["accent"]}"'
    for height, filled in rows:
        out.append("<tr>")
        at = 0
        for a, b in sorted(filled):
            if a > at:
                out.append(cell(at, a, height))
            out.append(cell(a, b, height, accent))
            at = b
        if at < width:
            out.append(cell(at, width, height))
        out.append("</tr>")
    out.append("</table>")
    return "".join(out)


def dome() -> str:
    """An engraved plate about 88 px wide: the dome in ruled lines, its slit open towards a star. Decoration only.
    Outlook for Windows may give rows this thin a height of its own, so the frame does not show it the dome."""
    radius, wide, step = 39, 88, 4
    mid = wide // 2
    rows: List[Row] = []
    for i in range(radius // step + 1):
        above = radius - (i * step + step / 2)
        if above <= 0:
            break
        half = round((radius * radius - above * above) ** 0.5)
        slit = mid + round(3 + above * 0.25)  # the opening leans towards the star
        rows.append((2, _without(mid - half, mid + half, slit - 3, slit + 3)))
        rows.append((2, []))
    rows += [(2, [(5, wide - 5)]), (2, []), (1, [(0, wide)])]
    before = mid + round(3 + radius * 0.25) - 3
    star = (
        f'<table role="presentation" width="{wide}" cellpadding="0" cellspacing="0" border="0" style="width:{wide}px;"><tr>'
        f'<td width="{before}" style="width:{before}px;font-size:1px;line-height:1px;">&nbsp;</td>'
        f'<td class="d-gold" width="{wide - before}" style="width:{wide - before}px;font-family:{SERIF};font-size:12px;'
        f'line-height:13px;color:{LIGHT["gold"]};text-align:left;">&#10022;</td></tr></table>'
    )
    return star + _drawn(wide, rows)
