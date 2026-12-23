"""Conversations kept with the account; the rules are in :mod:`src.conversations`.

* ``POST   /conversations/sync``  — hand in what a browser has, get what it is missing
* ``DELETE /conversations/{id}``  — delete one, on every device
* ``DELETE /conversations``       — delete them all

They belong to an account, so all of it takes one, also on a server that asks
nobody to sign in.
"""

from __future__ import annotations

from dataclasses import asdict
from typing import Any, Dict, List

from fastapi import APIRouter, Depends, HTTPException

from src import conversations
from src.api.dependencies import get_current_user, get_pipeline, get_request_id
from src.api.schemas import (
    ConversationsDeletedResponse,
    ConversationSyncRequest,
    ConversationSyncResponse,
    MadeUpId,
    SavedConversationResponse,
)
from src.db.session import session_scope

router = APIRouter(tags=["conversations"], prefix="/conversations")

# The most one answer holds of conversations with their passages, in bytes as
# sent: a serverless host sends 4.5 MB and no more. The browser asks again for
# the rest. One conversation always goes, or a browser would never get it.
SENT_BYTES = 3_000_000
# How much of one passage goes along with a saved answer. A passage is a few
# hundred characters, but text without sentence ends is stored as one passage
# however long it is, and an answer can have twenty.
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
    wanted = {p["chunk_id"] for c in synced.conversations for turn in c.turns for p in turn["sources"]}
    stored = pipeline.passages(user.id, wanted) if wanted else {}
    fitting: List[SavedConversationResponse] = []
    size = 0
    for kept in synced.conversations:
        one = _as_it_is_now(kept, stored)
        size += len(one.model_dump_json().encode("utf-8"))
        if fitting and size > SENT_BYTES:
            break  # this one and those after it the next time: the browser has none of them yet
        fitting.append(one)
    return ConversationSyncResponse(
        conversations=fitting,
        saved=synced.saved, deleted=synced.deleted, dropped=synced.dropped, unreadable=synced.unreadable,
        more=synced.more or len(fitting) < len(synced.conversations), request_id=request_id,
    )


def _as_it_is_now(kept: conversations.Kept, stored: Dict[str, Dict[str, Any]]) -> SavedConversationResponse:
    """A conversation with its passages as the library has them, up to
    PASSAGE_CHARS of each. One whose file is gone keeps its place, without words."""

    def passage(p: Dict[str, Any]) -> Dict[str, Any]:
        record = stored.get(p["chunk_id"]) or {}
        meta = record.get("metadata") or {}
        where = {key: meta.get(key) for key in ("document_name", "page_number", "chunk_index")}
        return {**p, **where, "text": record.get("text", "")[:PASSAGE_CHARS]}

    turns = [{**turn, "sources": [passage(p) for p in turn["sources"]]} for turn in kept.turns]
    return SavedConversationResponse.model_validate({**asdict(kept), "turns": turns})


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
