"""
Whether the models that a pipeline brings fit into the memory of this server.

The library has its own model for vectors in memory, and its own second reader once the second reading is turned on in the
settings. Every other model is an extra one, and a server keeps only so many (``src/embedding_models.py:places``). A
pipeline that needs more still gives the right answer, but it loads its models anew for every question, which takes longer
than all of the search.
"""

from __future__ import annotations

from typing import Any, NamedTuple, Optional

from src.config import Settings
from src.embedding_models import places
from src.pipelines.registry import Problem
from src.pipelines.spec import Pipeline


class Room(NamedTuple):
    needs: int  # extra models that the pipeline needs in memory: 0, 1 or 2
    holds: int  # how many this server keeps
    problem: Optional[Problem]  # for ``/pipelines/check``, where it needs more than that; None: it fits


def room_for(library: Any, pipeline: Pipeline) -> Room:
    """What ``pipeline`` needs in memory on the server of ``library`` (:class:`src.rag_pipeline.RAGPipeline`).

    It goes by the settings of the library and not by those the server started with, because an admin can turn on the
    second reading while it runs. Whether the files of the models are here is another question, which ``ready`` answers.
    """
    settings: Settings = library.settings
    own_reader = reads_again(settings)
    by = pipeline.second_reading.by
    needs = (pipeline.vectors.model != settings.embedder.model_name) + (by == "small_reader" or (by == "reader" and not own_reader))
    holds = places(settings)
    if needs <= holds:
        return Room(needs, holds, None)
    way_out = "Choose the site's own second reader, or the site's own vectors." if own_reader else (
        "Choose the site's own vectors, or do without a second reader.")
    # About the second reading, since a change there works at once and one of the vectors makes all passages anew.
    return Room(needs, holds, Problem(
        "second_reading.by", f"This pipeline needs two extra models in memory, and this site holds one. {way_out}",
    ))


def reads_again(settings: Settings) -> bool:
    """Whether the library has a second reader of its own that a pipeline can use too. With PyTorch it is out of a
    pipeline's reach, which then loads a second copy."""
    return settings.embedder.engine == "onnx" and settings.reranker.enabled
