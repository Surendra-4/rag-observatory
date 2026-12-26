"""Conversations kept with the account; the rules are in :mod:`src.conversations`.

* ``POST   /conversations/sync``  — hand in what a browser has, get what it is missing
* ``DELETE /conversations/{id}``  — delete one, on every device
* ``DELETE /conversations``       — delete them all

They belong to an account, so all of it takes one, also on a server that asks
nobody to sign in.
"""

from __future__ import annotations

from dataclasses import asdict
from typing import Any, Collection, Dict, List

from fastapi import APIRouter, Depends, HTTPException

from src import conversations
from src.api.dependencies import get_current_user, get_pipeline, get_request_id
from src.api.first_words import begin_inside_a_word
from src.api.schemas import (
    ConversationsDeletedResponse,
    ConversationSyncRequest,
    ConversationSyncResponse,
    MadeUpId,
    SavedConversationResponse,
)
from src.config import get_settings
from src.db.session import session_scope
from src.pipelines import registry
from src.retrieval_trace import short_name, size_of, start_of

router = APIRouter(tags=["conversations"], prefix="/conversations")

# The most one answer holds of conversations with their passages, in bytes as
# sent: a serverless host sends 4.5 MB and no more. The browser asks again for
# the rest. One conversation always goes, or a browser would never get it.
SENT_BYTES = 3_000_000
# So one must fit by itself: the most that the passages of its last answer take, and
# those of all the earlier ones together. What was said takes 0.7 MB at most beside
# them (KEEP_CHARS in src/conversations.py).
SOURCES_BYTES = 1_000_000
# How much of one passage goes along with a saved answer. A passage is a few
# hundred characters, but earlier versions stored text without sentence ends as
# one passage however long it was, and an answer can have twenty.
PASSAGE_CHARS = 20_000


@router.post("/sync", response_model=ConversationSyncResponse)
def sync_conversations(
    req: ConversationSyncRequest,
    pipeline=Depends(get_pipeline),
    user=Depends(get_current_user),
    request_id: str = Depends(get_request_id),
) -> ConversationSyncResponse:
    with session_scope() as db:
        synced = conversations.sync(db, user.id, req.have, [c.model_dump() for c in req.changed])
    if synced.conversations and pipeline.library_notice:
        # Every passage would look deleted, and a browser would keep it that way.
        raise HTTPException(status_code=503, detail=pipeline.library_notice)
    wanted = {p["chunk_id"] for c in synced.conversations for turn in c.turns for p in turn["sources"] if p["chunk_id"]}
    stored = pipeline.passages(user.id, wanted) if wanted else {}
    cut = begin_inside_a_word(pipeline, user.id, (_place(record) for record in stored.values()))
    if get_settings().pipelines.enabled:  # those that a pipeline cut for itself are not in the library
        stored = {**stored, **registry.OWN_PASSAGES()(pipeline, user.id, wanted - stored.keys())}
    fitting: List[SavedConversationResponse] = []
    size = 0
    for kept in synced.conversations:
        one = _as_it_is_now(kept, stored, cut)
        size += len(one.model_dump_json().encode("utf-8"))
        if fitting and size > SENT_BYTES:
            break  # this one and those after it the next time: the browser has none of them yet
        fitting.append(one)
    return ConversationSyncResponse(
        conversations=fitting,
        saved=synced.saved, deleted=synced.deleted, dropped=synced.dropped, unreadable=synced.unreadable,
        more=synced.more or len(fitting) < len(synced.conversations), request_id=request_id,
    )


def _place(record: Dict[str, Any]) -> Dict[str, Any]:
    """Where in the library a stored passage is."""
    meta = record.get("metadata") or {}
    return {"chunk_id": record["chunk_id"], "doc_id": meta.get("document_id"), "chunk_index": meta.get("chunk_index")}


def _as_it_is_now(
    kept: conversations.Kept, stored: Dict[str, Dict[str, Any]], cut: Collection[str],
) -> SavedConversationResponse:
    """A conversation with its passages as the library has them, up to
    PASSAGE_CHARS of each. One whose file is gone keeps its place, without words,
    and one whose file was cut anew has what is there now, and says so. ``cut``: the
    ids, in the library as it is now, of those that begin inside a word."""

    def passage(p: Dict[str, Any]) -> Dict[str, Any]:
        record = stored.get(p["chunk_id"]) or {}
        meta = record.get("metadata") or {}
        where = {key: meta.get(key) for key in ("document_name", "page_number", "chunk_index")}
        text = record.get("text", "")
        # An id ends in the hash of its text.
        cut_since = bool(record) and record["chunk_id"].rpartition(":")[2] != p["chunk_id"].rpartition(":")[2]
        return {
            **p, **where, "text": text[:PASSAGE_CHARS], "chars": len(text),
            "begins_mid_word": record.get("chunk_id") in cut, "cut_since": cut_since,
        }

    *earlier, last = kept.turns
    before = iter(_that_fit([passage(p) for turn in earlier for p in turn["sources"]]))
    turns = [{**turn, "sources": [next(before) for _ in turn["sources"]]} for turn in earlier]
    turns.append({**last, "sources": _that_fit([passage(p) for p in last["sources"]])})
    return SavedConversationResponse.model_validate({**asdict(kept), "turns": turns})


def _that_fit(passages: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """``passages`` within SOURCES_BYTES. Each has an equal share, as in a search:
    a long name gives way first, then the text, of which ``chars`` says how long it is."""
    share = SOURCES_BYTES // (len(passages) + 1)

    def within(passage: Dict[str, Any]) -> Dict[str, Any]:
        if size_of(passage) <= share:
            return passage
        name = passage["document_name"] and short_name(passage["document_name"], share // 4)
        beside = {**passage, "document_name": name, "text": ""}
        return {**beside, "text": start_of(passage["text"], share - size_of(beside))}

    return [within(passage) for passage in passages]


@router.delete("/{conversation_id}", response_model=ConversationsDeletedResponse)
def delete_conversation(
    conversation_id: MadeUpId,
    user=Depends(get_current_user),
    request_id: str = Depends(get_request_id),
) -> ConversationsDeletedResponse:
    with session_scope() as db:
        conversations.delete_one(db, user.id, conversation_id)
    return ConversationsDeletedResponse(request_id=request_id)


@router.delete("", response_model=ConversationsDeletedResponse)
def delete_conversations(
    user=Depends(get_current_user),
    request_id: str = Depends(get_request_id),
) -> ConversationsDeletedResponse:
    with session_scope() as db:
        conversations.delete_all(db, user.id)
    return ConversationsDeletedResponse(request_id=request_id)
