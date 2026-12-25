"""The process that reads one file (see ``apart.py``, which starts it).

Whatever is imported here, every file waits for: only the standard library, and the
library of the one loader.
"""

from __future__ import annotations

import importlib
import json
import logging
import os
import sys
import threading
import time
from dataclasses import asdict
from pathlib import Path
from typing import Any, Dict, List, Optional

from src.loaders.base import TOO_MUCH_MEMORY, Allowance, BaseLoader, LoaderError

#: What openpyxl and pytesseract import if it is there, for things no file has: half of the time they take.
LEFT_OUT = ("numpy", "pandas")
#: What the process ends with when it finds that it has used up its memory.
OUT_OF_MEMORY = 86
#: The most of an error's text that is passed on, and the most lines for the log.
ERROR_CHARS, LOG_LINES = 1_000, 100


def main(spec: Dict[str, Any]) -> None:
    # What is written to the usual output is not part of the answer, whichever library writes it.
    answers = os.fdopen(os.dup(1), "wb")
    os.dup2(os.open(os.devnull, os.O_WRONLY), 1)

    for library in LEFT_OUT:
        sys.modules[library] = None  # type: ignore[assignment]  # importing it fails, as if it were not installed
    loader: Optional[BaseLoader] = None
    try:
        if spec["loader"]:
            module, name = spec["loader"]
            loader = getattr(importlib.import_module(module), name)(**spec["options"])
            for library in spec["needs"]:
                importlib.import_module(library)
    except Exception as exc:
        _say(answers, {"ready": False, "lacks": f"{type(exc).__name__}: {exc}"[:ERROR_CHARS]})
        return
    if loader is not None:
        _limit(spec["memory"], spec["seconds"])
    _say(answers, {"ready": True})
    if loader is not None:
        answer = _read(loader, spec)
        try:
            _say(answers, answer)
        except MemoryError:  # there was enough for the text, and not for passing it on
            answer.clear()
            _say(answers, {"failed": TOO_MUCH_MEMORY})
    # Not the usual way out, which clears up everything the file was made into first.
    os._exit(0)


def _read(loader: BaseLoader, spec: Dict[str, Any]) -> Dict[str, Any]:
    logged = _keep_what_is_logged(spec["level"])
    try:
        document = loader.read(Path(spec["file"]), Allowance(spec["chars"]))
        return {"document": asdict(document), "logged": logged}
    except Exception as exc:
        failure = TOO_MUCH_MEMORY if _of_memory(exc) else _text(exc)
    # Outside the block above, which holds on to all that was read.
    return {"failed": failure, "logged": logged}


def _text(exc: Exception) -> str:
    said = str(exc) if isinstance(exc, LoaderError) else f"Could not read it: {exc}"
    return said[:ERROR_CHARS]


def _of_memory(exc: Optional[BaseException]) -> bool:
    """Whether it ran out of memory, also where a library made another error of that."""
    while exc is not None:
        if isinstance(exc, MemoryError) or "memory allocation failed" in str(exc).lower():
            return True
        exc = exc.__cause__ or exc.__context__
    return False


def _say(answers: Any, what: Dict[str, Any]) -> None:
    answers.write(json.dumps(what, ensure_ascii=False).encode("utf-8", "surrogatepass") + b"\n")
    answers.flush()


def _keep_what_is_logged(level: int) -> List[List[Any]]:
    """What the loaders log, for the server to put in its log. Not what their libraries do, who quote the file."""
    kept: List[List[Any]] = []

    class Keep(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            if len(kept) < LOG_LINES:
                kept.append([record.name, record.levelno, record.getMessage()])

    ours = logging.getLogger("src.loaders")
    ours.setLevel(level)
    ours.addHandler(Keep())
    ours.propagate = False
    logging.lastResort = None
    return kept


# --------------------------------------------------------------------------- #
# Limits
# --------------------------------------------------------------------------- #


def _limit(memory: int, seconds: float) -> None:
    """Take no more than ``memory`` bytes from here on, and no more than ``seconds`` of
    processor time: the server stops this process when they are over, unless it has gone itself."""
    try:
        import resource
    except ImportError:  # Windows
        _watch_memory(memory)
        return
    _set(resource, resource.RLIMIT_CPU, int(seconds) + 5)
    _set(resource, resource.RLIMIT_CORE, 0)
    in_use = _address_space(resource.getpagesize())
    # macOS takes the limit and does not keep to it.
    if in_use is None or not _set(resource, resource.RLIMIT_AS, in_use + memory):
        _watch_memory(memory)


def _set(resource: Any, which: int, limit: int) -> bool:
    try:
        hard = resource.getrlimit(which)[1]
        if hard != resource.RLIM_INFINITY:
            limit = min(limit, hard)
        resource.setrlimit(which, (limit, hard))
        return True
    except (OSError, ValueError):
        return False


def _address_space(page: int) -> Optional[int]:
    """How much this process has mapped so far. Linux says."""
    try:
        return int(Path("/proc/self/statm").read_text().split()[0]) * page
    except (OSError, ValueError, IndexError):
        return None


def _watch_memory(memory: int, every: float = 0.05) -> None:
    """Where the system sets no limit: look every so often, and end the process when it has used up its memory."""
    before = _used()
    if before is None:
        return
    start = before

    def watch() -> None:
        while True:
            time.sleep(every)
            if (_used() or 0) - start > memory:
                os._exit(OUT_OF_MEMORY)

    threading.Thread(target=watch, daemon=True).start()


def _used() -> Optional[int]:
    """The memory this process holds, in bytes: what it holds now where Linux says, and elsewhere the most it has held
    so far. On Linux "the most so far" will not do: a new process begins there with the most that the process which
    started it ever held, so the reader of a server of 1.5 GB could take 1.5 GB more before anything was seen to grow."""
    if sys.platform == "win32":
        return _used_on_windows()
    import resource

    try:
        return int(Path("/proc/self/statm").read_text().split()[1]) * resource.getpagesize()
    except (OSError, ValueError, IndexError):
        pass
    most = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return most if sys.platform == "darwin" else most * 1024


def _used_on_windows() -> Optional[int]:
    import ctypes

    class Counters(ctypes.Structure):  # PROCESS_MEMORY_COUNTERS
        _fields_ = [("cb", ctypes.c_uint32), ("PageFaultCount", ctypes.c_uint32), *(
            (name, ctypes.c_size_t) for name in (
                "PeakWorkingSetSize", "WorkingSetSize", "QuotaPeakPagedPoolUsage", "QuotaPagedPoolUsage",
                "QuotaPeakNonPagedPoolUsage", "QuotaNonPagedPoolUsage", "PagefileUsage", "PeakPagefileUsage",
            )
        )]

    try:
        kernel = ctypes.WinDLL("kernel32")  # type: ignore[attr-defined]
        kernel.GetCurrentProcess.restype = ctypes.c_void_p
        kernel.K32GetProcessMemoryInfo.argtypes = [ctypes.c_void_p, ctypes.POINTER(Counters), ctypes.c_uint32]
        counters = Counters(cb=ctypes.sizeof(Counters))
        if not kernel.K32GetProcessMemoryInfo(kernel.GetCurrentProcess(), ctypes.byref(counters), counters.cb):
            return None
        return int(counters.PeakPagefileUsage)
    except (AttributeError, OSError):
        return None
