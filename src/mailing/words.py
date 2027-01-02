"""Every word of every mail. A change of words is one edit here (tests/test_mailing.py holds them too).

``{…}`` is filled in by ``mails.py``. A newsletter issue adds no words of its own to a finding's: its title, date,
verdict, paragraph and figure are the post's.
"""

from __future__ import annotations

NAME = "The RAG Observatory"
#: In HTML, kept on one line where it ends a sentence of a footer.
SHORT_NAME = "RAG Observatory"
PRIVACY = "Privacy"
PRIVACY_PATH = "/privacy"
#: After ``NAME``, in the small footer, where the country is set (``RAG_MAIL__RUN_FROM``).
RUN_FROM = "run from {country}"
#: In HTML, broken up so that it does not break at its hyphen.
KEPT_WHOLE = "retrieval-augmented"


class Welcome:
    subject = "Welcome to the RAG Observatory"
    preheader = "Three things to try first."
    title = "Welcome"
    #: With a name in ``RAG_MAIL__SIGNED_BY``, and without one.
    signed = "I'm {name}. I make the RAG Observatory, {about}"
    unsigned = "This is the RAG Observatory, {about}"
    about = "a place to learn retrieval-augmented generation (RAG) by running it on your own files."
    first = "Three things to try first:"
    steps = (
        ("I", "Add a file", "PDF, Word, a table or plain text. Only you can search it."),
        ("II", "Ask it a question", "The answer names the passages it used."),
        ("III", "Open the steps", "See what happened between your question and the answer."),
    )
    button = "Add your first file"
    button_path = "/files"
    no_file = "No file to hand? Try {example}."
    example = "the example on the home page"
    example_path = "/#example"
    stuck = "Stuck? Reply to this mail."
    once = "Sent once, because an account was made with this address."


class SignUpCode:
    subject = "Your code for the RAG Observatory"
    preheader = "It works for {minutes} minutes."
    title = "Your code"
    how = "Type it on the page where you signed up."
    works = "It works for {minutes} minutes."
    safety = (
        "If you didn't sign up, ignore this email: without the code, no account is made. "
        "Don't give the code to anyone."
    )
    #: The plain-text part is the text the site has always sent: it begins so.
    opening = "Your code to finish signing up for the RAG Observatory:"


class NewPassword:
    subject = "Reset your password for the RAG Observatory"
    title = "A new password"
    asked = "You asked to change the password of your account at the RAG Observatory."
    button = "Set a new password"
    works = "The link works once, for {minutes} minutes."  # the preheader too
    not_working = "Button not working? Paste this address into your browser:"
    ignore = "If you didn't request this, you can ignore this email."


class AccountExists:
    subject = "You have an account at the RAG Observatory"
    preheader = "Nothing was changed."
    title = "You already have an account"
    said = (
        "Someone signed up for the RAG Observatory with this address. "
        "It has an account already, so nothing was changed."
    )
    if_you = "If it was you, sign in. If you forgot your password, you can set a new one from there."
    button = "Sign in"
    not_you = "If it wasn't you, you can ignore this email."


class ConfirmNewsletter:
    subject = "Confirm your sign-up for new findings"
    preheader = "Nothing is sent until you press the button."
    title = "Confirm your sign-up"
    someone = "Someone asked for new findings from the RAG Observatory at this address. If that was you, press the button."
    button = "Yes, send me new findings"
    how_often = "I'll email you when I publish a finding, a few a month at most. Every email has an unsubscribe link."
    nothing = "If it wasn't you, just ignore this. Nothing else will be sent, and the address is deleted after {days} days."
    #: After how many days an unconfirmed sign-up goes, where the newsletter's settings do not say.
    days = 7


class Issue:
    button = "Read the finding"
    #: Footer. The second line is the name, ``NAME`` and the place of ``RAG_NEWSLETTER__SENT_FROM``.
    why = "You asked for new findings from the RAG Observatory."
    unsubscribe = "Unsubscribe"


MONTHS = (
    "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December",
)
