"""Keep this process in step with others when state lives in the database.

A serverless host may run several instances at once. One may ingest documents or
change a setting while another keeps serving, so each request first compares
version numbers (one small query) and reloads only what changed.
"""

from __future__ import annotations

from typing import Any, Dict, Optional

from src.logging_setup import get_logger, where_it_failed
from src.providers import ProviderError, SecretKeyMissing, SecretsUnreadable
from src.state import CORPUS, RUNTIME_CONFIG, SECRETS, versions

logger = get_logger(__name__)


def apply_runtime_config(pipeline: Any, runtime_config: Any, *, rebuild_provider: bool = False) -> Optional[Exception]:
    """Bring the pipeline in line with the saved settings (a no-op if it already is).

    Returns why the saved chat model could not be taken, or None. The one before
    it goes on answering then, so whoever just chose the new one has to be told.
    The pipeline keeps the reason in words, for whoever looks later.
    """
    live, problem = runtime_config.live, None
    if rebuild_provider or pipeline.llm.config != live.chat:
        try:
            pipeline.set_chat_provider(live.chat)
        except Exception as exc:
            problem = exc
            logger.error(
                "Could not apply the saved chat provider (%s/%s): %s", live.chat.provider, live.chat.model, where_it_failed(exc),
            )
    pipeline.chat_model_problem = None if problem is None else _in_words(problem)
    pipeline.apply_live_settings(live)
    return problem


def _in_words(problem: Exception) -> str:
    """These errors are written for people. The text of any other can hold anything."""
    if isinstance(problem, (SecretKeyMissing, SecretsUnreadable, ProviderError)):
        return str(problem)
    return f"The server's log says why ({type(problem).__name__})."


class InstanceSync:
    """``settings_taken`` is False when the saved settings could not all be taken
    at the start for a reason that passes: then the first request tries again."""

    def __init__(self, pipeline: Any, runtime_config: Any, lock: Any, *, settings_taken: bool = True):
        self._pipeline = pipeline
        self._runtime_config = runtime_config
        self._lock = lock
        self._seen: Dict[str, int] = versions() if settings_taken else {}
        # The versions at which the saved keys could not be read, while that is so.
        self._unread: Dict[str, int] = {} if settings_taken else versions()

    def __call__(self) -> None:
        current = versions()
        if self._is_current(current):
            return
        # An ingest here may be about to adopt the same change, so this waits for it. It
        # does not where all there is to do is to try the keys again: nothing new would
        # come of it, and as long as a file is being added every request would hang.
        only_to_try_again = current == self._unread and current.get(CORPUS, 0) == self._pipeline.corpus_version
        if not self._lock.acquire(blocking=not only_to_try_again):
            return
        try:
            current = versions()
            if self._is_current(current):
                return
            if current.get(CORPUS, 0) != self._pipeline.corpus_version:
                self._pipeline.reload_corpus()
            if any(current.get(key) != self._seen.get(key) for key in (RUNTIME_CONFIG, SECRETS)):
                self._runtime_config.reload()
                problem = apply_runtime_config(self._pipeline, self._runtime_config, rebuild_provider=True)
                if isinstance(problem, SecretsUnreadable):
                    self._unread = current
                    return  # not seen yet, so the next request tries again; what needs no key works meanwhile
            self._seen, self._unread = current, {}
            logger.info("Reloaded state changed by another instance")
        finally:
            self._lock.release()

    def _is_current(self, current: Dict[str, int]) -> bool:
        return current.get(CORPUS, 0) == self._pipeline.corpus_version and all(
            current.get(key) == self._seen.get(key) for key in (RUNTIME_CONFIG, SECRETS)
        )
