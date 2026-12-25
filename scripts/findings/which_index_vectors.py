"""
Real vectors for the post "Which index should you build?": ``which-index.ts``, beside this file, measures with them.

The passages are the first 100,000 of the Simple English Wikipedia as Supabase has published it, in no particular
order, together with their vectors from the embedding model that this product uses. The questions are 100 that people
typed into Google (Natural Questions, the open version), every 36th of its development set, embedded here. A few of
the passages are embedded here too, to be sure that their vectors are the ones this product would give them.

    python scripts/fetch_models.py
    python scripts/findings/which_index_vectors.py FOLDER

It downloads about 300 MB, takes about two minutes, and writes to FOLDER ``passages.f32`` and ``questions.f32``
(384 little-endian float32 to a row), ``questions.txt``, and ``data.json``, which says what they are.
"""

from __future__ import annotations

import gzip
import hashlib
import itertools
import json
import sys
import urllib.request
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT))  # a script finds only the modules beside it

from src.onnx_models import OnnxSentenceModel

COUNT = 100_000
QUESTIONS = 100
MODEL = "all-MiniLM-L6-v2"

WIKIPEDIA = "https://huggingface.co/datasets/Supabase/wikipedia-en-embeddings"
WIKIPEDIA_VERSION = "a46c85b41829b8c94ec939e1402c3f45133cd717"
NATURAL_QUESTIONS = "https://github.com/google-research-datasets/natural-questions"
NATURAL_QUESTIONS_VERSION = "fb26a3073b1fe636c97302890a27b491d6530130"
NATURAL_QUESTIONS_FILE = "nq_open/NQ-open.dev.jsonl"
NATURAL_QUESTIONS_SHA256 = "f15567f38099f3615f5b8a685c0aef449c11ad90d3da3735e8d1b98115b40616"

TIMEOUT = 60  # seconds a connection may stay silent
CHECKED = 32  # passages embedded again


def passages(count: int) -> tuple[list[str], np.ndarray]:
    """The first ``CHECKED`` texts and the first ``count`` vectors. The file is read only as far as that takes."""
    texts: list[str] = []
    vectors = np.zeros((count, 384), dtype="<f4")
    with (
        urllib.request.urlopen(f"{WIKIPEDIA}/resolve/{WIKIPEDIA_VERSION}/wiki_minilm.ndjson.gz", timeout=TIMEOUT) as answer,
        gzip.GzipFile(fileobj=answer) as lines,
    ):
        for i, line in enumerate(itertools.islice(lines, count)):
            row = json.loads(line)
            vectors[i] = row[MODEL]
            if i < CHECKED:
                texts.append(row["body"])
    return texts, vectors


def questions(count: int) -> list[str]:
    owner_and_name = NATURAL_QUESTIONS.removeprefix("https://github.com/")
    url = f"https://raw.githubusercontent.com/{owner_and_name}/{NATURAL_QUESTIONS_VERSION}/{NATURAL_QUESTIONS_FILE}"
    with urllib.request.urlopen(url, timeout=TIMEOUT) as answer:
        data = answer.read()
    if hashlib.sha256(data).hexdigest() != NATURAL_QUESTIONS_SHA256:
        raise SystemExit(f"{url}: checksum mismatch, {len(data)} bytes received")
    rows = [json.loads(line)["question"] for line in data.decode().splitlines()]
    return rows[:: len(rows) // count][:count]


def main(folder: Path) -> None:
    model = OnnxSentenceModel(ROOT / "models" / "embedder")
    texts, stored = passages(COUNT)
    lengths = np.linalg.norm(stored, axis=1)
    if not np.allclose(lengths, 1, atol=1e-5):
        raise SystemExit(f"the vectors are {lengths.min()} to {lengths.max()} long, and should all be of length 1")
    alike = (model.encode(texts) * stored[:CHECKED]).sum(axis=1).min()
    if alike < 0.9999:
        raise SystemExit(f"{MODEL} gives other vectors here than in the data set: the least similar pair has {alike:.4f}")

    asked = questions(QUESTIONS)
    folder.mkdir(parents=True, exist_ok=True)
    stored.tofile(folder / "passages.f32")
    model.encode(asked).astype("<f4").tofile(folder / "questions.f32")
    (folder / "questions.txt").write_text("\n".join(asked) + "\n", encoding="utf-8")
    about = [
        {
            "name": "Simple English Wikipedia, with vectors",
            "what": f"Articles of the Simple English Wikipedia, the longer ones in pieces, each with its vector from {MODEL}. "
                    f"The first {COUNT:,} of its 224,482 passages were used. They are in no particular order.",
            "license": "MIT for the vectors, CC BY-SA for the texts",
            "source": WIKIPEDIA,
            "version": WIKIPEDIA_VERSION,
        },
        {
            "name": "Natural Questions, open version",
            "what": f"Questions that people typed into Google and that Wikipedia answers. {QUESTIONS} of the 3,610 in its "
                    f"development set were used, evenly spaced.",
            "license": "CC BY-SA 3.0",
            "source": f"{NATURAL_QUESTIONS}/tree/master/nq_open",
            "version": NATURAL_QUESTIONS_VERSION,
        },
    ]
    (folder / "data.json").write_text(json.dumps(about, indent=1) + "\n", encoding="utf-8")
    print(f"{len(stored):,} passages and {len(asked)} questions in {folder}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("usage: python scripts/findings/which_index_vectors.py FOLDER")
    main(Path(sys.argv[1]))
