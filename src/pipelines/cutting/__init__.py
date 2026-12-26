"""
The ways of cutting a text into passages.

* :mod:`~src.pipelines.cutting.length`     after so many characters
* :mod:`~src.pipelines.cutting.sentences`  whole sentences, as the site cuts every file
* :mod:`~src.pipelines.cutting.breaks`     at the largest break
* :mod:`~src.pipelines.cutting.headings`   a section is a passage
* :mod:`~src.pipelines.cutting.meaning`    where the subject changes
* :mod:`~src.pipelines.cutting.large`      large pieces around any of these
* :mod:`~src.pipelines.cutting.in_front`   what the model reads before a passage
* :mod:`~src.pipelines.cutting.text`       what all of them share: places, headings, and where no cut may be made

All of them take a time that grows with the length of the text, and no way loses a character: the passages of a segment,
one after the other, hold all of its ink, each from where the one before it ended or, with an overlap, a little earlier.
"""

from __future__ import annotations

from typing import Any, Callable, List

from src.pipelines import registry
from src.pipelines.contracts import Cuts, Refused, Segment, Vectorise
from src.pipelines.cutting import large
from src.pipelines.cutting.text import sizes
from src.pipelines.registry import Problem
from src.pipelines.spec import Cutting


def cut_up(segment: Segment, cutting: Cutting, vectorise: Vectorise) -> Cuts:
    """The passages of a segment, cut as ``cutting`` says, with their places in the ink of its text. Only a cut by meaning
    calls ``vectorise``. Raises ``Refused`` for sizes that do not go together."""
    if cutting.large is not None:
        return registry.BY_ID["cutting.large"].load()(segment, cutting, vectorise)
    return Cuts(registry.BY_ID[f"cutting.{cutting.by}"].load()(segment, cutting, vectorise))


def problems(cutting: Cutting) -> List[Problem]:
    """What :func:`cut_up` refuses whatever the text is, each with its setting: sizes that do not go together. The schema takes
    each of them by itself."""
    asked: List[Callable[[Cutting], Any]] = []
    if "cutting.overlap" in registry.BY_ID[f"cutting.{cutting.by}"].reads:
        asked.append(sizes)
    if cutting.large is not None:
        asked.append(large.size_of)
    found = []
    for of in asked:
        try:
            of(cutting)
        except Refused as exc:
            found.append(Problem((exc.details or {})["field"], exc.message))
    return found
