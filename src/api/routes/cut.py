"""``POST /pipelines/cut``: how a text or a file of one's own would be cut, with its headings and large pieces.

It only reads: nothing sent here is kept or logged, and no passage is made. That a cut was tried is counted, as for
``POST /study/chunk-preview``, without the text or the settings. A cut by meaning is the one that costs something, since
it turns sentences into vectors: it takes a short text, and its work comes off the day's passages.

Mounted only where ``pipelines.enabled`` is on.
"""

from __future__ import annotations

import time
from contextlib import contextmanager
from typing import Any, Dict, Iterator, List, NoReturn, Optional, Sequence

from fastapi import APIRouter, Depends, HTTPException, Request

from src import spent
from src.api import ratelimit
from src.api.dependencies import count_later, get_current_user, get_pipeline, get_request_id
from src.api.pipeline_schemas import CutPassage, CutRequest, CutResponse
from src.api.routes.conversations import SENT_BYTES
from src.api.routes.study import PREVIEW_CHARS, _opened
from src.config import Limit, get_settings
from src.db.session import session_scope
from src.pipelines import registry
from src.pipelines.contracts import (
    SEGMENT_CHARS,
    Cuts,
    NotNow,
    NotThereYet,
    Piece,
    Refused,
    Segment,
    SourceFile,
    Vectorise,
    in_place,
)
from src.pipelines.cutting.headings import any_in
from src.pipelines.cutting.meaning import as_passages
from src.pipelines.cutting.text import sizes
from src.pipelines.segments import of_a_text
from src.pipelines.spec import Cutting, Pipeline, Vectors
from src.usage import Count

router = APIRouter(tags=["pipelines"])

#: The most of a text, or of the beginning of a file, that is cut by meaning in one try.
BY_MEANING_CHARS = SEGMENT_CHARS
DAY = 24 * 60 * 60

NOT_KEPT = "It was added before the site kept its text, so headings may be missed. Add it again to fix that"


@router.post("/pipelines/cut", response_model=CutResponse, dependencies=[Depends(ratelimit.previews)])
def try_cut(
    req: CutRequest,
    request: Request,
    user=Depends(get_current_user),
    count: Count = Depends(count_later),
    request_id: str = Depends(get_request_id),
) -> CutResponse:
    if (req.text is None) == (req.doc_id is None):
        raise Refused("Send a text or the id of one of your files, and not both.", code="text_or_file")
    file: Optional[SourceFile] = None
    if req.text is not None:
        _not_too_long(req.text, by_meaning=req.cutting.by == "meaning")
        segments: Sequence[Segment] = of_a_text(req.text, req.cleaning)
    else:
        file = _file(request, user, req)
        segments = file.segments
    if req.cutting.by == "headings" and not any_in(segments):
        _no_headings(file)

    beginning: Optional[int] = None
    if req.cutting.by != "meaning":
        answer = _cut(segments, req, _no_vectors)
    else:
        whole = sum(len(segment.text) for segment in segments)
        segments = _beginning(segments)
        cut = sum(len(segment.text) for segment in segments)
        beginning = cut if cut < whole else None
        vectorise = _model(req.model)
        with _worth(as_passages(cut), user):
            answer = _cut(segments, req, vectorise)
    count(user.id, "cut_tried")
    return CutResponse(**answer, text=file.text if file else None, beginning=beginning, request_id=request_id)


# --------------------------------------------------------------------------- #
# What is cut
# --------------------------------------------------------------------------- #


def _model(asked_for: Optional[str]) -> Vectorise:
    """The model of the pipeline that is being tried, or the server's own. One that is not here is refused as the pipeline is."""
    settings = get_settings()
    if asked_for is not None:
        for problem in registry.problems(Pipeline(vectors=Vectors(model=asked_for)), settings.storage == "database"):
            if problem.field == "vectors.model":
                raise Refused(problem.message, code="cannot_be_used", details={"field": problem.field})
    return registry.VECTORISE()(asked_for or settings.embedder.model_name)


# The length is bounded here and not in the schema, because these words reach the person who pasted the text.
def _not_too_long(text: str, by_meaning: bool) -> None:
    if len(text) > PREVIEW_CHARS:
        raise Refused(
            f"This text has {len(text):,} characters. A preview takes up to {PREVIEW_CHARS:,}, so try a part of it.",
            code="text_too_long", details={"most": PREVIEW_CHARS},
        )
    if by_meaning and len(text) > BY_MEANING_CHARS:
        raise Refused(
            f"This text has {len(text):,} characters. To cut by meaning, a model reads every sentence first, so a preview takes "
            f"up to {BY_MEANING_CHARS:,}. Try a part of it.",
            code="text_too_long", details={"most": BY_MEANING_CHARS},
        )


def _file(request: Request, user: Any, req: CutRequest) -> SourceFile:
    """A file the caller may read. Someone else's private one answers as an id that never existed, before anything else is
    asked about it."""
    assert req.doc_id is not None
    library = get_pipeline(request)
    _opened(req.doc_id, library, user)
    file = registry.SEGMENTS_OF()(library, req.doc_id, req.cleaning, viewer=user.id)
    if file is None:  # deleted in this moment
        raise HTTPException(status_code=404, detail="No such document.")
    return file


