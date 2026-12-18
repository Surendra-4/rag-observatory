"""
Sparse keyword retrieval using BM25.

The corpus is a list of strings, or of dicts with ``"text"`` and optional
``"chunk_id"`` / ``"metadata"``. Text is NFC-normalized before tokenization.
``use_stemmer=False`` (multilingual profiles) drops the Snowball stemmer and
English stopwords, so no English morphology is applied to other languages.
"""

from __future__ import annotations

import unicodedata
from typing import Any, Collection, Dict, List, Optional, Sequence, Union

import bm25s
import Stemmer

from src.config import get_settings
from src.logging_setup import get_logger

logger = get_logger(__name__)

CorpusEntry = Union[str, Dict[str, Any]]


def _nfc(text: str) -> str:
    return unicodedata.normalize("NFC", text)


class BM25Retriever:
    def __init__(
        self,
        corpus: Sequence[CorpusEntry],
        language: Optional[str] = None,
        use_stemmer: Optional[bool] = None,
    ):
        cfg = get_settings().bm25
        self.language = language or cfg.language
        self.use_stemmer = cfg.use_stemmer if use_stemmer is None else use_stemmer

        texts: List[str] = []
        chunk_ids: List[Optional[str]] = []
        metadatas: List[Optional[Dict[str, Any]]] = []

        for entry in corpus:
            if isinstance(entry, str):
                texts.append(entry)
                chunk_ids.append(None)
                metadatas.append(None)
            elif isinstance(entry, dict):
                if "text" not in entry:
                    raise ValueError("Corpus dict entries must include a 'text' key")
                texts.append(entry["text"])
                chunk_ids.append(entry.get("chunk_id"))
                metadatas.append(entry.get("metadata"))
            else:
                raise TypeError(f"Unsupported corpus entry type: {type(entry).__name__}")

        logger.debug(
            "Initializing BM25Retriever lang=%s use_stemmer=%s docs=%d",
            self.language, self.use_stemmer, len(texts),
        )

        self.stemmer = Stemmer.Stemmer(self.language) if self.use_stemmer else None

        # Index normalized text; keep the original for display.
        normalized = [_nfc(t) for t in texts]
        tokens = self._tokenize(normalized)
        self.retriever = bm25s.BM25()
        self.retriever.index(tokens)

        self.corpus: List[str] = texts
        self._chunk_ids: List[Optional[str]] = chunk_ids
        self._metadatas: List[Optional[Dict[str, Any]]] = metadatas

    def _tokenize(self, text_or_texts):
        if self.use_stemmer:
            return bm25s.tokenize(text_or_texts, stemmer=self.stemmer, show_progress=False)
        return bm25s.tokenize(
            text_or_texts, stemmer=None, stopwords=None, show_progress=False
        )

    def search(self, query: str, k: int = 5, doc_ids: Optional[Collection[str]] = None) -> List[Dict[str, Any]]:
        """
        Retrieve top-k matches.

        Each result dict includes ``text``, ``score``, ``rank``,
        ``chunk_id`` (or None) and ``metadata`` (or None).

        ``doc_ids`` keeps only chunks of those documents; ranks then count
        within them. Scores still use word statistics from the whole corpus.
        """
        if not self.corpus or (doc_ids is not None and not doc_ids):
            return []
        qt = self._tokenize(_nfc(query))
        reach = len(self.corpus) if doc_ids is not None else min(k, len(self.corpus))
        docs, scores = self.retriever.retrieve(qt, k=reach)
        results: List[Dict[str, Any]] = []
        for i in range(docs.shape[1]):
            idx = int(docs[0, i])
            score = float(scores[0, i])
            if score <= 0:
                continue
            if doc_ids is not None and (self._metadatas[idx] or {}).get("document_id") not in doc_ids:
                continue
            results.append(
                {
                    "text": self.corpus[idx],
                    "score": score,
                    "rank": len(results) + 1,
                    "chunk_id": self._chunk_ids[idx],
                    "metadata": self._metadatas[idx],
                }
            )
            if len(results) == k:
                break
        return results
