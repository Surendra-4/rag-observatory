"""
Vectors for ``how-small.ts``: research papers cut into passages, and the questions people asked about them.

Downloads the development set of QASPER (281 papers, CC BY 4.0), cuts every paper as the product cuts a file, and
turns each passage and each question into a vector with the product's own model. A question that several people
asked in the same words is taken once.

    python scripts/fetch_models.py
    python scripts/findings/how_small_vectors.py FOLDER

FOLDER gets ``passages.f32`` and ``questions.f32``, 384 little-endian float32 numbers a row and both in the order of
the papers, and ``vectors.json``: how many rows belong to each paper, and what made them.
"""

from __future__ import annotations

import io
import json
import sys
import tarfile
import time
from pathlib import Path
from typing import Any, Dict, List

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / "scripts")]  # a script finds only the modules beside it

from fetch_models import MODELS, fetch

from src.chunker import TextChunker
from src.onnx_models import OnnxSentenceModel

SOURCE = "https://qasper-dataset.s3.us-west-2.amazonaws.com/qasper-train-dev-v0.3.tgz"
CHECKSUM = "a28fdf966db827bcee3d873107d6b6669864fb7ca8fbf73a192f5e39191bdb5a"
PART = "qasper-dev-v0.3.json"
#: What the product cuts by unless told otherwise.
PASSAGE_SIZE, OVERLAP = 500, 50


def text_of(paper: Dict[str, Any]) -> str:
    """The paper as one text: the heading of each section and its paragraphs, with an empty line between them."""
    parts = [part for section in paper["full_text"] for part in (section["section_name"], *section["paragraphs"])]
    return "\n\n".join(part for part in parts if part)


def main(folder: Path) -> None:
    started = time.monotonic()
    archive, _ = fetch(SOURCE, CHECKSUM, 0.0)
    with tarfile.open(fileobj=io.BytesIO(archive)) as files:
        member = files.extractfile(PART)
        assert member is not None  # the checksum says that it is there
        papers: Dict[str, Dict[str, Any]] = json.load(member)

    cutter = TextChunker(chunk_size=PASSAGE_SIZE, overlap=OVERLAP)
    passages: List[str] = []
    questions: Dict[str, str] = {}
    rows = []
    for paper in papers.values():
        cut = cutter.cut(text_of(paper))
        known = len(questions)
        for asked in paper["qas"]:
            question = asked["question"].strip()
            questions.setdefault(question.lower(), question)
        passages += cut
        rows.append({"passages": len(cut), "questions": len(questions) - known})

    model = OnnxSentenceModel(ROOT / "models" / "embedder")
    folder.mkdir(parents=True, exist_ok=True)
    for name, texts in (("passages", passages), ("questions", list(questions.values()))):
        model.encode(texts).astype("<f4").tofile(folder / f"{name}.f32")
    made = {
        "data": {
            "name": "QASPER",
            "what": f"{len(papers)} research papers about language technology, cut into {len(passages):,} passages, and "
                    f"{len(questions):,} questions about them, asked by people who had read only the title and the abstract.",
            "license": "CC BY 4.0",
            "source": "https://allenai.org/data/qasper",
            "version": f"0.3, development set, sha256 {CHECKSUM}",
        },
        "models": {"embedding": f"{MODELS['embedder'][0]}, revision {MODELS['embedder'][1][:7]}, in ONNX Runtime"},
        "settings": {"passage size": PASSAGE_SIZE, "overlap": OVERLAP},
        "papers": rows,
        "seconds": round(time.monotonic() - started),
    }
    (folder / "vectors.json").write_text(json.dumps(made, indent=1) + "\n", encoding="utf-8")
    print(f"{len(papers)} papers, {len(passages)} passages, {len(questions)} questions in {made['seconds']} s")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("usage: python scripts/findings/how_small_vectors.py FOLDER")
    main(Path(sys.argv[1]))
