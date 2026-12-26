"""Runtime configuration API: read and patch the live-query settings."""

from __future__ import annotations

from typing import Any, Dict

from fastapi import APIRouter, Depends

from src.api.dependencies import (
    count_later,
    get_ingest_lock,
    get_pipeline,
    get_request_id,
    get_runtime_config,
    require_user_if_enabled,
    viewer_id,
)
from src.api.schemas import (
    LiveSettingsResponse,
    RuntimeConfigResponse,
)
from src.api.sync import apply_runtime_config
from src.logging_setup import get_logger
from src.usage import Count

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
        problem=runtime.problem,
        request_id=request_id,
    )


@router.patch("/runtime/live", response_model=LiveSettingsResponse)
def patch_live(
    patch: Dict[str, Any],
    pipeline=Depends(get_pipeline),
    runtime=Depends(get_runtime_config),
    lock=Depends(get_ingest_lock),
    user=Depends(require_user_if_enabled),
    count: Count = Depends(count_later),
    request_id: str = Depends(get_request_id),
) -> LiveSettingsResponse:
    """Patch live-query settings and apply them to the running pipeline.

    The patch is a free-form JSON object (subset of LiveQuerySettings fields);
    validation happens in RuntimeConfigStore.update_live (raises
    RuntimeConfigError → 400 with the offending field, and ChatModelFixed → 409
    for a chat model that the server's environment fixes).
    """
    runtime.update_live(patch)
    # Not ``async``: a file being added can hold the lock for minutes, and every other request would wait too.
    with lock:
        problem = apply_runtime_config(pipeline, runtime, rebuild_provider="chat" in patch)
    if problem is not None and "chat" in patch:  # saved, but the model before it still answers
        raise problem
    logger.info("Live settings patched via API (request_id=%s)", request_id)
    for kind in sorted({"models" if name == "chat" else "search" for name in patch}):
        count(viewer_id(user), "setting_changed", kind=kind)
    return LiveSettingsResponse(live=runtime.live.to_dict(), request_id=request_id)
