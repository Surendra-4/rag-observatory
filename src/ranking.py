"""
Two rules that every search of the library keeps, so that a question finds the same passages in the same order on
every machine, and a short list is the beginning of a longer one.

**Equal vectors are equally near.** The usual product of a matrix in single precision adds up in another order by where
a row stands, by the processor and by the number of threads. Of the same text in two files one then came out nearer
than the other, by a digit at the very end, and not the same one everywhere.

**Of equals the one that stands first in the library comes first.** ``numpy.argpartition`` and the usual ``argsort``
leave that to the processor and to the length of the list, and so does ``bm25s``, which picks its best with them.
"""

from __future__ import annotations

from typing import Any

import numpy as np

#: To so many decimals a product is known: more than single precision holds, and far fewer than double precision gets
#: wrong. Decimals and not digits, because of what is all but 0: there the last digit is nothing but error.
DECIMALS = 9
#: So many rows are worked on at once: they fit in the processor's cache, and a large library is never copied whole.
_ROWS = 512


def products(vectors: np.ndarray, query: Any) -> np.ndarray:
    """The inner product of each of ``vectors`` with ``query``. Of vectors of length 1 that is their cosine."""
    asked = np.asarray(query, dtype=np.float64)
    exact = np.empty(len(vectors), dtype=np.float64)
    for start in range(0, len(vectors), _ROWS):
        exact[start:start + _ROWS] = vectors[start:start + _ROWS].astype(np.float64) @ asked
    return np.round(exact, DECIMALS)


def best_first(scores: np.ndarray, most: int) -> np.ndarray:
    """Where the ``most`` highest of ``scores`` are, the highest first."""
    return np.argsort(-scores, kind="stable")[:most]
