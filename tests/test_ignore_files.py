"""No rule of an ignore file may leave out a part of the site's code.

``build/`` in ``frontend/.gitignore`` is meant for what a build writes. Without a slash in front it is any folder of that name,
so the room Build (``src/app/build``, ``src/components/build``) would have been missing in every commit, without a word.
``.vercelignore`` does the same to what is sent to the host.
"""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path
from typing import List

import pytest

from src.config import PROJECT_ROOT

SITE = "frontend/src"
#: Named here too: where a rule has kept them out of a commit, a checkout has no such file that could show it.
ROOMS = ["ask", "build", "evaluate", "files", "findings", "indexes", "learn", "p"]


def _of_the_site() -> List[str]:
    files = [path.relative_to(PROJECT_ROOT).as_posix() for path in (PROJECT_ROOT / SITE).rglob("*") if path.is_file()]
    return sorted({
        *(file for file in files if not file.endswith(".DS_Store")),
        *(f"{SITE}/{place}/{room}/page.tsx" for place in ("app", "components") for room in ROOMS),
    })


def _left_out(tmp_path: Path, files: List[str]) -> List[str]:
    """Those that git would leave out by the ignore files in ``tmp_path``, each with the rule that does it."""
    alone = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_SYSTEM": os.devnull}  # not by a rule of whoever runs this
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True, env=alone)
    said = subprocess.run(
        ["git", "-C", str(tmp_path), "check-ignore", "--no-index", "--verbose", "--stdin"],
        input="\n".join(files), capture_output=True, text=True, env=alone,
    )
    assert said.returncode in (0, 1), said.stderr  # 1: none is left out
    return said.stdout.splitlines()


@pytest.mark.skipif(shutil.which("git") is None, reason="it takes git to read the rules as git does")
@pytest.mark.parametrize("names", [(".gitignore", "frontend/.gitignore"), (".vercelignore",)], ids=["git", "Vercel"])
def test_no_rule_leaves_out_a_file_of_the_site(tmp_path, names):
    (tmp_path / "frontend").mkdir()
    for name in names:
        shutil.copy(PROJECT_ROOT / name, tmp_path / name.replace(".vercelignore", ".gitignore"))
    files = _of_the_site()
    assert len(files) > 400  # they are there
    assert _left_out(tmp_path, files) == []
    # And it would be seen: the rule as it was.
    with (tmp_path / "frontend/.gitignore").open("a") as rules:
        rules.write("\nbuild/\n")
    assert f"{SITE}/app/build/page.tsx" in "\n".join(_left_out(tmp_path, files))


#: Where secrets come to stand on somebody's machine: what the README has them write, what the host's command line writes, and
#: what a server makes for itself.
SECRET = [
    ".env", ".env.local", ".env.production", ".env.production.local", ".env.development.local", "frontend/.env", "frontend/.env.local",
    "frontend/.env.production.local", "server.pem", "certs/tls.key", "var/secrets.key", "var/app.db", ".vercel/project.json",
]


@pytest.mark.skipif(shutil.which("git") is None, reason="it takes git to read the rules as git does")
@pytest.mark.parametrize("names", [(".gitignore", "frontend/.gitignore"), (".vercelignore",)], ids=["git", "Vercel"])
def test_no_file_of_secrets_can_be_committed_or_sent_to_the_host(tmp_path, names):
    (tmp_path / "frontend").mkdir()
    for name in names:
        shutil.copy(PROJECT_ROOT / name, tmp_path / name.replace(".vercelignore", ".gitignore"))
    left_out = {line.partition("\t")[2] for line in _left_out(tmp_path, SECRET)}
    # Vercel's command line never sends its own folder, and says so itself.
    assert [file for file in SECRET if file not in left_out and not (file.startswith(".vercel/") and ".vercelignore" in names)] == []
    examples = [".env.example", ".env.production.example", "frontend/.env.example"]
    assert all((PROJECT_ROOT / file).is_file() for file in examples)
    assert [line for line in _left_out(tmp_path, examples) if ":!" not in line] == []


def test_the_image_takes_the_code_and_the_requirements_and_nothing_else():
    """It begins with leaving out everything, so a file of secrets beside the code is in no image."""
    rules = [line for line in (PROJECT_ROOT / ".dockerignore").read_text().splitlines() if line and not line.startswith("#")]
    assert rules == ["*", "!requirements*.txt", "!src/", "**/__pycache__/"]
