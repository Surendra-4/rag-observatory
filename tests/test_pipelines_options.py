"""What the site knows of the options without asking a server is what the server's own list says."""

from __future__ import annotations

import json

from scripts import write_pipeline_options as options


def test_the_file_is_up_to_date():
    assert json.loads(options.OPTIONS_FILE.read_text(encoding="utf-8")) == options.described(), (
        "the options have changed: run python scripts/write_pipeline_options.py"
    )


def test_every_setting_is_in_it_once_with_its_default():
    listed = [setting for stage in options.described()["stages"] for setting in stage["settings"]]
    ids = [setting["id"] for setting in listed]
    assert len(set(ids)) == len(ids)

    def paths(value, path=""):
        return [p for key, below in value.items() for p in (paths(below, f"{path}{key}.") if isinstance(below, dict) and below else [f"{path}{key}"])]

    assert set(paths(options.described()["defaults"])) - {"version"} == set(ids) - {"cutting.large.size", "cutting.large.swap"}


def test_it_does_not_depend_on_which_files_are_there():
    """Or every package would have to write it anew, and all of them at once."""
    assert "offered" not in options.written() and "there" not in options.written()
