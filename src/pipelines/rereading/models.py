"""
The two second readers that run on this server: small models that read the question together with each passage
(cross-encoders), and sort the passages by how well they answer it.

``reader`` is the library's own, and gives the scores that a search with ``reranker.enabled`` gives for the same
passages. ``small_reader`` is TinyBERT with two layers in the place of six, for a fraction of the time. Its files belong
in ``models/small_reader``. Scores are the models' own numbers, without bounds: above 0 it thinks the passage fits.
"""

from __future__ import annotations

from typing import Any, List

from src.config import get_settings
from src.embedder import as_far_as_read
from src.embedding_models import beside, folder, has_files
from src.logging_setup import get_logger, why_not
from src.pipelines.contracts import Desk, Hit, PassageSet, Refused
from src.pipelines.registry import BY_ID
from src.pipelines.spec import SecondReading
from src.reranker import CrossEncoderReranker, reranker_is_missing, reranker_to_download

logger = get_logger(__name__)

_READER, _SMALL_READER = "second_reading.reader", "second_reading.small_reader"
#: How many passages are read at once. With 8-bit weights a score depends a little on the others beside it: so the
#: library's model gets as many as today's second reading gives it, and the small one, for half the time, one.
_AT_ONCE = {_READER: 32, _SMALL_READER: 1}


def reader(question: str, hits: List[Hit], passages: PassageSet, how: SecondReading, desk: Desk) -> List[Hit]:
    return _read_again(_READER, question, hits, passages, how)


def small_reader(question: str, hits: List[Hit], passages: PassageSet, how: SecondReading, desk: Desk) -> List[Hit]:
    return _read_again(_SMALL_READER, question, hits, passages, how)


def ready(option_id: str) -> bool:
    """Whether this server has the model of one of the two. The library's own may still have to be downloaded, which
    turning on the second reading in the settings does, and a pipeline does not."""
    settings = get_settings()
    if option_id == _READER:
        return not reranker_is_missing(settings) and not reranker_to_download(settings)
    return option_id == _SMALL_READER and has_files("small_reader")


def _read_again(option_id: str, question: str, hits: List[Hit], passages: PassageSet, how: SecondReading) -> List[Hit]:
    read = hits[:_most(option_id, how.reads)]
    if not read:
        return []
    model = _model(option_id)
    texts = [as_far_as_read(passages.texts[hit.row], getattr(model, "max_length", None)) for hit in read]
    scores = model.predict([(question, text) for text in texts], batch_size=_AT_ONCE[option_id], show_progress_bar=False)
    scored = [hit._replace(score=float(score)) for hit, score in zip(read, scores)]
    return sorted(scored, key=lambda hit: hit.score, reverse=True)  # equals stay in the order they came in


def _most(option_id: str, reads: int) -> int:
    """The hosted site reads fewer, whatever a pipeline says that was made elsewhere."""
    if get_settings().storage != "database":
        return reads
    return min(reads, dict(BY_ID[option_id].most_hosted)["second_reading.reads"])


def _model(option_id: str) -> Any:
    if not ready(option_id):
        raise Refused(
            "This server does not have the model for this second reading. Choose another one, or none.",
            code="model_not_here", details={"model": option_id},
        )
    try:
        return _small_reader_s() if option_id == _SMALL_READER else _library_s()
    except Exception as exc:
        logger.warning("The model for %s could not be loaded: %s", option_id, why_not(exc))
        raise Refused(
            "The model for this second reading could not be loaded on this server. Choose another one, or none.",
            code="model_does_not_load", status=503, details={"model": option_id},
        ) from exc


def _library_s() -> Any:
    """The model of today's second reading: the one the library has in memory, if it is turned on there."""
    from src.onnx_models import OPEN, OnnxCrossEncoder

    settings = get_settings()
    if settings.embedder.engine == "onnx":
        return OPEN.get((OnnxCrossEncoder, folder("reranker"))) or beside.get(
            _READER, lambda: OnnxCrossEncoder(folder("reranker"), threads=1),
        )
    name, device = settings.reranker_model, settings.reranker.device
    return beside.get(f"{_READER} {name}", lambda: CrossEncoderReranker(model_name=name, device=device, engine="torch").model)


def _small_reader_s() -> Any:
    from src.onnx_models import OnnxCrossEncoder

    return beside.get(_SMALL_READER, lambda: OnnxCrossEncoder(folder("small_reader"), threads=1))
