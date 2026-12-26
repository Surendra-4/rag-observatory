"""
What each option of a pipeline becomes in another library.

* ``same``  a part of that library does it, and does what the site does
* ``own``   the library has nothing that does the same: a function of ours goes along, and does what the site does
* ``near``  what is in the file comes close; ``says`` tells, in a sentence that goes into the file, what differs

``tests/test_pipelines_export.py`` fails for an option of the registry without a row. Where every row of a pipeline is
``same`` or ``own``, the CI job "export" runs the file with the real library and holds what it finds against the site.
"""

from __future__ import annotations

from typing import Dict, List, Literal, Mapping, NamedTuple, get_args

from src.pipelines import registry
from src.pipelines.spec import Pipeline

Target = Literal["langchain", "llamaindex"]
TARGETS = get_args(Target)


class How(NamedTuple):
    status: Literal["same", "near", "own"]
    by: str = ""  # what does it: the name of a class of the library, "" for a function in the file
    says: str = ""  # of one that is near: what differs, for a person


class Row(NamedTuple):
    name: str  # in plain words
    langchain: How
    llamaindex: How


OWN = How("own")


def _near(says: str, by: str = "") -> How:
    return How("near", by, says)


def _both(name: str, how: How) -> Row:
    return Row(name, how, how)


#: What people who build such pipelines call it (``frontend/src/lib/pipelines/words.ts`` has the same).
HEADERS = "contextual chunk headers"
_HELD_TO_ITS_FORM = (
    "The request to the chat model is the site's own, word for word. But the site also has the provider hold the reply to its form, and here only "
    "the words ask for that. A reply in another form is dropped, on both sides."
)
_ROUNDED = (
    "The site reads with a copy of this model whose numbers are rounded to 8 bits, and this file with the model as it was "
    "published. Scores that lie close together can change places."
)

ROWS: Mapping[str, Row] = {
    "cleaning.tidy": _both("The text tidied", OWN),
    "cleaning.repeated_lines": _both("Repeated lines left out", OWN),
    "cleaning.column_names": _both("Column names before each value", OWN),
    "cleaning.hide": _both("Personal details hidden", OWN),
    "facts.from_the_file": _both("What is known of a file", OWN),
    "facts.in_the_text": _both("Years found in the text", OWN),
    # Nothing in a pipeline chooses these two, so they never stand in a file.
    "changed_file.replace": _both("A changed file takes the place of the old one", How("same", "the folder, which is read anew at each start")),
    "changed_file.keep_both": _both("A changed file is kept beside the old one", _near(
        "The folder is read as it is: an older version is searched only if its file is still there.")),
    "cutting.length": _both("Cut by length", OWN),
    "cutting.sentences": _both("Whole sentences", OWN),
    "cutting.breaks": Row(
        "Cut at the largest break", How("same", "RecursiveCharacterTextSplitter"),
        How("same", "LangchainNodeParser over RecursiveCharacterTextSplitter"),
    ),
    "cutting.headings": _both("Cut at headings", OWN),
    "cutting.meaning": _both("Cut where the subject changes", OWN),
    "cutting.large": _both("Search small, send large", OWN),
    "vectors.minilm": Row(
        "Vectors by all-MiniLM-L6-v2", How("same", "HuggingFaceEmbeddings"), How("same", "SentenceTransformer in a BaseEmbedding"),
    ),
    "vectors.bge_small": Row(
        "Vectors by bge-small", _near(_ROUNDED, "HuggingFaceEmbeddings"), _near(_ROUNDED, "SentenceTransformer in a BaseEmbedding"),
    ),
    "vectors.any_other": Row(
        "Vectors by a model of your choice", How("same", "HuggingFaceEmbeddings"),
        How("same", "SentenceTransformer in a BaseEmbedding"),
    ),
    "vectors.name_in_front": _both(f"The name of the file read before a passage: {HEADERS}", OWN),
    "vectors.heading_in_front": _both(f"The headings read before a passage: {HEADERS}", OWN),
    "copies.exact": _both("Exact copies searched once", OWN),
    "copies.near": _both("Near copies searched once", OWN),
    "question.follow_up": _both("A follow-up restated", OWN),
    "question.clean_up": _both("The question cleaned up", OWN),
    "question.abbreviations": _both("Abbreviations written out", OWN),
    "question.route_by_rules": _both("Rules say whether to search", _near(
        "The site also knows a file by the title that a PDF or a Word file gives itself. This file goes by the names of files.")),
    "question.route_by_model": _both("The chat model says whether to search", _near(_HELD_TO_ITS_FORM)),
    "question.wordings": _both("Other wordings", _near(_HELD_TO_ITS_FORM)),
    "question.imagined": _both("An imagined answer", _near(_HELD_TO_ITS_FORM)),
    "question.wider": _both("The wider question too", _near(_HELD_TO_ITS_FORM)),
    "question.parts": _both("Split into parts", _near(_HELD_TO_ITS_FORM)),
    "searching.words": _both("Search by words", OWN),
    "searching.meaning": Row("Search by meaning", How("same", "InMemoryVectorStore"), How("same", "VectorStoreIndex")),
    "searching.both": Row(
        "Search by words and by meaning", How("own", "InMemoryVectorStore for the meaning"),
        How("own", "VectorStoreIndex for the meaning"),
    ),
    # LlamaIndex's QueryFusionRetriever counts places from 0 and holds the constant at 60.
    "searching.by_place": Row("Merged by place", How("same", "EnsembleRetriever"), OWN),
    "searching.by_score": _both("Merged by score", OWN),
    "second_reading.reader": _both("A second reading", _near(_ROUNDED, "CrossEncoder of sentence-transformers")),
    "second_reading.small_reader": _both("A second reading by the small reader", _near(_ROUNDED, "CrossEncoder of sentence-transformers")),
    "second_reading.chat_model": _both("The chat model sorts the best", _near(_HELD_TO_ITS_FORM)),
    "sent.count": _both("So many passages sent", OWN),
    "sent.characters": _both("So many characters sent", OWN),
    "sent.nothing_below": _both("Nothing sent that is too unlike the question", OWN),
    "sent.variety": _both("Not the same thing twice", OWN),
    "sent.neighbours": _both("Neighbours sent too", OWN),
    "sent.order": _both("The order they are sent in", OWN),
    "answer.instructions": _both("Your own instructions", OWN),
    "answer.helpful": _both("The chat model may add what it knows", _near(
        "The site has not settled the words for this yet. This file asks the chat model to say which sentences are not from your files.")),
    "answer.say_where_from": _both("The chat model is told where a passage is from", OWN),
    "steps.straight": _both("One search", OWN),
    "steps.files_first": _both("The best files first", OWN),
    "steps.names": _both("Rare names followed", OWN),
    "steps.look_again": _both("Looks again if it was poor", _near(_HELD_TO_ITS_FORM)),
    "steps.step_by_step": _both("Step by step", _near(_HELD_TO_ITS_FORM)),
    "steps.model_decides": _both("The chat model decides what to look for", _near(_HELD_TO_ITS_FORM)),
}


def of(pipeline: Pipeline, target: Target) -> Dict[str, How]:
    """What each option that the pipeline chooses becomes there, in the order of the stages."""
    return {option.id: getattr(ROWS[option.id], target) for option in registry.chosen(pipeline)}


def finds_the_same(pipeline: Pipeline, target: Target) -> bool:
    """Whether the file has to find what the site finds: nothing in it is only near."""
    return all(how.status != "near" for how in of(pipeline, target).values())


def without_a_row() -> List[str]:
    return [option.id for option in registry.OPTIONS if option.id not in ROWS]
