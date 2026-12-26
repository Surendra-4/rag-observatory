"""What the model that makes the vectors reads for a passage: its text, with the name of its file or the headings it stands
under in front (*header prefix*). The stored text, and what is sent to the chat model, stay as they are."""

from __future__ import annotations

from typing import List, Optional

from src.pipelines.contracts import Piece
from src.pipelines.spec import Vectors

#: The most characters in front. The model reads only the beginning of a long text (src/onnx_models.py), and it is to be
#: the passage's.
MOST = 200


def in_front(piece: Piece, name: Optional[str], vectors: Vectors) -> str:
    """The name first and then the headings, the highest first, on a line each: the order in which they were chosen makes no
    difference. A heading that the passage begins with is not said twice. Without any of it: the text as it is."""
    lines: List[str] = []
    left = MOST
    if "name" in vectors.in_front and name and name.strip():
        lines.append(_shortened(" ".join(name.split()), MOST // 2))
        left -= len(lines[0])
    if "heading" in vectors.in_front:
        begins = [line.strip().strip("#").strip() for line in piece.text.split("\n")[:2 * len(piece.headings)]]
        path = ""
        for title in reversed([title for title in piece.headings if title.strip() and title.strip() not in begins]):
            longer = _shortened(" ".join(title.split()), left) + (f" > {path}" if path else "")
            if len(longer) > left:
                break  # the highest are left out first: the lowest says most about the passage
            path = longer
        if path:
            lines.append(path)
    return "\n".join([*lines, piece.text])


def _shortened(text: str, most: int) -> str:
    return text if len(text) <= most else f"{text[:most - 1].rstrip()}…"
