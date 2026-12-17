"""Keep this process in step with others when state lives in the database.

A serverless host may run several instances at once. One may ingest documents or
change a setting while another keeps serving, so each request first compares
version numbers (one small query) and reloads only what changed.
"""

from __future__ import annotations

from typing import Any, Dict

from src.logging_setup import get_logger
from src.state import CORPUS, RUNTIME_CONFIG, SECRETS, versions

logger = get_logger(__name__)


def apply_runtime_config(pipeline: Any, runtime_config: Any, *, rebuild_provider: bool = False) -> None:
    """Bring the pipeline in line with the saved settings (a no-op if it already is)."""
    live = runtime_config.live
    if rebuild_provider or pipeline.llm.config != live.chat:
        try:
            pipeline.set_chat_provider(live.chat)
        except Exception as exc:
            logger.warning(
                "Could not apply the saved chat provider (%s/%s): %s", live.chat.provider, live.chat.model, exc,
            )
    pipeline.apply_live_settings(live)


class InstanceSync:
    def __init__(self, pipeline: Any, runtime_config: Any, lock: Any):
        self._pipeline = pipeline
        self._runtime_config = runtime_config
        self._lock = lock
        self._seen: Dict[str, int] = versions()

    def __call__(self) -> None:
        if self._is_current(versions()):
            return
        with self._lock:  # an ingest here may be about to adopt the same change
            current = versions()
            if self._is_current(current):
                return
            if current.get(CORPUS, 0) != self._pipeline.corpus_version:
                self._pipeline.reload_corpus()
            if any(current.get(key) != self._seen.get(key) for key in (RUNTIME_CONFIG, SECRETS)):
                self._runtime_config.reload()
                apply_runtime_config(self._pipeline, self._runtime_config, rebuild_provider=True)
            self._seen = current
            logger.info("Reloaded state changed by another instance")

    def _is_current(self, current: Dict[str, int]) -> bool:
        return current.get(CORPUS, 0) == self._pipeline.corpus_version and all(
            current.get(key) == self._seen.get(key) for key in (RUNTIME_CONFIG, SECRETS)
        )
