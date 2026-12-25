"""The files and the questions that the retrieval findings are measured on.

Three public sets, each with questions whose answers someone marked in the text:

* ``wikipedia()``: SQuAD 1.1. People wrote the questions while they looked at the paragraph with the answer.
* ``papers()``: Qasper. People asked about a research paper of which they had seen the title and the abstract.
* ``claims()``: SciFact. Claims taken from papers that cite an abstract, and the sentences there that settle them.

None of it is kept in the repository. Each set is downloaded from where its makers put it, checked against a fixed
checksum, and kept under ``var/findings``, which git ignores. ``README.md`` beside this file says why these three.
"""

from __future__ import annotations

import hashlib
import io
import json
import tarfile
from pathlib import Path
from typing import Any, Dict, Iterator, List, NamedTuple, Optional, Sequence, Tuple

from scripts.fetch_models import fetch

ROOT = Path(__file__).resolve().parents[2]
KEPT = ROOT / "var" / "findings"


class Mark(NamedTuple):
    """Words that someone marked as the answer: the ``document`` they stand in, by its number, and from where to
    where, counted in characters that are not whitespace. The chunker changes whitespace and nothing else, so this
    count means the same in a passage as in its document."""

    document: int
    start: int
    end: int


class Document(NamedTuple):
    name: str
    text: str


class Question(NamedTuple):
    text: str
    marks: Tuple[Mark, ...]  # at least one. Any of them answers the question.

    @property
    def group(self) -> int:
        """Questions about one file go together when files are drawn again for an interval."""
        return self.marks[0].document


class DataSet(NamedTuple):
    name: str  # as facts and tables call it
    about: Dict[str, str]  # its entry in ``made.data`` of a results file
    documents: Sequence[Document]
    questions: Sequence[Question]
    one_file: bool = False  # each question is asked of its own file alone, as "Ask about this file" does


class Source(NamedTuple):
    file: str  # what it is called under ``var/findings``
    url: str
    sha256: str


SQUAD = Source(
    "squad-dev-v1.1.json", "https://rajpurkar.github.io/SQuAD-explorer/dataset/dev-v1.1.json",
    "95aa6a52d5d6a735563366753ca50492a658031da74f301ac5238b03966972c9",
)
QASPER = Source(
    "qasper-train-dev-v0.3.tgz", "https://qasper-dataset.s3.us-west-2.amazonaws.com/qasper-train-dev-v0.3.tgz",
    "a28fdf966db827bcee3d873107d6b6669864fb7ca8fbf73a192f5e39191bdb5a",
)
SCIFACT = Source(
    "scifact.tar.gz", "https://scifact.s3-us-west-2.amazonaws.com/release/latest/data.tar.gz",
    "11c621288d41ac144d29b13b0f8503b3820b7d6e8b1f6ff24dff335c196d76be",
)


def ink(text: str) -> str:
    """The characters of a text that are not whitespace."""
    return "".join(text.split())


def mark(document: int, text: str, start: int, end: int) -> Mark:
    """The mark for ``text[start:end]``, where ``text`` is that of the document."""
    before = len(ink(text[:start]))
    return Mark(document, before, before + len(ink(text[start:end])))


def wikipedia() -> DataSet:
    """Each article's paragraphs as one file, and every question about them."""
    documents: List[Document] = []
    questions: List[Question] = []
    for number, article in enumerate(json.loads(_downloaded(SQUAD))["data"]):
        paragraphs = [paragraph["context"] for paragraph in article["paragraphs"]]
        text = "\n\n".join(paragraphs)
        for start, paragraph in zip(_starts(paragraphs, "\n\n"), article["paragraphs"]):
            for asked in paragraph["qas"]:
                spans = {(start + answer["answer_start"], len(answer["text"])) for answer in asked["answers"]}
                marks = tuple(mark(number, text, at, at + length) for at, length in sorted(spans))
                questions.append(Question(asked["question"].strip(), marks))
        documents.append(Document(article["title"], text))
    return DataSet("wikipedia", {
        "name": "SQuAD 1.1, development set",
        "what": f"{len(documents)} Wikipedia articles, each joined into one file, and all {len(questions):,} questions about "
                "them. People wrote the questions while looking at the paragraph with the answer, and marked the answer.",
        "license": "CC BY-SA 4.0",
        "source": "https://rajpurkar.github.io/SQuAD-explorer/",
        "version": f"1.1, sha256 {SQUAD.sha256}",
    }, documents, questions)


