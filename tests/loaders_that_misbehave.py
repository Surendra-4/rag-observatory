"""Loaders for tests/test_reading_apart.py, in a module that a process of its own can import."""

from __future__ import annotations

import json
import logging
import os
import re
import sys
import warnings
from pathlib import Path

from src.loaders.base import Allowance, BaseLoader, LoadedDocument, LoaderError


class _Odd(BaseLoader):
    extensions = (".odd",)
    apart = True

    def told(self, path: Path, text: str) -> LoadedDocument:
        return self._document(path, [self._page(path, text)])


class Endless(_Odd):
    """Busy for good in one call that lets no other thread run, as the look at a CSV was."""

    name = "endless"

    def read(self, path: Path, allowance: Allowance) -> LoadedDocument:
        re.match(r"(a+)+$", "a" * 64 + "b")
        raise AssertionError("not in this lifetime")


class Greedy(_Odd):
    name = "greedy"

    def read(self, path: Path, allowance: Allowance) -> LoadedDocument:
        held = []
        while True:
            held.append(bytearray(16 * 1024 * 1024))


class GreedyInside(_Odd):
    """The library it uses makes another error of it."""

    name = "greedy_inside"

    def read(self, path: Path, allowance: Allowance) -> LoadedDocument:
        try:
            return self.told(path, "a" * 10**12)
        except MemoryError as exc:
            raise LoaderError("Could not read it") from exc


class Crashing(_Odd):
    name = "crashing"

    def read(self, path: Path, allowance: Allowance) -> LoadedDocument:
        os.abort()


class Failing(_Odd):
    name = "failing"

    def read(self, path: Path, allowance: Allowance) -> LoadedDocument:
        raise LoaderError(f"Could not read {path}: it is odd")


class Chatty(_Odd):
    """Writes where it should not, and says what the process it runs in is like."""

    name = "chatty"

    def read(self, path: Path, allowance: Allowance) -> LoadedDocument:
        print("printed")
        os.write(1, b"written\n")
        warnings.warn("warned of quince")
        logging.getLogger("src.loaders.chatty").warning("logged by %s", "ours")
        logging.getLogger("pypdf").error("logged of quince")
        return self.told(path, json.dumps({
            "process": os.getpid(), "environment": sorted(os.environ), "modules": sorted(name for name, module in sys.modules.items() if module), "chars": allowance.chars,
        }))


class NotHere(_Odd):
    """Needs a library that is not installed."""

    name = "not_here"
    needs = ("a_library_that_is_not_installed",)

    def read(self, path: Path, allowance: Allowance) -> LoadedDocument:
        return self.told(path, f"read by process {os.getpid()}")
