"""
Write down what a pipeline can choose, for the site.

    python scripts/write_pipeline_options.py

It writes ``frontend/src/content/pipelines/options.json``: the stages in the order of the work, the settings of each
with their range and their default, every option with its cost in calls to the chat model and whether the hosted site
has it, and the metrics of the Evaluate room. So a page needs no server to show and explain them, and the words beside
them are the site's own (``frontend/src/lib/pipelines/words.ts``).

All of it comes from ``src/pipelines/spec.py``, ``src/pipelines/registry.py`` and ``src/evaluation/contracts.py``. After a
change to one of them run this again: ``tests/test_pipelines_options.py`` fails until then. Which options a server has
now is not in here, but in what ``GET /pipelines`` answers.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any, Dict, List

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))  # a script finds only the modules beside it

from src.evaluation.contracts import METRICS
from src.pipelines.registry import OF_THE_CHAT_MODEL, OPTIONS, STAGES, Option
from src.pipelines.spec import TYPED, VERSION, Pipeline

OPTIONS_FILE = ROOT / "frontend" / "src" / "content" / "pipelines" / "options.json"


def settings_of(stage: str) -> List[Dict[str, Any]]:
    """The settings of one stage, those inside another one included, each by its path."""
    schema = Pipeline.model_json_schema()
    parts = schema["$defs"]

    def below(path: str, name: str) -> List[Dict[str, Any]]:
        found: List[Dict[str, Any]] = []
        for field, said in parts[name]["properties"].items():
            kinds = [kind for kind in said.get("anyOf", [said]) if kind.get("type") != "null"]
            kind, can_be_off = kinds[0], "anyOf" in said
            of = kind.get("$ref", "").rpartition("/")[2]
            here = f"{path}.{field}"
            if of:
                if can_be_off:
                    found.append({"id": here, "kind": "part", "default": None, "can_be_off": True})
                found += below(here, of)
            else:
                found.append(_setting(here, kind, can_be_off))
        return found

    field = schema["properties"].get(stage)
    return below(stage, field["$ref"].rpartition("/")[2]) if field else []


def _setting(path: str, kind: Dict[str, Any], can_be_off: bool) -> Dict[str, Any]:
    each = kind.get("items", {})
    default: Any = Pipeline().setting(path)
    if default is None and not can_be_off:  # inside a part that is off by default
        default = kind.get("default")
    said = {
        "id": path,
        "kind": {"integer": "whole", "string": "choice" if "enum" in kind else "text", "boolean": "switch", "array": "list",
                 "object": "pairs"}.get(kind["type"], kind["type"]),
        "default": default,
        "can_be_off": can_be_off or None,
        "least": kind.get("minimum"),
        "most": kind.get("maximum"),
        "longest": kind.get("maxLength") or kind.get("maxItems") or kind.get("maxProperties"),
        "choices": kind.get("enum") or each.get("enum"),
        "typed": path in TYPED or None,  # a person's own words, files or dates: left out of a link unless they say so
        "of_the_chat_model": path in OF_THE_CHAT_MODEL or None,  # not every one takes it: ``GET /pipelines`` says whether the server's does
    }
    return {key: value for key, value in said.items() if value is not None or key == "default"}


def _option(option: Option) -> Dict[str, Any]:
    said: Dict[str, Any] = {"id": option.id}
    if option.when is not None:
        said["when"] = {key: value for key, value in option.when._asdict().items() if value is not None}
    said.update(reads=list(option.reads), calls=list(option.calls), hosted=option.hosted)
    if option.most_hosted:
        said["most_hosted"] = dict(option.most_hosted)
    return said


def described() -> Dict[str, Any]:
    return {
        "version": VERSION,
        "defaults": Pipeline().model_dump(mode="json"),
        "stages": [
            {
                "id": stage.name, "side": stage.side, "settings": settings_of(stage.name),
                "options": [_option(option) for option in OPTIONS if option.stage == stage.name],
            }
            for stage in STAGES
        ],
        "metrics": [
            {
                "id": metric.id, "number": metric.number, "kind": metric.kind, "needs": list(metric.needs), "at_k": metric.at_k,
                "more_is_better": metric.more_is_better, "share": metric.share,
                **({} if metric.characters is None else {"characters": metric.characters}),
            }
            for metric in METRICS
        ],
    }


def written() -> str:
    return json.dumps(described(), ensure_ascii=False, indent=1) + "\n"


if __name__ == "__main__":
    OPTIONS_FILE.parent.mkdir(parents=True, exist_ok=True)
    OPTIONS_FILE.write_text(written(), encoding="utf-8")
    print(f"wrote {OPTIONS_FILE.relative_to(ROOT)}")
