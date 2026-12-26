"""
The files first, and then their passages (*hierarchical retrieval*).

A file is compared with the question as a whole, by the mean of its passages' vectors, and so is each of its sections: what
stands under one heading, with all that is under the headings below it. A file counts as the best of these, so that a long
one about many matters is found by the part that fits. Then the straight search looks in the best files alone.

There is nothing to make or to keep for it: the means of a thousand passages take a few milliseconds.
"""

from __future__ import annotations

from typing import Dict, List, Tuple

import numpy as np

from src.pipelines.contracts import Asked, Found, Round, Straight
from src.pipelines.modes import listed, new_in

#: What stands under a heading is a section from so many passages on. With fewer, a file would count as its best passage
#: wherever each passage has a heading of its own, and that is what the straight search goes by already.
SECTION = 3


def find(asked: Asked, straight: Straight) -> Found:
    files = _best_first(asked)
    kept = files[:asked.pipeline.steps.files]
    if len(kept) == len(files):
        found = straight(asked.question)
        why = "There are no more files than this pipeline keeps to, so all of them were searched."
    else:
        here = set(kept)
        rows = np.fromiter((doc in here for doc in asked.passages.documents), dtype=bool, count=len(asked.passages))
        found = straight(asked.question, asked.rows & rows)
        names = [_name(asked, doc) for doc in kept]
        why = f"Only in {len(kept)} of {len(files)} files, those that fit the question best as a whole or by one of their sections: {listed(names)}."
    return found._replace(rounds=(Round(asked.question, why, new_in(found)),)) if files else found


def _best_first(asked: Asked) -> List[str]:
    """The files that may be searched, by what may be searched of them and nothing else."""
    rows = np.flatnonzero(asked.rows)
    if not len(rows):
        return []
    parts: Dict[Tuple[str, ...], List[int]] = {}  # a file, or the headings of a section behind it
    for at, row in enumerate(rows.tolist()):
        under = asked.passages.headings[row]
        for depth in range(len(under) + 1):
            parts.setdefault((asked.passages.documents[row], *under[:depth]), []).append(at)
    vectors = asked.passages.vectors[rows]
    question = asked.vectorise([asked.question], of="question")[0]
    alike: Dict[str, float] = {}
    for (doc, *headings), within in parts.items():
        if headings and len(within) < SECTION:
            continue
        whole = vectors[within].sum(axis=0)
        long = float(np.linalg.norm(whole))
        # A file whose passages have no vectors yet is like nothing.
        alike[doc] = max(alike.get(doc, -1.0), float(whole @ question) / long if long else -1.0)
    return sorted(alike, key=lambda doc: -alike[doc])


def _name(asked: Asked, doc: str) -> str:
    row = next(row for row in np.flatnonzero(asked.rows).tolist() if asked.passages.documents[row] == doc)
    return asked.passages.facts[row].get("name") or "a file without a name"
