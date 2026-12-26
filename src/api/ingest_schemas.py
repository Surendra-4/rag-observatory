"""Request and response models for adding files in the background, and for putting one in the place of another."""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field, GetJsonSchemaHandler, model_serializer

from src.api import schemas
from src.config import get_settings


# What adding files answers, as in schemas.py, and what the file took the place of. That is there only if it took one, which
# is only on a server with pipelines: any other neither sends it nor names it in its description of the API. (No docstring,
# and no model for what is in it: both would be in that description.)
class IngestionResponse(schemas.IngestionResponse):
    replaced: Optional[Dict[str, Any]] = Field(
        default=None,
        description="With ?replaces=: that this file took the place of another. ``doc_id`` had the place and ``by`` has it now (the "
                    "same one, if the text did not change); ``kept`` passages of it stood in the old one word for word.",
    )

    # No return type: with one, that would be documented in place of the fields.
    @model_serializer(mode="wrap")
    def _leave_out_what_is_not_there(self, handler):
        response = handler(self)
        if self.replaced is None:
            response.pop("replaced", None)
        return response

    @classmethod
    def __get_pydantic_json_schema__(cls, core_schema: Any, handler: GetJsonSchemaHandler) -> Dict[str, Any]:
        described = handler(core_schema)
        if not get_settings().pipelines.enabled:
            handler.resolve_ref_schema(described)["properties"].pop("replaced")
        return described


class IngestJobState(BaseModel):
    """A background job adding files, as the person who started it sees it."""

    job_id: str
    status: str = Field(..., description="pending, running, succeeded or failed.")
    message: str = Field(..., description="What it is doing, in a few words.")
    files: List[str] = Field(..., description="The files it adds, by name.")
    result: Optional[IngestionResponse] = Field(
        default=None, description="Once it succeeded: what adding the files in the request would have answered.",
    )
    error: Optional[str] = Field(default=None, description="Once it failed: why, in plain words.")
    created_at: float
    finished_at: Optional[float] = None


class IngestJobResponse(BaseModel):
    job: IngestJobState
    request_id: str


class IngestJobListResponse(BaseModel):
    jobs: List[IngestJobState]
    request_id: str
