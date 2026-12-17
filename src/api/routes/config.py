"""Runtime configuration API: read and patch the live-query settings."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request

from src.api.dependencies import (
    get_ingest_lock,
    get_pipeline,
    get_request_id,
    get_runtime_config,
)
from src.api.schemas import (
    LiveSettingsResponse,
    RuntimeConfigResponse,
)
from src.logging_setup import get_logger

logger = get_logger(__name__)

router = APIRouter(tags=["config"], prefix="/config")


@router.get("/runtime", response_model=RuntimeConfigResponse)
def get_runtime(
    runtime=Depends(get_runtime_config),
    request_id: str = Depends(get_request_id),
) -> RuntimeConfigResponse:
    snap = runtime.snapshot()
    return RuntimeConfigResponse(
        version=snap["version"],
        live=snap["live"],
        request_id=request_id,
    )


@router.patch("/runtime/live", response_model=LiveSettingsResponse)
async def patch_live(
    request: Request,
    pipeline=Depends(get_pipeline),
    runtime=Depends(get_runtime_config),
    lock=Depends(get_ingest_lock),
    request_id: str = Depends(get_request_id),
) -> LiveSettingsResponse:
    """Patch live-query settings and apply them to the running pipeline.

    The patch is a free-form JSON object (subset of LiveQuerySettings fields);
    validation happens in RuntimeConfigStore.update_live (raises
    RuntimeConfigError → 400 with the offending field).
    """
    patch = await request.json()
    if not isinstance(patch, dict):
        from src.runtime_config import RuntimeConfigError

        raise RuntimeConfigError("Request body must be a JSON object.")

    new_live = runtime.update_live(patch)
    # Apply to the live pipeline. Serialized against ingestion mutations.
    with lock:
        pipeline.apply_live_settings(new_live)
    logger.info("Live settings patched via API (request_id=%s)", request_id)
    return LiveSettingsResponse(live=new_live.to_dict(), request_id=request_id)
