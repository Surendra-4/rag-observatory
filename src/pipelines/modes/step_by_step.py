"""
Step by step (*multi-hop retrieval*).

The question is searched for as it is. Then the chat model reads what would be sent, and says what is still missing: one
search each time, as often as ``rounds`` allows. That is for questions that need two facts in a row, where only the first one
says what to look for next. Of what all the searches found, each gives its best passage in turn.
"""

from __future__ import annotations

from src.pipelines.contracts import Asked, Found, Straight
from src.pipelines.modes.asking import A_REPLY, MATERIAL, search_on

RULES = (
    "You help to find the passages that an answer needs. Do not write the answer. At the end of the message stands a question, and "
    "before it the passages that were found for it so far.\n\n"
    "If they hold all that an answer needs, or if another search would not help, reply with an empty list. If a fact is missing, "
    "reply with one search for that fact. Put the names and facts into it that the passages give: if they say who the owner of a "
    "house is, and the question is where the owner lives, search for where that person lives, by name. Write it in the language "
    "of the passages. Do not repeat a search that was made.\n\n" + A_REPLY + "\n\n" + MATERIAL
)


def find(asked: Asked, straight: Straight) -> Found:
    return search_on(asked, straight, RULES, at_most=1, question_first=True)
