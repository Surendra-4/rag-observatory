"""What the server did with a file, how it would cut a text, and how it is set up.

* ``GET  /documents/{id}``           one document in numbers
* ``GET  /documents/{id}/passages``  the passages it was cut into
* ``POST /study/chunk-preview``      how other sizes would cut a text
* ``GET  /study/setup``              the models, settings and limits at work here

All of it only reads: nothing sent here is kept or logged. That a cut was tried is
counted (:mod:`src.usage`), without the text or the sizes.
"""

from __future__ import annotations

import shutil
from importlib.util import find_spec
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from src.api import ratelimit
from src.api.dependencies import count_later, get_pipeline, get_request_id, require_user_if_enabled, viewer_id
from src.api.routes.conversations import PASSAGE_CHARS, SENT_BYTES
from src.api.routes.ingest import passages_per_account
from src.api.routes.uploads import upload_limit
from src.api.schemas import AskRequest
from src.chunker import TextChunker
from src.config import get_settings
from src.loaders import LoaderError, default_registry
from src.metadata import METADATA_BYTES
from src.providers import ProviderError
from src.providers.environment import fixed_chat_model
from src.providers.ollama import full_name
from src.reranker import reranker_to_download
from src.retrieval_trace import short_name
from src.usage import Count

router = APIRouter(tags=["study"])

# What a preview takes. The overlap may be at most half of the passage size.
PREVIEW_CHARS = 200_000
SMALLEST_PASSAGE, LARGEST_PASSAGE = 50, 4_000

SIZES_NOW = "These are the sizes this server uses now. The ones used when this file was added are not stored."
SWITCHED_OFF = "It is turned off. The admin can turn it on in Settings."
NO_OCR = "Tesseract, the program that reads it, is not installed on this server."
NO_RERANKER = "The model that does it is not installed on this server."
NOT_DOWNLOADED = (
    "It is turned off, and its model is not on this server yet. "
    "The admin can turn it on in Settings, and the first search then downloads the model."
)
NO_OLLAMA = (
    "Ollama, the program that runs the chat model, cannot be reached. "
    "It has to be started, or the admin can choose another model in Settings."
)
NOT_IN_OLLAMA = (
    "Ollama, the program that runs the chat model, does not have this model. "
    "The admin can install or choose one in Settings."
)
NO_DISK = "This server keeps files in its database and has no disk of its own for indexes."


class CutSizes(BaseModel):
    chunk_size: int = Field(description="About how many characters a passage has.")
    overlap: int = Field(description=(
        "How many characters a passage repeats from the end of the one before. "
        "It can be a few fewer, because the repeated text begins with a whole word."
    ))


class CutSizesNow(CutSizes):
    note: str = Field(description="Says that the file may have been cut with others.")


class DocumentResponse(BaseModel):
    doc_id: str
    document_name: Optional[str]
    visibility: Literal["private", "shared"]  # "shared" only where nobody signs in: no file of an account is everyone's
    added_at: Optional[int] = Field(description="Unix time, when known.")
    format: Optional[str] = Field(
        description="The loader that read the file, such as pdf. Null for text that was typed or pasted in.",
    )
    pages: Optional[int] = Field(
        description="Pages with text in them (sheets of a workbook, tables of a database). Null where the format has none.",
    )
    passages: int
    characters: int = Field(description="Of all passages together, so what they repeat of each other counts twice.")
    shortest_passage: int = Field(description="In characters.")
    longest_passage: int = Field(description="In characters.")
    cut: CutSizesNow
    words_only: bool = Field(description="As in GET /documents.")
    request_id: str


class DocumentPassage(BaseModel):
    chunk_id: str
    chunk_index: int = Field(description="Its place in the document, from 0.")
    page_number: Optional[int]
    text: str = Field(description=f"Its first {PASSAGE_CHARS:,} characters.")
    chars: int = Field(description="How long the whole passage is.")


class DocumentPassagesResponse(BaseModel):
    doc_id: str
    document_name: Optional[str]
    total: int
    offset: int
    passages: List[DocumentPassage] = Field(
        description="Fewer than asked for if they are very long: the next page starts at offset plus how many these are.",
    )
    request_id: str


