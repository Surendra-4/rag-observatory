"""
The models that make the vectors of a pipeline of one's own, by the id in ``Vectors.model``.

The library has one model, and every vector of it is stored beside those of everybody's files. What comes from here goes
into the set of passages that belongs to a pipeline, which has a matrix of its own, and never into the library. The two
must not meet: a vector of bge-small has as many numbers as one of MiniLM, so nothing about it would show the mistake.

* ``all-MiniLM-L6-v2`` is the library's own. Where the library has it in memory, that one is used.
* ``bge-small-en-v1.5`` reads twice as far. Its files come with ``python scripts/fetch_models.py bge_small``.
* Any other model of sentence-transformers, by its name on Hugging Face, on a computer of one's own that has it already.
  None is ever downloaded because a pipeline names it.

A model that the library does not have open is an *extra* one. It is kept in memory for the next call, as long as there are
places (:func:`places`), and goes when nobody has asked for it for some minutes (:data:`beside`). The second readers share
those places (``src/pipelines/rereading/models.py``), and ``src/pipelines/extra_models.py`` says whether a pipeline fits
into them. An extra model works with one thread for each call: more give the same numbers, bit for bit, for several times
the processor time, because they wait for each other at full speed.
"""

from __future__ import annotations

import ctypes
import re
import sys
import threading
import time
from collections import OrderedDict
from importlib.util import find_spec
from pathlib import Path
from typing import Any, Callable, List, Literal, NamedTuple, Optional, Sequence

import numpy as np

from src.config import ENGLISH_EMBEDDER_MODEL, PROJECT_ROOT, Settings, get_settings
from src.embedder import OPEN, Embedder, _auto_prefixes
from src.logging_setup import get_logger, why_not
from src.pipelines.contracts import Refused, Vectorise

logger = get_logger(__name__)

BGE_SMALL = "bge-small-en-v1.5"
#: What the BGE models for English are trained to read in front of a question, and never in front of a passage.
INSTRUCTION = "Represent this sentence for searching relevant passages: "
_ENGLISH_BGE = re.compile(r"\bbge-(small|base|large)-en\b", re.IGNORECASE)

#: Seconds until a model that nobody asks for goes out of memory.
UNUSED_S = 300


# --------------------------------------------------------------------------- #
# The extra models in memory
# --------------------------------------------------------------------------- #


def places(settings: Optional[Settings] = None) -> int:
    """How many extra models this server keeps in memory. One pipeline can need two."""
    return (settings or get_settings()).pipelines.extra_models


class _Held(NamedTuple):
    model: Any
    asked_for: float  # when, by ``time.monotonic``


class Beside:
    """The extra models: as many as there are :func:`places`, beside those that the library has in memory.

    One more takes the place of the one that was asked for longest ago, which goes before the new one comes. A call that is
    still working with the old one keeps it until it is done, so that nobody waits for a set of passages that somebody else
    is making.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._held: "OrderedDict[str, _Held]" = OrderedDict()  # asked for longest ago first
        self._watched = False

    def get(self, name: str, load: Callable[[], Any]) -> Any:
        """The model called ``name``, from ``load`` if it is not there."""
        with self._lock:
            held = self._held.pop(name, None)
            if held is None:
                while len(self._held) >= places():
                    self._held.popitem(last=False)
            model = load() if held is None else held.model
            self._held[name] = _Held(model, time.monotonic())
            self._watch(UNUSED_S)
            return model

    def has(self, model: Any) -> bool:
        with self._lock:
            return any(held.model is model for held in self._held.values())

    def let_go(self) -> None:
        with self._lock:
            self._held.clear()
        _give_back()

    def _look(self) -> None:
        with self._lock:
            self._watched = False
            now, before = time.monotonic(), len(self._held)
            while self._held:
                left = next(iter(self._held.values())).asked_for + UNUSED_S - now
                if left > 0:
                    self._watch(left)
                    break
                self._held.popitem(last=False)
            gone = before - len(self._held)
        if gone:
            _give_back()

    def _watch(self, seconds: float) -> None:
        if not self._watched:
            timer = threading.Timer(seconds, self._look)
            timer.daemon = True  # it must not keep a server from ending
            timer.start()
            self._watched = True


def _give_back() -> None:
    """The C library keeps what is freed for the next time, and with it all of the 85 MB that bge-small took. This gives it
    back to the system."""
    trim = getattr(ctypes.CDLL(None), "malloc_trim", None) if sys.platform == "linux" else None  # glibc has it, others may not
    if trim is not None:
        trim(0)


beside = Beside()


# --------------------------------------------------------------------------- #
# The models
# --------------------------------------------------------------------------- #


class _BgeSmall(Embedder):
    """From its 8-bit file, with either engine: the same model on the hosted site and on a computer of one's own."""

    def __init__(self) -> None:
        super().__init__(BGE_SMALL, normalize=True, query_prefix=INSTRUCTION, passage_prefix="", engine="onnx")

    def _load_model(self, engine: str) -> Any:
        from src.onnx_models import OnnxFirstPieceModel

        return OnnxFirstPieceModel(folder("bge_small"), threads=1)


