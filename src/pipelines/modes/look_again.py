"""
Look again if the first search was poor (*corrective RAG*).

A search was poor if none of the passages it found is as near to the question as the pipeline calls good enough. How near one
is, only its vector says: the cosine between it and the question, 1 at most, as for ``sent.nothing_below``. The score of a merge
says which passage is best and not how good it is, and a second reading has scores of its own kind (a chat model gives none at
all, so there it is the place). So the search is judged by what it found before any second reading, on one scale for all.

After a poor search the chat model puts the question in other words, once, and those are searched for. It is given the
question and nothing out of a file. If that is good, its passages are sent and the poor ones are not. If it is poor too,
nothing is sent, and the person reads that nothing in their files is near enough.
"""

from __future__ import annotations

from typing import Optional

import numpy as np

from src.pipelines.contracts import Asked, Found, Round, Straight
from src.pipelines.modes import AS_ASKED, again, ended, new_in, no_search_needed
from src.pipelines.modes.asking import A_REPLY, Model, same

RULES = (
    "A search for the question in the message found nothing good in a person’s files. Put the question in other words, so that a "
    "search can find what it asks for: use the words that a file about the matter would use, and write out what is short. Do not "
    "answer it, and do not ask for anything else than it does.\n\n" + A_REPLY + " Reply with one search, in the language of the question."
)


def find(asked: Asked, straight: Straight) -> Found:
    model = Model(asked)
    first = straight(asked.question)
    if no_search_needed(asked, first):
        return first
    near, limit = _nearest(asked, asked.question, first), asked.pipeline.steps.good_enough
    rounds = [Round(asked.question, f"{AS_ASKED} {_judged(near, limit)}", new_in(first))]
    if _good(near, limit):
        return first._replace(rounds=tuple(rounds))
    wanted = model.searches(RULES, asked.question, 1)
    if not wanted or same(wanted[0], asked.question):
        why = model.stopped if wanted is None else "The chat model had no other words for it."
        return first._replace(rounds=ended(rounds, why), stopped=model.ended)
    second, problem = again(straight, wanted[0])
    if second is None:
        return first._replace(rounds=ended(rounds, problem))
    near = _nearest(asked, wanted[0], second)
    rounds.append(Round(wanted[0], f"The question in other words, by the chat model. {_judged(near, limit)}", new_in(second, [first])))
    if _good(near, limit):
        return second._replace(rounds=tuple(rounds))
    return Found(second.hits or first.hits, [], ended(rounds, "So nothing is sent."))


def _nearest(asked: Asked, question: str, found: Found) -> Optional[float]:
    """How near the nearest of all that was found is, wherever a second reading has put it. None: nothing was found."""
    if not found.hits:
        return None
    vector = asked.vectorise([question], of="question")[0]
    return float(np.max(asked.passages.vectors[[hit.row for hit in found.hits]] @ vector))


def _good(near: Optional[float], limit: float) -> bool:
    return near is not None and (near >= limit or not limit)  # the nearest of a very small library can be under 0


def _judged(near: Optional[float], limit: float) -> str:
    if near is None:
        return "It found nothing."
    if not limit:
        return f"The nearest passage is at {near:.3f}, where 1 would say the same. This pipeline takes any search that finds something as good."
    return f"The nearest passage is at {near:.3f}, where 1 would say the same, and good enough is {limit:g} or more."
