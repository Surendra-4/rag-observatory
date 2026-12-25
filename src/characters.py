"""Text that can be stored and shown.

Apart from everything else, because a file is read by a small process of its own
(src/loaders/child.py), which must not wait for libraries that only the server needs.
"""

from __future__ import annotations


def proper_text(text: str) -> str:
    """``text`` with "?" for each half of a character (a lone surrogate), which the
    name of a file can hold on Linux: no answer can carry one, and ChromaDB loses
    the passage it comes with."""
    return text if text.isascii() else text.encode("utf-8", "replace").decode("utf-8")


def whole_characters(text: str) -> str:
    """``text`` with the two halves of a character (its surrogates) joined, as
    they can come out of a PDF, and "?" for a half on its own. A passage that
    held one could not be stored."""
    if text.isascii():
        return text
    return proper_text(text.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "surrogatepass"))
