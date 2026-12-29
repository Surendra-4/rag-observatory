"""The CI jobs that run side by side must together run every test file once (scripts/ci_shard.py)."""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import ci_shard  # noqa: E402

WORKFLOW = (ROOT / ".github" / "workflows" / "ci.yml").read_text()


def _run(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, str(ROOT / "scripts" / "ci_shard.py"), *args], capture_output=True, text=True, cwd=ROOT)


@pytest.mark.parametrize("jobs", [1, 2, 3, 5, 8])
def test_the_jobs_together_run_every_test_file_once(jobs):
    files = ci_shard.every_test_file()
    assert Path(__file__).relative_to(ROOT).as_posix() in files and len(files) > 100
    shared = ci_shard.shards(files, jobs)
    assert len(shared) == jobs
    assert sorted(name for one in shared for name in one) == files  # none left out, none twice
    assert all(one == sorted(one) for one in shared)  # each in the order pytest runs it


def test_every_file_pytest_collects_from_is_shared_out():
    """A test file under another name than test_*.py would run in the whole run and in no job."""
    named = set(ci_shard.every_test_file())
    others = {
        path.relative_to(ROOT).as_posix() for path in (ROOT / "tests").rglob("*.py")
        if re.search(r"^def test_|^    def test_", path.read_text(), re.M) and path.relative_to(ROOT).as_posix() not in named
    }
    # Helpers may define functions for tests to call; none of them may be collected by its name.
    assert not {name for name in others if Path(name).name.startswith("test_") or Path(name).name.endswith("_test.py")}


def test_the_split_is_the_same_every_time_and_about_even():
    files = ci_shard.every_test_file()
    assert ci_shard.shards(files, 5) == ci_shard.shards(list(reversed(files)), 5)
    sizes = [sum((ROOT / name).stat().st_size for name in one) for one in ci_shard.shards(files, 5)]
    assert max(sizes) < 1.2 * min(sizes)


def test_files_that_need_one_process_stay_in_one_job_in_their_order():
    files = ci_shard.every_test_file()
    for jobs in (2, 5, 8):
        for group in ci_shard.TOGETHER:
            homes = [next(i for i, one in enumerate(ci_shard.shards(files, jobs)) if name in one) for name in group]
            assert len(set(homes)) == 1
            job = ci_shard.shards(files, jobs)[homes[0]]
            assert [name for name in job if name in group] == list(group)


def test_named_files_are_shared_out_among_themselves():
    some = ci_shard.every_test_file()[:7]
    shared = ci_shard.shards(some, 3)
    assert sorted(name for one in shared for name in one) == some


def test_the_command_prints_one_jobs_files_and_refuses_what_makes_no_sense():
    whole = _run("1", "1")
    assert whole.returncode == 0 and whole.stdout.split() == ci_shard.every_test_file()
    first, second = _run("1", "2"), _run("2", "2")
    assert sorted(first.stdout.split() + second.stdout.split()) == ci_shard.every_test_file()
    for bad in (("0", "2"), ("3", "2"), ("x", "2"), ("1",), ("1", "2", "tests/test_no_such_file.py"), ("2", "2", "tests/test_ci_shard.py")):
        refused = _run(*bad)
        assert refused.returncode == 2 and refused.stdout == "", bad  # nothing for pytest to take as "every file"


def test_the_workflow_asks_for_as_many_jobs_as_it_starts():
    """A matrix of five that asks for "of 4" would leave a part of the tests out."""
    for job, wanted in (("backend", r"python scripts/ci_shard\.py \$\{\{ matrix\.shard \}\} (\d+)\)"), ("postgres", r"python scripts/ci_shard\.py \$\{\{ matrix\.shard \}\} (\d+) \$POSTGRES_TESTS\)")):
        part = WORKFLOW.split(f"\n  {job}:\n", 1)[1].split("\n  # ", 1)[0]
        shard = re.search(r"shard: \[([0-9, ]+)\]", part)
        assert shard, job
        numbers = [int(n) for n in shard[1].split(",")]
        asked = re.search(wanted, part)
        assert asked, job
        assert numbers == list(range(1, int(asked[1]) + 1)), job


def test_the_files_named_for_postgres_exist():
    part = WORKFLOW.split("\n  postgres:\n", 1)[1]
    listed = re.findall(r"tests/test_\w+\.py", part.split("POSTGRES_TESTS: >-", 1)[1].split("\n    steps:", 1)[0])
    assert len(listed) > 40 and len(listed) == len(set(listed))
    assert not [name for name in listed if not (ROOT / name).is_file()]