class ChunkPreviewRequest(BaseModel):
    # Bounded in _refusal and not here, because its words reach the person who chose the sizes.
    text: str
    chunk_size: int
    overlap: int


class PreviewPassage(BaseModel):
    index: int
    text: str
    chars: int


class ChunkPreviewResponse(CutSizes):
    count: int
    passages: List[PreviewPassage]
    request_id: str


class SetupEmbedding(BaseModel):
    model: str
    dimension: int = Field(description="How many numbers each passage becomes.")
    normalized: bool = Field(description="Whether every vector has length 1.")


class SetupRewriting(BaseModel):
    on: bool = Field(description="Whether each question is also searched for in other words the chat model comes up with.")
    methods: List[str] = Field(description="multi_query: other phrasings; hyde: an imagined answer. Named when it is off too.")
    follow_ups: bool = Field(description="Whether a follow-up is restated so that it can be searched for on its own.")


class SetupSecondReading(BaseModel):
    on: bool
    model: str = Field(description="Named when it is off too.")


class SetupSearch(BaseModel):
    passages_fetched: int = Field(
        description="By word search and by meaning search each, or as many as are asked for if that is more.",
    )
    merge_constant: int = Field(description="The k of reciprocal rank fusion: a passage scores 1 / (k + rank) in each search.")
    question_rewriting: SetupRewriting
    second_reading: SetupSecondReading
    passages_sent: int = Field(description="To the chat model, unless the question asks for another number (k_docs).")


class SetupChatModel(BaseModel):
    provider: str = Field(description="Its short name, such as groq. The steps of an answer call it the same.")
    provider_label: str = Field(description="Its name for people, such as Groq.")
    model: str
    fixed: bool = Field(description="Whether it is set in the server's environment, so that nobody can change it on a page.")


class SetupLimits(BaseModel):
    largest_file_bytes: int
    passages_per_account: Optional[int] = Field(description="Null: no limit. The admin's account has none.")
    passages_in_all: Optional[int] = Field(description="On the whole server. Null: no limit.")


Step = Literal["text_in_pictures", "question_rewriting", "second_reading", "answer", "server_indexes"]
# The steps of a search and of an answer say why one did not run in the same words, where the reason is the same.
# ``no_chat_model``: none was chosen. ``chat_model_not_in_use``: one was, and it cannot be used now.
# ``not_offered_here``: one can, and not from where this request comes (src/where_offered.py).
Reason = Literal[
    "switched_off", "not_downloaded", "not_installed", "no_chat_model", "chat_model_not_in_use", "not_offered_here", "not_running",
    "no_disk",
]
Why = Tuple[Reason, str]


class LeftOut(BaseModel):
    step: Step
    reason: Reason = Field(description="A code for a program to go by. It stays the same when the sentence is reworded.")
    why: str = Field(description="The same as a sentence, for people.")


class SetupResponse(BaseModel):
    hosted: bool
    cut: CutSizes
    embedding: SetupEmbedding
    search: SetupSearch
    chat_model: Optional[SetupChatModel] = Field(
        description="Null while none is chosen, or the chosen one could not be taken. If one that is named cannot answer, left_out says so.",
    )
    limits: SetupLimits
    left_out: List[LeftOut] = Field(description="What does not happen on this server, in the order it would.")
    request_id: str


def _opened(
    doc_id: str, pipeline=Depends(get_pipeline), user=Depends(require_user_if_enabled),
) -> Tuple[Dict[str, Any], List[Dict[str, Any]]]:
    """A document the caller may read, with its passages. Someone else's private
    one answers 404, like an id that never existed."""
    found = pipeline.document_passages(viewer_id(user), doc_id)
    if found is None:
        if pipeline.library_notice:  # it may well be there
            raise HTTPException(status_code=503, detail=pipeline.library_notice)
        raise HTTPException(status_code=404, detail="No such document.")
    return found


