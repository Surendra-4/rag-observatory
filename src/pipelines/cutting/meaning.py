"""
Cutting where the subject changes (*semantic chunking*): each sentence becomes a vector, and a cut is made where what comes
next is much less like what came before than it is elsewhere in the text.

At every place between two sentences, the two before it are compared with the two after it. ``Cutting.jump`` says how
large a difference has to be: 95 means larger than at 95 of 100 places of the same segment. What is still longer than a
passage is cut at the largest differences that are left in it. A sentence that is longer, or a table, is taken in parts
first: lines, or words.

LlamaIndex's ``SemanticSplitterNodeParser(breakpoint_percentile_threshold=95, buffer_size=1)`` is the model for this, with
two differences. It turns each sentence into a vector together with its two neighbours, so every sentence is read three
times; here it is read once, and the vectors of neighbours are added. And it has no longest and no shortest passage.
"""

from __future__ import annotations

import re
from bisect import bisect, insort
from typing import List, NamedTuple, Optional

import numpy as np

from src.pipelines.contracts import Piece, Segment, Vectorise
from src.pipelines.cutting.breaks import in_whole_sentences
from src.pipelines.cutting.text import Span, Text
from src.pipelines.spec import Cutting

#: A sentence shorter than this goes together with the next, so a text takes at most one vector for so many characters.
SENTENCE = 100
#: No jump makes a passage shorter than this.
SHORTEST = 200

#: As in src/chunker.py, and wherever a line is empty.
_END = re.compile(r"(?<=[.!?])\s+|(?<=[。！？])\s*|\n[^\S\n]*\n\s*")


def most_vectors(characters: int) -> int:
    """How many vectors cutting a segment of so many characters asks for at most."""
    return characters // SENTENCE + 1


#: Cutting so many characters by meaning takes no longer than making the vector of one passage of the site's own cut. Measured
#: three times with one thread over texts of this repository: one for 379, 405 and 437 characters.
PASSAGE = 350


def as_passages(characters: int) -> int:
    """What cutting so many characters by meaning costs, in passages made: for whoever counts what the server may do in a day.
    The passages it ends with are not in it."""
    return max(1, -(-characters // PASSAGE))


def cut(segment: Segment, cutting: Cutting, vectorise: Vectorise) -> List[Piece]:
    size, read = cutting.size, Text(segment)
    sentences = _sentences(read, size)
    shortest = min(SHORTEST, size // 2)
    if not sentences or sentences[-1].end - sentences[0].start < 2 * shortest:
        return read.pieces([Span(0, len(read.text), 0)])  # too short for two passages
    jumps = _jumps(vectorise([read.text[sentence.start:sentence.end] for sentence in sentences])) if len(sentences) > 1 else np.zeros(0)
    found: List[Span] = []
    for each in _cut_at(jumps, sentences, cutting.jump, size, shortest):
        found += [each] if each.end - each.start <= size else in_whole_sentences(read, each.start, each.end, size, 0)
    return read.pieces(found)


# --------------------------------------------------------------------------- #
# Sentences
# --------------------------------------------------------------------------- #


class _Sentence(NamedTuple):
    start: int
    end: int
    last: bool = False  # of its paragraph


def _sentences(read: Text, longest: int) -> List[_Sentence]:
    """The sentences of a text, in order, without the white space between them. Each has at least ``SENTENCE`` characters,
    unless there is only one: short ones are taken together, with others of their paragraph if there are any."""
    found: List[_Sentence] = []
    start: Optional[int] = None
    beside = False  # whether the last one found stands in the same paragraph
    end = 0
    for each in _as_they_are(read, longest):
        if start is not None and found and each.end - start > longest >= end - found[-1].start:
            found[-1], start = _Sentence(found[-1].start, end), None  # there is more room in the one before
        start = each.start if start is None else start
        if each.end - start >= SENTENCE:
            found.append(_Sentence(start, each.end))
            start, beside = None, not each.last
        elif each.last and beside:
            found[-1] = _Sentence(found[-1].start, each.end)
            start, beside = None, False
        end = each.end
    if start is not None:
        begun = found.pop().start if found else start
        found.append(_Sentence(begun, end))
    return found


def _as_they_are(read: Text, longest: int) -> List[_Sentence]:
    found: List[_Sentence] = []
    start = read.next_ink(0)
    ends = [(match.start(), match.end(), match.group().count("\n") > 1) for match in _END.finditer(read.text, start)]
    for end, after, last in [*ends, (len(read.text), len(read.text), True)]:
        length = len(read.text[start:end].rstrip())
        if length > longest:
            parts = read.pieces(in_whole_sentences(read, start, end, longest, 0))
            found += [_Sentence(*read.span_of(piece)) for piece in parts]
        elif length:
            found.append(_Sentence(start, start + length))
        if found and last:
            found[-1] = found[-1]._replace(last=True)
        start = after
    return found


# --------------------------------------------------------------------------- #
# Jumps
# --------------------------------------------------------------------------- #


def _jumps(vectors: np.ndarray) -> np.ndarray:
    """How unlike the two sentences before each place between sentences are to the two after it: 1 less their cosine."""
    pairs = vectors[:-1] + vectors[1:]
    before, after = np.vstack([vectors[:1], pairs[:-1]]), np.vstack([pairs[1:], vectors[-1:]])
    lengths = np.linalg.norm(before, axis=1) * np.linalg.norm(after, axis=1)
    return 1 - (before * after).sum(axis=1) / np.maximum(lengths, 1e-12)


def _cut_at(jumps: np.ndarray, sentences: List[_Sentence], jump: int, size: int, shortest: int) -> List[Span]:
    """The passages, from one cut to the next. The largest jump comes first, so each cut is made in the passage that the
    larger ones left, and a place that is passed over once would be passed over later too."""
    cuts = [0, len(sentences)]  # in order: the numbers of the sentences that passages begin with, and the end
    largest = np.argsort(-jumps, kind="stable")
    high = np.percentile(jumps, jump) if len(largest) else 0.0
    for keep in (shortest, 0):
        for n in map(int, largest):
            place = bisect(cuts, n + 1)
            if cuts[place - 1] == n + 1:
                continue  # it is one already
            first, last = sentences[cuts[place - 1]].start, sentences[cuts[place] - 1].end
            too_long = last - first > size
            sides = min(sentences[n].end - first, last - sentences[n + 1].start)
            if sides >= keep and (too_long or keep and jumps[n] > high):
                insort(cuts, n + 1)
    return [Span(sentences[a].start, sentences[b - 1].end, sentences[a].start) for a, b in zip(cuts, cuts[1:])]
