"""Reading a file in a process of its own.

Python runs one thing at a time, and some of what reads files (a regular expression, an
XML parser) lets nobody else in while it works. So a file that keeps its loader busy
keeps the whole server from answering, and one that wants all the memory takes the
server with it. Read by a process of its own, it can do neither: the process is
stopped when its time or its memory is used up, and the person is told.

* The process is a new Python that is given the loader's name and the file's, on its
  input, and answers with the text, on its output. There are no queues or pools of
  ``multiprocessing`` here: they need shared memory, which a function on Vercel has not.
* It imports the one library it needs, nothing of the server (see ``child.py``), and it is
  told no settings and no keys: its environment holds only what a program needs to start.
* Where no process can be started, files are read here as before. The log says so once,
  and so does ``/status``, to the admin.
* That is said only of a server that cannot start any. Whatever goes wrong with one file
  is that file's: it is refused, and the next is read by a process of its own again. Else
  whoever sends the right file could have everyone's read without a limit.
"""

from __future__ import annotations

import atexit
import errno
import importlib.util
import json
import logging
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import IO, Any, Dict, Iterator, List, Optional, Set

import src
from src.config import Settings, get_settings
from src.loaders.base import (
    MOST_TEXT,
    TOO_MUCH_MEMORY,
    TOOK_TOO_LONG,
    Allowance,
    BaseLoader,
    LoadedDocument,
    LoadedPage,
    LoaderError,
)
from src.loaders.child import OUT_OF_MEMORY
from src.logging_setup import get_logger

logger = get_logger(__name__)

#: What the person reads when the process ended without an answer, and nobody stopped it.
BROKE_OFF = "The program that reads this kind of file broke off partway, so it was not added. The file may be damaged."

#: What the person reads when a process could not be started for their file, and can be for others.
NOT_NOW = "The server could not start reading it just now, so it was not added. Try again in a minute."

#: How long the process may take until it is ready to read. A first start on a slow disk takes seconds.
START_SECONDS = 30.0
#: How long files are read here before another process is tried, once one could not be started.
RETRY_SECONDS = 600.0
#: A bound on the answer, of which the text is all but a little.
ANSWER_BYTES_PER_CHAR = 8

_BOOT = """
import json, sys
spec = json.loads(sys.stdin.buffer.readline())
sys.path[:] = spec["path"]
try:
    from src.loaders.child import main
except Exception as exc:
    print(json.dumps({"ready": False, "why": f"{type(exc).__name__}: {exc}"}))
else:
    main(spec)
"""

# All that the process is told of the server's environment, which holds its keys: where
# programs, libraries, temporary files and Tesseract's languages are, and the language.
_PASSED_ON = (
    "PATH", "HOME", "LANG", "LANGUAGE", "TZ", "TMPDIR", "TEMP", "TMP", "LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH",
    "DYLD_FALLBACK_LIBRARY_PATH", "TESSDATA_PREFIX", "OMP_THREAD_LIMIT", "SYSTEMROOT", "WINDIR", "PATHEXT", "COMSPEC",
    "USERPROFILE",
)


#: What the system says when it is short of something for the moment.
_SHORT_OF = (errno.EAGAIN, errno.ENOMEM, errno.EMFILE, errno.ENFILE)


class _CannotStart(Exception):
    """No process can be started here. Its text says why."""


class _DidNotStart(_CannotStart):
    """This one did not get as far as reading. Another may: the server can be short of memory for the moment."""


class _Lacks(Exception):
    """The process does not find what this kind of file is read with, though the server does."""