def papers() -> DataSet:
    """Research papers, and the questions about them that are answered by words of the paper itself."""
    documents: List[Document] = []
    questions: List[Question] = []
    for paper in json.loads(_member(_downloaded(QASPER), "qasper-dev-v0.3.json")).values():
        text = "\n\n".join(filter(None, _parts_of(paper)))
        asked = []
        for entry in paper["qas"]:
            marks = {found for answer in entry["answers"] for found in _marked(len(documents), text, answer["answer"])}
            if marks:
                asked.append(Question(entry["question"].strip(), tuple(sorted(marks))))
        if asked:
            documents.append(Document(paper["title"], text))
            questions.extend(asked)
    return DataSet("papers", {
        "name": "Qasper 0.3, development set",
        "what": f"{len(documents)} research papers on language processing, and the {len(questions)} questions about them that "
                "are answered by words of the paper. People asked after seeing its title and abstract; others answered, and "
                "marked where the answer stands. Each question is asked of its own paper alone.",
        "license": "CC BY 4.0",
        "source": "https://allenai.org/data/qasper",
        "version": f"0.3, sha256 {QASPER.sha256}",
    }, documents, questions, one_file=True)


def claims() -> DataSet:
    """Abstracts, each a small file, and claims with the sentences that support or contradict them."""
    archive = _downloaded(SCIFACT)
    documents: List[Document] = []
    sentences: Dict[str, List[Mark]] = {}  # of each abstract, by its id
    for paper in _lines(_member(archive, "data/corpus.jsonl")):
        lead = f"{paper['title']}\n\n"
        text = lead + " ".join(paper["abstract"])
        starts = _starts(paper["abstract"], " ", first=len(lead))
        sentences[str(paper["doc_id"])] = [
            mark(len(documents), text, start, start + len(sentence)) for start, sentence in zip(starts, paper["abstract"])
        ]
        documents.append(Document(paper["title"], text))
    questions: List[Question] = []
    for part in ("claims_train", "claims_dev"):
        for claim in _lines(_member(archive, f"data/{part}.jsonl")):
            marks = {
                sentences[paper][number]
                for paper, reasons in claim["evidence"].items() for reason in reasons for number in reason["sentences"]
            }
            if marks:
                questions.append(Question(claim["claim"].strip(), tuple(sorted(marks))))
    return DataSet("claims", {
        "name": "SciFact, training and development sets",
        "what": f"{len(documents):,} abstracts of research papers, each a small file, and the {len(questions):,} scientific "
                "claims for which experts marked the sentences that support or contradict them. The claims were written "
                "from other papers that cite the abstract.",
        "license": "CC BY 4.0 (claims and marks), ODC-By 1.0 (abstracts)",
        "source": "https://github.com/allenai/scifact",
        "version": f"release of January 2021, sha256 {SCIFACT.sha256}",
    }, documents, questions)


def _starts(parts: Sequence[str], joint: str, first: int = 0) -> List[int]:
    """Where each part begins once they are joined."""
    starts = []
    for part in parts:
        starts.append(first)
        first += len(part) + len(joint)
    return starts


def _parts_of(paper: Dict[str, Any]) -> Iterator[Optional[str]]:
    """A paper's title, abstract, headings and paragraphs, in order."""
    yield paper["title"]
    yield paper["abstract"]
    for section in paper["full_text"]:
        yield (section["section_name"] or "").split(" ::: ")[-1]  # "Method ::: Data": a heading inside another
        yield from section["paragraphs"]


def _marked(number: int, text: str, answer: Dict[str, Any]) -> Iterator[Mark]:
    """The words of a paper that were marked as an answer. Those in a table or a picture have no place in its text.

    With the words come the paragraphs and the sentences they were taken from. They are looked for in the sentences,
    and only failing that in the paragraphs, where the same words can stand more than once."""
    paragraphs = [(text.index(paragraph), paragraph) for paragraph in answer["evidence"] if paragraph in text]
    highlighted = [*map(str.strip, answer["highlighted_evidence"])]
    sentences = [
        (start + paragraph.index(sentence), sentence)
        for start, paragraph in paragraphs for sentence in highlighted if sentence in paragraph
    ]
    for words in filter(None, map(str.strip, answer["extractive_spans"])):
        for start, part in sentences + paragraphs:
            if words in part:
                at = start + part.index(words)
                yield mark(number, text, at, at + len(words))
                break


def _downloaded(source: Source) -> bytes:
    path = KEPT / source.file
    if path.exists() and hashlib.sha256(path.read_bytes()).hexdigest() == source.sha256:
        return path.read_bytes()
    content, _ = fetch(source.url, source.sha256, 0.0)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content)
    return content


def _member(archive: bytes, name: str) -> bytes:
    with tarfile.open(fileobj=io.BytesIO(archive)) as packed:
        file = packed.extractfile(name)
        assert file is not None
        return file.read()


def _lines(content: bytes) -> Iterator[Dict[str, Any]]:
    return map(json.loads, content.splitlines())
