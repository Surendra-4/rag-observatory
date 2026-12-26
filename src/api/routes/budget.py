"""``GET /budget``: what is left today of the calls to the chat model, and of the passages that can be made.

For everyone together, and for whoever asks. It tells one account nothing about another. Mounted only where
``pipelines.enabled`` is on.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends

from src import chat_desk
from src.api.dependencies import get_current_user, get_pipeline, get_request_id
from src.api.pipeline_schemas import BudgetResponse

router = APIRouter(tags=["pipelines"])


@router.get("/budget", response_model=BudgetResponse)
def read_budget(
    user=Depends(get_current_user), pipeline=Depends(get_pipeline), request_id: str = Depends(get_request_id),
) -> BudgetResponse:
    return BudgetResponse(request_id=request_id, **chat_desk.left_today(pipeline, user))
