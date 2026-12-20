"""Request and response models for adding files in the background."""

from __future__ import annotations

from typing import List, Optional

from pydantic import BaseModel, Field

from src.api.schemas import IngestionResponse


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