@router.get("/documents/{doc_id}", response_model=DocumentResponse)
def read_document(
    opened=Depends(_opened),
    pipeline=Depends(get_pipeline),
    request_id: str = Depends(get_request_id),
) -> DocumentResponse:
    """What became of one document, without the passages themselves."""
    doc, passages = opened
    lengths = [len(record["text"]) for record in passages]
    pages = {record["metadata"].get("page_number") for record in passages} - {None}
    return DocumentResponse(
        doc_id=doc["doc_id"],
        document_name=_name_of(doc),
        visibility="shared" if doc["owner_id"] is None and not get_settings().auth.required else "private",
        added_at=doc["added_at"],
        format=_format_of(passages[0]["metadata"]),
        pages=len(pages) or None,
        passages=len(passages),
        characters=sum(lengths),
        shortest_passage=min(lengths),
        longest_passage=max(lengths),
        cut=CutSizesNow(chunk_size=pipeline.chunker.chunk_size, overlap=pipeline.chunker.overlap, note=SIZES_NOW),
        words_only=doc["words_only"],
        request_id=request_id,
    )


def _name_of(doc: Dict[str, Any]) -> Optional[str]:
    """Its name. Earlier versions took one of any length: of such a one the beginning, and "…"."""
    return doc["document_name"] and short_name(doc["document_name"], METADATA_BYTES)


def _format_of(meta: Dict[str, Any]) -> Optional[str]:
    """What kind of file a passage was read from. Its loader is the one that takes
    files of this name; only a loader leaves its mark, so text that was sent as
    text has none."""
    if not meta.get("loader"):
        return None
    try:
        return default_registry().find(Path(meta.get("document_name") or "")).name
    except LoaderError:  # added by a release that read other files
        return None


@router.get(
    "/documents/{doc_id}/passages", response_model=DocumentPassagesResponse, dependencies=[Depends(ratelimit.readings)],
)
def read_passages(
    opened=Depends(_opened),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=50, ge=1, le=200),
    request_id: str = Depends(get_request_id),
) -> DocumentPassagesResponse:
    """The passages a document was cut into, in order."""
    doc, passages = opened
    page: List[DocumentPassage] = []
    size = 0
    for record in passages[offset:offset + limit]:
        passage = DocumentPassage(
            chunk_id=record["chunk_id"],
            chunk_index=record["metadata"]["chunk_index"],
            page_number=record["metadata"].get("page_number"),
            text=record["text"][:PASSAGE_CHARS],
            chars=len(record["text"]),
        )
        size += len(passage.model_dump_json().encode("utf-8"))
        if size > SENT_BYTES:
            break
        page.append(passage)
    return DocumentPassagesResponse(
        doc_id=doc["doc_id"], document_name=_name_of(doc),
        total=len(passages), offset=offset, passages=page, request_id=request_id,
    )


@router.post("/study/chunk-preview", response_model=ChunkPreviewResponse, dependencies=[Depends(ratelimit.previews)])
def preview_cut(
    req: ChunkPreviewRequest,
    user=Depends(require_user_if_enabled),
    count: Count = Depends(count_later),
    request_id: str = Depends(get_request_id),
) -> ChunkPreviewResponse:
    """How this server would cut a text with these sizes."""
    refusal = _refusal(req)
    if refusal:
        raise HTTPException(status_code=422, detail=refusal)
    texts = TextChunker(chunk_size=req.chunk_size, overlap=req.overlap).cut(req.text)
    count(viewer_id(user), "cut_tried")
    return ChunkPreviewResponse(
        chunk_size=req.chunk_size,
        overlap=req.overlap,
        count=len(texts),
        passages=[PreviewPassage(index=n, text=text, chars=len(text)) for n, text in enumerate(texts)],
        request_id=request_id,
    )


def _refusal(req: ChunkPreviewRequest) -> Optional[str]:
    """What is wrong with what was asked for, and what would do; ``None`` if nothing is."""
    if len(req.text) > PREVIEW_CHARS:
        return f"This text has {len(req.text):,} characters. A preview takes up to {PREVIEW_CHARS:,}, so try a part of it."
    if not SMALLEST_PASSAGE <= req.chunk_size <= LARGEST_PASSAGE:
        return f"Choose a passage size from {SMALLEST_PASSAGE} to {LARGEST_PASSAGE:,} characters."
    half = req.chunk_size // 2
    if not 0 <= req.overlap <= half:
        return f"Choose an overlap from 0 to {half:,} characters. It can be at most half of the passage size."
    return None


