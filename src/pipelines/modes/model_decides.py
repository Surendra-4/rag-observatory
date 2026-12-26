"""
The model decides what to look for (*agentic RAG*).

The chat model has the search as its one tool. It says what to look for from the first search on, up to two things at once,
reads what came back and goes on or stops, as often as ``rounds`` allows. If it has nothing to look for, or cannot be asked,
the question is searched for as it is: an answer comes from the files or not at all.

Since the model words every search itself, the other wordings of the pipeline's stage "question" are not used here.
"""

from __future__ import annotations

from src.pipelines.contracts import Asked, Found, Straight
from src.pipelines.modes.asking import A_REPLY, MATERIAL, search_on

#: How many searches it can ask for at once: two things that are to be compared, say. Each can cost a second reading.
AT_ONCE = 2

RULES = (
    "You decide what to search for in a person’s files, so that the question at the end of the message can be answered from them. Do "
    "not write the answer.\n\n"
    f"At first nothing has been searched for, and the message is the question alone: reply with one search, or with {AT_ONCE} if the "
    "question is about two things. Later the message also holds the passages that were found so far. If they hold all that an answer "
    f"needs, or if another search would not help, reply with an empty list. If not, reply with up to {AT_ONCE} searches for what is "
    "missing, with the names and facts in them that the passages give. Write them in the language of the passages. "
    "Do not repeat a search that was made.\n\n"
    + A_REPLY + "\n\n" + MATERIAL
)


def find(asked: Asked, straight: Straight) -> Found:
    return search_on(asked, straight, RULES, at_most=AT_ONCE, question_first=False)