class _State:
    """Whether processes of their own can be started here, as far as anyone has tried."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.problem: Optional[str] = None
        self.tried = False
        self.again_at = 0.0
        self.compiled: Optional[str] = None  # a folder for what Python compiles, where it cannot keep that itself
        self.lacking: Set[str] = set()  # the loaders whose files are read here, because a process lacks their library

    @property
    def works(self) -> bool:
        return self.tried and self.problem is None

    def worked(self) -> None:
        self.tried, self.problem = True, None

    def lacks(self, name: str, why: str) -> None:
        if name not in self.lacking:
            self.lacking.add(name)
            logger.warning("A separate process does not find what %s files are read with (%s), so the server reads those itself.", name, why)

    def stumbled(self, why: str) -> None:
        logger.warning("The process that was to read a file did not start (%s). Others do, so that file alone was refused.", why)

    def failed(self, why: str) -> None:
        with self.lock:
            said, self.tried, self.problem = self.problem, True, why
            self.again_at = time.monotonic() + RETRY_SECONDS
        if said is None:
            logger.warning(
                "No separate process could be started to read files (%s), so the server reads them itself: "
                "a file that takes long to read then keeps everyone waiting.", why,
            )


_state = _State()


def load(loader: BaseLoader, path: Path) -> LoadedDocument:
    """What ``loader`` reads in the file, within the limits of the settings."""
    not_installed = loader.not_installed()
    if not_installed:
        raise LoaderError(not_installed)
    settings = get_settings()
    seconds, chars = settings.ingestion.read_seconds, most_text(settings)
    try:
        if loader.apart and settings.ingestion.read_apart and time.monotonic() >= _state.again_at:
            try:
                return _read_apart(loader, path, seconds, settings.ingestion.read_memory_mb * 1024 * 1024, chars)
            except _Lacks as exc:
                _state.lacks(loader.name, str(exc))
            except _CannotStart as exc:
                if isinstance(exc, _DidNotStart) and (_state.works or _one_starts()):
                    _state.stumbled(str(exc))
                    raise LoaderError(NOT_NOW) from None
                _state.failed(str(exc))
        return loader.read(path, Allowance(chars, seconds))
    except MemoryError:
        raise LoaderError(TOO_MUCH_MEMORY) from None


def most_text(settings: Settings) -> int:
    """How much text a file may give. A server that holds only so many passages has no room for
    ten times what they hold: cutting that up only to refuse it would take longer than reading it."""
    passages = settings.ingestion.max_chunks
    if passages is None:
        return MOST_TEXT
    return min(MOST_TEXT, max(1_000_000, 10 * passages * settings.chunker.chunk_size))


def how_files_are_read() -> str:
    """For the admin: "apart", "together" where no process can be started, or "off"
    where the settings say so. Tries it, if nobody has added a file yet."""
    if not get_settings().ingestion.read_apart:
        return "off"
    if not _state.tried:
        try:
            _start_one()
        except _CannotStart as exc:
            _state.failed(str(exc))
    return "apart" if _state.problem is None else "together"


def _start_one() -> None:
    """Start a process that is to read nothing, and so needs no library and no file."""
    _ask({"loader": None}, (), START_SECONDS, 1)


def _one_starts() -> bool:
    try:
        _start_one()
        return True
    except _CannotStart:
        return False


def _read_apart(loader: BaseLoader, path: Path, seconds: float, memory: int, chars: int) -> LoadedDocument:
    kind = type(loader)
    answer = _ask({
        "loader": [kind.__module__, kind.__qualname__], "options": loader.options(), "needs": loader.needs,
        "file": str(path), "chars": chars, "memory": memory, "seconds": seconds,
        "level": logging.getLogger(kind.__module__).getEffectiveLevel(),
    }, loader.needs, seconds, chars)
    for name, level, message in answer.get("logged", []):
        if str(name).startswith("src.loaders"):
            logging.getLogger(name).log(level, "%s", message)
    if "failed" in answer:
        raise LoaderError(answer["failed"])
    document = answer["document"]
    return LoadedDocument(**{**document, "pages": [LoadedPage(**page) for page in document["pages"]]})


def _ask(spec: Dict[str, Any], needs: Any, seconds: float, chars: int) -> Dict[str, Any]:
    """Start a process, have it do what ``spec`` says, and return its answer."""
    try:
        process = subprocess.Popen(
            _command(needs), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            env=_environment(), **_of_its_own(),
        )
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        short = isinstance(exc, OSError) and exc.errno in _SHORT_OF
        raise (_DidNotStart if short else _CannotStart)(f"{type(exc).__name__}: {exc}") from exc
    assert process.stdin is not None and process.stdout is not None
    try:
        with _stopped_after(START_SECONDS, process) as late:
            try:
                with process.stdin as told:
                    told.write(json.dumps({**spec, "path": _import_path()}).encode("ascii") + b"\n")
            except OSError:
                pass  # it is gone already, and has said nothing
            first = _json(process.stdout.readline(65_536))
        if late.is_set():
            raise _DidNotStart(f"it was not ready after {START_SECONDS:.0f} seconds")
        if first.get("ready") or first.get("lacks"):
            _state.worked()  # from now on, not only once it has read the file: others may ask meanwhile
        if first.get("lacks"):
            raise _Lacks(str(first["lacks"]))
        if not first.get("ready"):
            raise _DidNotStart(str(first.get("why") or f"it ended with code {_ended(process)}"))
        with _stopped_after(seconds, process) as late:
            answer = _read_all(process.stdout, 1_000_000 + ANSWER_BYTES_PER_CHAR * chars)
        if late.is_set():
            return {"failed": TOOK_TOO_LONG}
        return _json(answer) or {"failed": _why_it_ended(_ended(process))}
    finally:
        _stop(process)
        process.stdout.close()
        process.wait()


def _command(needs: Any) -> List[str]:
    if not sys.executable or getattr(sys, "frozen", False):  # packed into one program, which this would start again
        raise _CannotStart("there is no Python program to start")
    command = [sys.executable, "-I", "-S", "-W", "ignore"]
    if sys.flags.utf8_mode:
        command += ["-X", "utf8"]
    if not all(map(_is_compiled, ("src", *needs))):
        with _state.lock:
            if _state.compiled is None:
                try:
                    _state.compiled = tempfile.mkdtemp(prefix="rag_compiled_")
                    atexit.register(_remove, _state.compiled, os.getpid())
                except OSError:  # a full disk: it starts more slowly then
                    pass
        command += ["-X", f"pycache_prefix={_state.compiled}"] if _state.compiled else ["-B"]
    elif sys.dont_write_bytecode:
        command.append("-B")
    return [*command, "-c", _BOOT]


def _is_compiled(library: str) -> bool:
    """Whether Python finds ``library`` compiled. Some hosts install it without and cannot write there, and
    compiling it takes a second or two: too long to do again for each file."""
    try:
        found = importlib.util.find_spec(library.partition(".")[0])
        return found is None or found.origin is None or os.path.exists(importlib.util.cache_from_source(found.origin))
    except (ImportError, NotImplementedError, ValueError):
        return True


def _remove(folder: str, made_by: int) -> None:
    if os.getpid() == made_by:
        import shutil

        shutil.rmtree(folder, ignore_errors=True)


def _import_path() -> List[str]:
    """Where this server finds its own code and its libraries, for a process that starts elsewhere."""
    root = str(Path(src.__file__).resolve().parent.parent)
    return list(dict.fromkeys([root, *(os.path.abspath(entry) for entry in sys.path)]))


def _environment() -> Dict[str, str]:
    return {name: value for name, value in os.environ.items() if name.upper() in _PASSED_ON or name.startswith("LC_")}


def _of_its_own() -> Dict[str, Any]:
    """In a group of its own, so that Tesseract, which it starts in turn, can be stopped with it."""
    if sys.platform == "win32":
        return {"creationflags": subprocess.CREATE_NO_WINDOW}
    return {"start_new_session": True}


@contextmanager
def _stopped_after(seconds: float, process: "subprocess.Popen[bytes]") -> Iterator[threading.Event]:
    """Stop ``process`` if the block takes longer than ``seconds``, which ends its output. The event says if it was."""
    late = threading.Event()

    def stop() -> None:
        late.set()
        _stop(process)

    timer = threading.Timer(seconds, stop)
    timer.daemon = True
    timer.start()
    try:
        yield late
    finally:
        timer.cancel()


def _stop(process: "subprocess.Popen[bytes]") -> None:
    if sys.platform == "win32":
        if process.poll() is None:  # with those it has started
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(process.pid)], capture_output=True, check=False)
            process.kill()
        return
    try:
        # The group may outlive the process, and its number is given to nobody else while any of it is left.
        os.killpg(process.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):  # all of them are gone
        pass


def _ended(process: "subprocess.Popen[bytes]") -> int:
    """What a process that says no more ended with. One that goes on all the same is stopped."""
    try:
        return process.wait(2)
    except subprocess.TimeoutExpired:
        _stop(process)
        return process.wait()


def _read_all(output: IO[bytes], most: int) -> bytes:
    pieces, length = [], 0
    while length <= most:
        piece = output.read(1024 * 1024)
        if not piece:
            break
        pieces.append(piece)
        length += len(piece)
    return b"".join(pieces) if length <= most else b""


def _json(said: bytes) -> Dict[str, Any]:
    try:
        answer = json.loads(said.decode("utf-8", "surrogatepass"))
    except ValueError:
        return {}
    return answer if isinstance(answer, dict) else {}


def _why_it_ended(code: int) -> str:
    if code == OUT_OF_MEMORY or code == -getattr(signal, "SIGKILL", 9):  # the second by the system, short of memory
        return TOO_MUCH_MEMORY
    if code == -getattr(signal, "SIGXCPU", 24):
        return TOOK_TOO_LONG
    return BROKE_OFF