class _LikeTheLibrary(Embedder):
    """The library's own model where no library has it open, as in a script."""

    def _load_model(self, engine: str) -> Any:
        if engine != "onnx":
            return super()._load_model(engine)
        from src.onnx_models import OnnxSentenceModel

        return OnnxSentenceModel(folder("embedder"), threads=1)


class _FromThisMachine(Embedder):
    """A model of sentence-transformers that was downloaded before."""

    def __init__(self, name: str) -> None:
        question, passage = _auto_prefixes(name)
        if _ENGLISH_BGE.search(name):
            question = INSTRUCTION
        super().__init__(name, normalize=True, query_prefix=question, passage_prefix=passage, engine="torch")

    def _load_model(self, engine: str) -> Any:
        from sentence_transformers import SentenceTransformer

        return SentenceTransformer(_full_name(self.model_name), device=self.device, local_files_only=True)


class _Vectorise:
    """A ``contracts.Vectorise``."""

    def __init__(self, model: str) -> None:
        self.model = model
        self.numbers: int = _embedder(model).dimension

    def __call__(self, texts: Sequence[str], *, of: Literal["passage", "question"] = "passage") -> np.ndarray:
        if not len(texts):
            return np.zeros((0, self.numbers), dtype=np.float32)
        embedder = _embedder(self.model)
        rows = embedder.encode(texts, show_progress=False, input_type="query" if of == "question" else "passage")
        rows = np.asarray(rows, dtype=np.float32)
        # The library may be set to leave its vectors as long as they come. A set of passages counts on length 1.
        return rows if embedder.normalize else rows / np.linalg.norm(rows, axis=1, keepdims=True)


def vectorise(model: str) -> Vectorise:
    """What makes vectors with ``model`` (``contracts.VectoriseWith``). Raises :class:`Refused` if it is not here."""
    if not _is_here(model):
        raise Refused(
            f"This server does not have the model {model}. Choose another one.", code="model_not_here", details={"model": model},
        )
    try:
        return _Vectorise(model)
    except Exception as exc:
        logger.warning("The model %s could not be loaded: %s", model, why_not(exc))
        raise Refused(
            f"The model {model} could not be loaded on this server. Choose another one.",
            code="model_does_not_load", status=503, details={"model": model},
        ) from exc


def _embedder(model: str) -> Embedder:
    settings = get_settings().embedder
    of_the_library = OPEN.get((settings.engine, model))
    if of_the_library is not None and not beside.has(of_the_library):
        return of_the_library
    if model == BGE_SMALL:
        return beside.get(model, _BgeSmall)
    if model == settings.model_name:
        return beside.get(model, _LikeTheLibrary)
    return beside.get(model, lambda: _FromThisMachine(model))


# --------------------------------------------------------------------------- #
# Which of them are here
# --------------------------------------------------------------------------- #


def ready(option_id: str) -> bool:
    """Whether this server has what an option of ``src/pipelines/registry.py`` needs."""
    if option_id == "vectors.minilm":
        return _is_here(ENGLISH_EMBEDDER_MODEL)
    if option_id == "vectors.bge_small":
        return _is_here(BGE_SMALL)
    if option_id == "vectors.any_other":
        return get_settings().embedder.model_name != ENGLISH_EMBEDDER_MODEL or bool(others())
    return False


def others() -> List[str]:
    """The names of the other models that a pipeline can choose here: those of sentence-transformers that were downloaded
    to this machine before. The hosted site has none."""
    if get_settings().embedder.engine != "torch" or find_spec("sentence_transformers") is None:
        return []
    from huggingface_hub import constants

    names = sorted(at.name.removeprefix("models--").replace("--", "/") for at in Path(constants.HF_HUB_CACHE).glob("models--*--*"))
    return [name for name in names if name != _full_name(ENGLISH_EMBEDDER_MODEL) and _downloaded(name)]


def _is_here(model: str) -> bool:
    if model == BGE_SMALL:
        return has_files("bge_small")
    settings = get_settings().embedder
    if (settings.engine, model) in OPEN:
        return True
    if settings.engine == "onnx":
        return model == ENGLISH_EMBEDDER_MODEL and has_files("embedder")
    return find_spec("sentence_transformers") is not None and _downloaded(model)


def folder(name: str) -> Path:
    """Where ``scripts/fetch_models.py`` puts a model."""
    return PROJECT_ROOT / "models" / name


def has_files(name: str) -> bool:
    return all((folder(name) / file).is_file() for file in ("model.onnx", "tokenizer.json"))


def _downloaded(model: str) -> bool:
    """Only a model that makes vectors has this file. Any other, a chat model say, would be loaded all the same."""
    from huggingface_hub import constants, try_to_load_from_cache

    try:
        return isinstance(try_to_load_from_cache(_full_name(model), "modules.json", constants.HF_HUB_CACHE), str)
    except ValueError:  # no name that a model can have
        return False


def _full_name(model: str) -> str:
    """As sentence-transformers completes it."""
    return model if "/" in model else f"sentence-transformers/{model}"
