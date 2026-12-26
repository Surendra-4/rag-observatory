"""Pipelines made up at random, each within what a person can choose."""

from __future__ import annotations

import json
import random
from pathlib import Path
from typing import Any, Dict, Iterator

from src.pipelines.spec import TYPED, Pipeline

_WRITTEN = Path(__file__).resolve().parents[2] / "frontend" / "src" / "content" / "pipelines" / "options.json"
SETTINGS = [setting for stage in json.loads(_WRITTEN.read_text(encoding="utf-8"))["stages"] for setting in stage["settings"]]
#: What people type, as badly as they can.
TEXTS = [
    "Answer in German.", 'Say "yes" or \'no\'.', "One\nline, and\r\nanother", '"""\nimport os\n"""', "\\", "\\\"", "#: end", "#: if sent.variety",
    "\u202egnp.exe", "\u2028x = 1", "a\x00b\x0cc", "{0} %s ${x}", "<img src=x onerror=alert(1)>", "ünïcödé 字 🙂", "'''", "=1+1",
]


def pipelines(seed: int, how_many: int, *, typed: bool = True, change: float = 0.4) -> Iterator[Pipeline]:
    rng = random.Random(seed)
    for _ in range(how_many):
        yield one(rng, typed, change)


def one(rng: random.Random, typed: bool = True, change: float = 0.4) -> Pipeline:
    body: Dict[str, Any] = {}
    for setting in SETTINGS:
        if setting["kind"] != "part" and rng.random() < change and (typed or setting["id"] not in TYPED):
            *path, name = setting["id"].split(".")
            holds = body
            for part in path:
                holds = holds.setdefault(part, {})
            holds[name] = _value(rng, setting)
    cutting = body.get("cutting", {})
    size = cutting.get("size", 500)
    if "overlap" in cutting or size < 200:
        cutting["overlap"] = min(cutting["overlap"], size // 2)
    if "large" in cutting:  # it has to be larger than what is in it
        cutting["large"]["size"] = rng.randint(max(1000, size + 1), 3000)
    return Pipeline.model_validate(body)


def _value(rng: random.Random, setting: Dict[str, Any]) -> Any:
    kind = setting["kind"]
    if setting.get("can_be_off") and rng.random() < 0.3:
        return None
    if kind == "switch":
        return rng.random() < 0.5
    if kind == "whole":
        return rng.randint(setting.get("least", 1), setting.get("most", 2_000_000_000))
    if kind == "number":
        return round(rng.uniform(setting.get("least", -5), setting.get("most", 5)), 3)
    if kind == "choice":
        return rng.choice(setting["choices"])
    if kind == "list":
        some = setting.get("choices") or ["pdf", "markdown", "text", *TEXTS]
        return rng.sample(some, rng.randint(0, min(3, len(some))))
    if kind == "pairs":
        return {rng.choice(TEXTS): rng.choice(TEXTS) for _ in range(rng.randint(0, 3))}
    if setting["id"] == "vectors.model":
        return rng.choice(["all-MiniLM-L6-v2", "bge-small-en-v1.5", "intfloat/e5-small", TEXTS[3]])
    return rng.choice(TEXTS)[: setting.get("longest", 500)]