@router.get("/study/setup", response_model=SetupResponse)
def read_setup(pipeline=Depends(get_pipeline), request_id: str = Depends(get_request_id)) -> SetupResponse:
    """How this server works, the same for everyone who may use it, but for one thing: where the chat model is not offered
    to whoever asks (src/where_offered.py), the steps that ask it are listed as left out.

    Members read this, so it names no key, no address and nothing that only the
    admin is told, and says nothing about what is stored.
    """
    settings = pipeline.settings
    missing = pipeline.chat_model_missing
    no_answer: Optional[Why] = pipeline.chat_model_cannot_answer or why_ollama_cannot(pipeline.llm)
    return SetupResponse(
        hosted=settings.storage == "database",
        cut=CutSizes(chunk_size=pipeline.chunker.chunk_size, overlap=pipeline.chunker.overlap),
        embedding=SetupEmbedding(
            model=pipeline.embedder.model_name,
            dimension=pipeline.embedder.dimension,
            normalized=settings.embedder.normalize,
        ),
        search=SetupSearch(
            passages_fetched=settings.retrieval.candidates_per_modality,
            merge_constant=settings.retrieval.rrf_k,
            question_rewriting=SetupRewriting(
                on=pipeline.enable_expansion, methods=settings.query_expansion.strategies, follow_ups=no_answer is None,
            ),
            second_reading=SetupSecondReading(on=pipeline.enable_reranker, model=settings.reranker_model),
            passages_sent=AskRequest.model_fields["k_docs"].default,
        ),
        chat_model=None if missing and pipeline.llm.name == "ollama" else SetupChatModel(
            provider=pipeline.llm.name, provider_label=pipeline.llm.capabilities.label, model=pipeline.llm.model,
            fixed=fixed_chat_model() is not None,
        ),
        limits=SetupLimits(
            largest_file_bytes=upload_limit(settings),
            passages_per_account=passages_per_account(settings),
            passages_in_all=settings.ingestion.max_chunks,
        ),
        left_out=_left_out(pipeline, no_answer),
        request_id=request_id,
    )


def _left_out(pipeline: Any, no_answer: Optional[Why]) -> List[LeftOut]:
    reads_pictures = shutil.which("tesseract") and find_spec("pytesseract") and find_spec("PIL")
    steps: Dict[Step, Optional[Why]] = {
        "text_in_pictures": None if reads_pictures else ("not_installed", NO_OCR),
        "question_rewriting": no_answer if pipeline.enable_expansion else ("switched_off", SWITCHED_OFF),
        "second_reading": _why_no_second_reading(pipeline),
        "answer": no_answer,
        "server_indexes": ("no_disk", NO_DISK) if pipeline.settings.storage == "database" else None,
    }
    return [LeftOut(step=step, reason=why[0], why=why[1]) for step, why in steps.items() if why]


def _why_no_second_reading(pipeline: Any) -> Optional[Why]:
    if pipeline.reranker_missing:
        return "not_installed", NO_RERANKER
    if pipeline.enable_reranker:
        return None
    return ("not_downloaded", NOT_DOWNLOADED) if reranker_to_download(pipeline.settings) else ("switched_off", SWITCHED_OFF)


def why_ollama_cannot(llm: Any) -> Optional[Why]:
    """Why a chat model beside this server cannot write anything now. Of one that is
    reached through a provider only a question to it would tell, and the last one did (``ModelProvider.trouble``)."""
    if llm.name != "ollama":
        return None
    try:
        installed = {full_name(model.id) for model in llm.list_models()}
    except ProviderError:
        return "not_running", NO_OLLAMA
    return None if full_name(llm.model) in installed else ("not_installed", NOT_IN_OLLAMA)
