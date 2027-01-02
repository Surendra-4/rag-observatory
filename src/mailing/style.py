"""The look of the mails ("the engraved page"): colours, type and spaces, each in one place.

The colours are those of the site (``frontend/src/app/globals.css``, the light theme and ``.dark``). Only the sizes and
gaps a mail is laid out with are here: the geometry of the mark and the dome is with their drawing (``engraving.py``).
No font is fetched: Castoro is used where the reader has it, else Georgia; the rest is the system's sans.
"""

from __future__ import annotations

SERIF = "Castoro, Georgia, 'Times New Roman', serif"
SANS = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
#: For Outlook for Windows (Word's engine) alone, which may set a whole stack in Times New Roman for a first name it does not
#: have.
WORD_SERIF = "Georgia, 'Times New Roman', serif"
WORD_SANS = "'Segoe UI', Arial, sans-serif"

LIGHT = {
    "surface": "#FFFFFF",  # the sheet
    "ground": "#FFF5EC",  # behind it
    "sunken": "#F7EEE4",  # the track of a bar
    "border": "#ECE2D6",
    "edge": "#8F8590",  # a bar that is not marked
    "fg": "#1B1430",
    "muted": "#564C5F",
    "accent": "#D63C16",  # the button, the rule, the marked bar
    "accentfg": "#FFFFFF",
    "accenttext": "#A82A0B",  # links and numerals
    "soft": "#FFF0E8",  # the field of the code
    "marker": "#FFE9D6",  # the star on the mark
    "gold": "#D08C22",  # the star over the dome
}
DARK = {
    "ground": "#161020",
    "surface": "#1F182E",
    "track": "#281F3A",
    "border": "#3A2F4E",
    "edge": "#847896",
    "fg": "#F6EFE6",
    "muted": "#B8AEBE",
    "accent": "#FF7A52",
    "accentfg": "#161020",
    "accenttext": "#FF9E7C",
    "soft": "#461E14",
    "marker": "#4A2816",
    "markerfg": "#FFE2CC",
    "gold": "#E8B254",
}

# Type: (size, line) in pixels. Three sizes in the sheet (title, text, small), with the verdict of an issue, the
# signature and the numerals as the exceptions.
TITLE = (30, 36)
TEXT = (16, 26)
SMALL = (13, 20)
VERDICT = (20, 28)
SIGNATURE = (22, 28)
NUMERAL = (20, 26)
CODE = (30, 36)
LETTERHEAD = (23, 27)  # the name beside the mark

# Spaces in pixels, by groups: within one, between two, above a button.
WITHIN = 12
GROUP = 28
BEFORE_BUTTON = 32
UNDER_DOME = 24
OVER_ADDRESS = 4  # a link written out, under its question
OVER_BARS = 6
SHEET_PADDING = 40
PHONE_PADDING = 24
PHONE_WIDTH = 480  # at this width and below

RADIUS = 12  # of the sheet
BUTTON_RADIUS = 6  # and of the code's field
BUTTON_PADDING = (14, 24)
BUTTON_LINE = 22

BAR_HEIGHT = 14
#: A place or country no longer than this is kept on one line in the footer; a longer one may break.
KEPT_TOGETHER_UP_TO = 40
#: A figure's row names longer than this are wrapped in a column of this width, so the bars keep their room.
BAR_NAME_WRAPS_OVER = 12
BAR_NAME_WIDTH = 120
