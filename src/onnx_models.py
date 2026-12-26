"""
Torch-free versions of the default embedding and reranking models.

Run through ONNX Runtime at about a tenth of the install size, which is what lets
the backend fit a serverless function. The embedder produces the same vectors;
the reranker uses 8-bit weights, so its scores differ slightly.
``scripts/fetch_models.py`` downloads the files into ``models/``.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple
from weakref import WeakValueDictionary

import numpy as np

#: The library's models that are in memory now, by their kind and folder: a pipeline that needs one takes it and loads no
#: second (src/pipelines/rereading/models.py).
OPEN: "WeakValueDictionary[Tuple[type, Path], _OnnxModel]" = WeakValueDictionary()


class _OnnxModel:
    max_length: int

    def __init__(self, directory: Path, threads: Optional[int] = None):
        """``threads``: how many one call takes, for a model that a pipeline brings. The library's own are opened without."""
        import onnxruntime
        from tokenizers import Tokenizer

        # What it reports to Microsoft is off by the setting in src/__init__.py, which some Windows builds ignore.
        switch_off = getattr(onnxruntime, "disable_telemetry_events", None)
        if switch_off is not None:
            switch_off()

        model = Path(directory) / "model.onnx"
        if not model.exists():
            raise FileNotFoundError(f"{model} is missing. Run: python scripts/fetch_models.py")
        self._tokenizer = Tokenizer.from_file(str(model.with_name("tokenizer.json")))
        self._tokenizer.enable_truncation(self.max_length)
        self._tokenizer.enable_padding()
        if threads is None:
            self._session = onnxruntime.InferenceSession(str(model), providers=["CPUExecutionProvider"])
            OPEN[type(self), Path(directory)] = self
        else:
            options = onnxruntime.SessionOptions()
            options.intra_op_num_threads = threads
            self._session = onnxruntime.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])
        self._inputs = [i.name for i in self._session.get_inputs()]

    def _run(self, batch: Sequence[Any]) -> Tuple[np.ndarray, np.ndarray]:
        """Return ``(attention_mask, model output)`` for texts or text pairs."""
        encoded = self._tokenizer.encode_batch(list(batch))
        feed: Dict[str, np.ndarray] = {
            "input_ids": np.array([e.ids for e in encoded], dtype=np.int64),
            "attention_mask": np.array([e.attention_mask for e in encoded], dtype=np.int64),
            "token_type_ids": np.array([e.type_ids for e in encoded], dtype=np.int64),
        }
        return feed["attention_mask"], self._session.run(None, {name: feed[name] for name in self._inputs})[0]

    def _batched(self, items: Sequence[Any], batch_size: int, size) -> Any:
        """Yield ``(indices, batch)``, similar lengths together to limit padding."""
        order = sorted(range(len(items)), key=lambda i: -size(items[i]))
        for start in range(0, len(order), batch_size):
            indices = order[start:start + batch_size]
            yield indices, [items[i] for i in indices]


class OnnxSentenceModel(_OnnxModel):
    """Drop-in for the parts of ``SentenceTransformer`` that ``Embedder`` uses."""

    max_length = max_seq_length = 256
    # The texts of a batch are filled up to the longest of them, which is work for nothing: on one
    # processor, passages take a tenth less time in batches of 8 than in batches of 32, and less memory.
    best_batch_size = 8

    def get_sentence_embedding_dimension(self) -> int:
        return self._session.get_outputs()[0].shape[-1]

    def encode(self, texts: List[str], batch_size: int = best_batch_size, normalize_embeddings: bool = True, **_: Any) -> np.ndarray:
        out = np.zeros((len(texts), self.get_sentence_embedding_dimension()), dtype=np.float32)
        for indices, batch in self._batched(texts, batch_size, len):
            out[indices] = self._pooled(*self._run(batch))
        if normalize_embeddings and len(texts):
            out /= np.linalg.norm(out, axis=1, keepdims=True)
        return out

    def _pooled(self, mask: np.ndarray, hidden: np.ndarray) -> np.ndarray:
        """A vector for each text out of those of its word pieces: here their mean."""
        weights = mask[..., None]
        return (hidden * weights).sum(1) / weights.sum(1)


class OnnxFirstPieceModel(OnnxSentenceModel):
    """For models of the BGE family. They are trained to say what a text means in its first word piece, and read twice
    as many. With 8-bit weights a vector depends a little on the texts of its batch, so each text is read alone."""

    max_length = max_seq_length = 512
    best_batch_size = 1

    def _pooled(self, mask: np.ndarray, hidden: np.ndarray) -> np.ndarray:
        return hidden[:, 0]


class OnnxCrossEncoder(_OnnxModel):
    """Drop-in for the parts of ``CrossEncoder`` that the reranker uses."""

    max_length = 512

    def predict(self, pairs: Sequence[Tuple[str, str]], batch_size: int = 32, **_: Any) -> np.ndarray:
        out = np.zeros(len(pairs), dtype=np.float32)
        for indices, batch in self._batched(pairs, batch_size, lambda p: len(p[1])):
            out[indices] = self._run(batch)[1][:, 0]
        return out
