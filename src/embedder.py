"""
Sentence-Transformers embedding wrapper with auto device detection and
encapsulated instruction-prefix handling.

Some multilingual models (notably the ``multilingual-e5`` family) are
*asymmetric*: queries must be prefixed ``"query: "`` and passages
``"passage: "``. That quirk is fully encapsulated here — callers express
*intent* via ``input_type="query"`` / ``"passage"`` and never learn which
model is active. For symmetric models (e.g. MiniLM, BGE-M3) the prefixes
resolve to empty strings, so the English path is byte-identical.
"""

from __future__ import annotations

from typing import Any, Iterable, Optional, Tuple, Union
from weakref import WeakValueDictionary

from src.config import ENGLISH_EMBEDDER_MODEL, PROJECT_ROOT, get_settings
from src.logging_setup import get_logger, why_not

logger = get_logger(__name__)

InputType = Optional[str]  # "query" | "passage" | None

#: The most characters of one token. The default model reads a longer word as a single unknown one.
TOKEN_CHARS = 100

#: The embedders that somebody has in memory now, by engine and model: a pipeline with the library's model takes that
#: one and loads no second (src/embedding_models.py).
OPEN: "WeakValueDictionary[Tuple[str, str], Embedder]" = WeakValueDictionary()


def as_far_as_read(text: str, tokens: Optional[int]) -> str:
    """As much of a long ``text`` as a model takes in that reads its first ``tokens``.

    The models leave out the rest themselves, but only after turning all of it into
    tokens, which takes some 300 bytes of memory for each character. Earlier versions
    stored a table or a log as one passage, however many megabytes it had.
    """
    if not tokens or len(text) <= tokens * TOKEN_CHARS:
        return text
    # A word is a token at least, and how much space there is between two makes no difference.
    return " ".join(text.split(None, tokens)[:tokens])[:tokens * TOKEN_CHARS]


def _resolve_device(preferred: Optional[str]) -> str:
    """
    Pick a device for inference.

    If ``preferred`` is set, return it as-is (caller's choice). Otherwise,
    auto-detect: CUDA → MPS (Apple Silicon) → CPU. Falls back to CPU if
    ``torch`` is unavailable for any reason.
    """
    if preferred:
        return preferred
    try:
        import torch  # local import keeps cold-start cheap when device is given

        if torch.cuda.is_available():
            return "cuda"
        if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
            return "mps"
    except Exception as exc:  # pragma: no cover - defensive
        logger.warning("torch device probe failed, falling back to cpu: %s", why_not(exc))
    return "cpu"


def _auto_prefixes(model_name: str) -> tuple[str, str]:
    """
    Infer (query_prefix, passage_prefix) from the model name.

    Only the E5 family is asymmetric among our supported models. Everything
    else is symmetric → empty prefixes. This keeps model-specific knowledge
    inside the embedder adapter, exactly one place.
    """
    name = model_name.lower()
    if "e5" in name:
        return "query: ", "passage: "
    return "", ""


class Embedder:
    """Embed texts into normalized dense vectors using sentence-transformers."""

    def __init__(
        self,
        model_name: Optional[str] = None,
        device: Optional[str] = None,
        normalize: Optional[bool] = None,
        query_prefix: Optional[str] = None,
        passage_prefix: Optional[str] = None,
        engine: Optional[str] = None,
    ):
        cfg = get_settings().embedder
        engine = engine or cfg.engine
        self.model_name = model_name or cfg.model_name
        self.device = _resolve_device("cpu" if engine == "onnx" else device or cfg.device)
        self.normalize = cfg.normalize if normalize is None else normalize

        # Prefix resolution: explicit arg > config > auto-detect.
        auto_q, auto_p = _auto_prefixes(self.model_name)
        cfg_q = cfg.query_prefix
        cfg_p = cfg.passage_prefix
        self.query_prefix = (
            query_prefix if query_prefix is not None
            else (cfg_q if cfg_q is not None else auto_q)
        )
        self.passage_prefix = (
            passage_prefix if passage_prefix is not None
            else (cfg_p if cfg_p is not None else auto_p)
        )

        logger.info(
            "Loading embedder model=%s device=%s query_prefix=%r passage_prefix=%r",
            self.model_name, self.device, self.query_prefix, self.passage_prefix,
        )
        self.model = self._load_model(engine)
        # sentence-transformers renamed this; the ONNX model and older releases have the old name.
        dimension = getattr(self.model, "get_embedding_dimension", None) or self.model.get_sentence_embedding_dimension
        self.dimension = dimension()
        self._reads: Optional[int] = getattr(self.model, "max_seq_length", None)
        logger.debug("Embedder ready: dim=%d", self.dimension)
        OPEN[engine, self.model_name] = self

    def _load_model(self, engine: str) -> Any:
        if engine == "onnx":
            if self.model_name != ENGLISH_EMBEDDER_MODEL:
                raise ValueError(f"The onnx engine only supports {ENGLISH_EMBEDDER_MODEL}, not {self.model_name}")
            from src.onnx_models import OnnxSentenceModel

            return OnnxSentenceModel(PROJECT_ROOT / "models" / "embedder")
        from sentence_transformers import SentenceTransformer

        return SentenceTransformer(self.model_name, device=self.device)

    def _prefix_for(self, input_type: InputType) -> str:
        if input_type == "query":
            return self.query_prefix
        if input_type == "passage":
            return self.passage_prefix
        return ""  # unspecified → no prefix (safe; preserves English exactly)

    def encode(
        self,
        texts: Union[str, Iterable[str]],
        batch_size: Optional[int] = None,
        show_progress: bool = True,
        input_type: InputType = None,
    ):
        """The vector of each text. ``batch_size`` is how many are worked out at once:
        without it, as many as are quickest with this engine."""
        texts = [as_far_as_read(text, self._reads) for text in ([texts] if isinstance(texts, str) else texts)]

        prefix = self._prefix_for(input_type)
        if prefix:
            texts = [prefix + t for t in texts]

        return self.model.encode(
            texts,
            batch_size=batch_size or getattr(self.model, "best_batch_size", 32),
            show_progress_bar=show_progress,
            convert_to_numpy=True,
            normalize_embeddings=self.normalize,
        )