def _no_headings(file: Optional[SourceFile]) -> NoReturn:
    if file is None:
        why = ("This text has no headings to cut by. A heading is a line that begins with one or more #, as in Markdown. "
               "Add some, or choose another way of cutting.")
    elif file.text == "put_together":
        why = f"No headings were found in this file. {NOT_KEPT}, or choose another way of cutting."
    else:
        why = "This pipeline cuts by headings, and this file has none. Choose another way of cutting."
    raise Refused(why, code="no_headings", details={"field": "cutting.by"})


def _beginning(segments: Sequence[Segment]) -> List[Segment]:
    """As many of the first segments as fit into one try by meaning."""
    fitting: List[Segment] = []
    left = BY_MEANING_CHARS
    for segment in segments:
        if len(segment.text) > left:
            if not fitting:
                inside = tuple(heading for heading in segment.inside if heading.at < left)
                fitting.append(segment._replace(text=segment.text[:left], inside=inside))
            break
        fitting.append(segment)
        left -= len(segment.text)
    return fitting


# --------------------------------------------------------------------------- #
# What it costs
# --------------------------------------------------------------------------- #


class _NoVectors:
    """What the ways of cutting get that read no meaning: the model need not be there for them."""

    model, numbers = "", 0

    def __call__(self, texts: Sequence[str], *, of: Any = "passage") -> Any:
        raise NotThereYet("Cutting by meaning")


_no_vectors = _NoVectors()


@contextmanager
def _worth(n: int, user: Any) -> Iterator[None]:
    """Work that takes as long as making ``n`` passages, off what one account and everyone together may have made in a day.
    Taken before it is done, and given back if it comes to nothing."""
    limits = get_settings().pipelines
    counted: List[Any] = []
    if limits.passages_per_account_per_day is not None:
        taken = ratelimit.take("cut_by_meaning", Limit(limits.passages_per_account_per_day, DAY), account=user.id, counts_as=n)
        if taken.wait_s:
            raise NotNow(taken.wait_s, "You have tried as many cuts by meaning as one account can in a day. "
                                       "You can go on tomorrow, and try the other ways of cutting now.")
        counted = taken.counted
    if limits.passages_per_day is not None and not _take(n, limits.passages_per_day):
        ratelimit.give_back(counted)
        raise NotNow(
            DAY - int(time.time()) % DAY,
            f"The site makes up to {limits.passages_per_day:,} trial passages a day for everyone together, and today's are used up. "
            "Cutting by meaning takes from them, so it goes on tomorrow. You can try the other ways of cutting now.",
        )
    try:
        yield
    except BaseException:
        ratelimit.give_back(counted)
        if limits.passages_per_day is not None:
            _take(-n)
        raise


def _take(n: int, most: Optional[int] = None) -> bool:
    with session_scope() as db:
        return spent.take(db, spent.PASSAGES_MADE, n, most)


# --------------------------------------------------------------------------- #
# The answer
# --------------------------------------------------------------------------- #


def cut_up(segment: Segment, cutting: Cutting, vectorise: Vectorise) -> Cuts:
    """``src.pipelines.cutting:cut_up``, looked up as it is needed (``src/pipelines/registry.py``). Imported by name, the
    route would keep whatever stood there when it was first loaded, which in the tests is a stand-in or not by their order."""
    return registry.CUT_UP()(segment, cutting, vectorise)


def _cut(segments: Sequence[Segment], req: CutRequest, vectorise: Any) -> Dict[str, Any]:
    """All the passages counted, and as many of them listed, from the first on, as one answer can carry. Each one in the
    list has its large piece there too."""
    if req.cutting.by != "meaning":
        sizes(req.cutting)  # refused also where there is nothing to cut
    passages: List[CutPassage] = []
    larges: List[CutPassage] = []
    total = total_larges = size = 0
    for segment in segments:
        cuts = cut_up(segment, req.cutting, vectorise)
        for piece in cuts.pieces:
            if size <= SENT_BYTES:
                shown = [_shown(total, segment, piece, total_larges)]
                if piece.large is not None and total_larges + piece.large == len(larges):
                    shown.append(_shown(len(larges), segment, cuts.larges[piece.large], 0))
                size += sum(len(each.model_dump_json().encode("utf-8")) for each in shown)
                if size <= SENT_BYTES:
                    passages.append(shown[0])
                    larges += shown[1:]
            total += 1
        total_larges += len(cuts.larges)
    return {"count": total, "passages": passages, "larges": larges}


def _shown(index: int, segment: Segment, piece: Piece, larges_before: int) -> CutPassage:
    placed = in_place(segment, piece)
    return CutPassage(
        index=index, text=piece.text, chars=len(piece.text), start=placed.start, end=placed.end, page=segment.page,
        headings=list(piece.headings), large=None if piece.large is None else larges_before + piece.large,
    )
