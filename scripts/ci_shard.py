"""Which test files one of several CI jobs runs, so that the jobs run side by side.

    python scripts/ci_shard.py 2 5                              # the 2nd of 5 jobs, of every test file
    python scripts/ci_shard.py 1 3 tests/test_a.py tests/test_b.py  # the 1st of 3, of the files named

One process took 45 minutes for the whole suite, whatever the change. Shared out, each job takes a part of it.

The files go by size, the largest first, each to the job that has least so far: a file's size is a fair guess at its
time, and needs no table that goes stale. The split depends only on the names and sizes of the files, so every job of
one run works out the same one, and a new test file is in some job without anybody listing it.
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Dict, List, Sequence

ROOT = Path(__file__).resolve().parent.parent
TESTS = ROOT / "tests"

#: Files that have to run in one process, in this order: the second relies on what the first has loaded.
TOGETHER: Sequence[Sequence[str]] = (
    ("tests/test_embedder.py", "tests/test_faiss_thread_safety.py"),
)


def every_test_file() -> List[str]:
    """All test files, as pytest names them from the root."""
    return sorted(path.relative_to(ROOT).as_posix() for path in TESTS.rglob("test_*.py"))


def shards(files: Sequence[str], jobs: int) -> List[List[str]]:
    """``files`` shared out over ``jobs`` jobs, each list in the order pytest would run it."""
    if jobs < 1:
        raise ValueError("There has to be at least one job.")
    names = sorted(set(files))
    # A group that runs together is shared out as one, under the name of its first file.
    lead: Dict[str, str] = {}
    for group in TOGETHER:
        present = [name for name in group if name in names]
        for name in present:
            lead[name] = present[0]
    units: Dict[str, List[str]] = {}
    for name in names:
        units.setdefault(lead.get(name, name), []).append(name)

    def size(unit: str) -> int:
        return sum((ROOT / name).stat().st_size for name in units[unit])

    out: List[List[str]] = [[] for _ in range(jobs)]
    load = [0] * jobs
    for unit in sorted(units, key=lambda one: (-size(one), one)):
        lightest = min(range(jobs), key=lambda job: (load[job], job))
        out[lightest].extend(units[unit])
        load[lightest] += size(unit)
    return [sorted(one) for one in out]


def main(argv: Sequence[str]) -> int:
    try:
        job, jobs = int(argv[1]), int(argv[2])
    except (IndexError, ValueError):
        print(__doc__, file=sys.stderr)
        return 2
    if not 1 <= job <= jobs:
        print(f"There is no job {job} of {jobs}.", file=sys.stderr)
        return 2
    files = list(argv[3:]) or every_test_file()
    missing = [name for name in files if not (ROOT / name).is_file()]
    if missing:
        print(f"No such test file: {', '.join(missing)}", file=sys.stderr)
        return 2
    mine = shards(files, jobs)[job - 1]
    if not mine:  # more jobs than files: pytest with no file would run them all
        print(f"Job {job} of {jobs} has no file to run.", file=sys.stderr)
        return 2
    print(" ".join(mine))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
