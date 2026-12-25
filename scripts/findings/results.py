"""The results file of an experiment: what the post about it quotes and draws.

``write`` puts one where the pages read it, ``frontend/src/content/findings/<slug>.json``, once ``problems`` finds
nothing wrong with it. The shape is that of ``Results`` in ``frontend/src/lib/findings/types.ts``.
"""

from __future__ import annotations

import json
import math
import os
import re
import subprocess
from datetime import date
from pathlib import Path
from typing import Any, Dict, Iterable, Iterator, List, Optional, Sequence, Tuple

from scripts.findings.data import ROOT, DataSet
from scripts.findings.harness import AT, DRAWS, SEED, others_at_most, seconds_of_work

CONTENT = ROOT / "frontend" / "src" / "content" / "findings"
UNITS = ("share", "ms", "s", "count", "bytes", "chars", "times", "plain")  # as ``Unit`` in types.ts
MOST_LINES, LONGEST_NAME = 5, 24  # of one chart
TIMES = ("ms", "s")  # what differs from run to run, by its unit, and among the facts by how the name ends
TIMED_FACTS = ("_ms", "_seconds", "_times_as_long", "_timed")
RECALLS = [(f"recall_at_{k}", f"In the first {k}" if k > 1 else "In first place", "share") for k in AT]  # columns of a table

Kinds = Tuple[type, ...]
NUMBER: Kinds = (int, float)
TEXT: Kinds = (str,)


def axis(label: str, unit: str, log: bool = False) -> Dict[str, Any]:
    return {"label": label, "unit": unit, **({"log": True} if log else {})}


def line(name: str, points: Iterable[Tuple[float, float]], term: Optional[str] = None, usual: bool = False) -> Dict[str, Any]:
    """``usual``: where the lines are values of a setting, this is the one the product starts with."""
    return {
        "name": name, **({"term": term} if term else {}), **({"usual": True} if usual else {}),
        "points": [{"x": x, "y": y} for x, y in points],
    }


def sweep(
    title: str, x: Dict[str, Any], y: Dict[str, Any], lines: List[Dict[str, Any]], usual: Optional[float] = None,
) -> Dict[str, Any]:
    return {"title": title, "x": x, "y": y, "series": lines, **({} if usual is None else {"usual": usual})}


def table(title: str, columns: Sequence[Tuple[str, str, str]], rows: List[Dict[str, Any]]) -> Dict[str, Any]:
    """``columns`` are the key, the label and the unit of each. A row can hold more than they show."""
    return {"title": title, "columns": [dict(zip(("key", "label", "unit"), column)) for column in columns], "rows": rows}


def made(script: str, data: Sequence[DataSet], second_reading: bool = False, **settings: Any) -> Dict[str, Any]:
    """What made the numbers. ``settings`` are those that the experiment itself held fixed."""
    models = {"embedding": "sentence-transformers/all-MiniLM-L6-v2 on ONNX Runtime (reads the first 256 tokens of a passage)"}
    if second_reading:
        models["second reading"] = "cross-encoder/ms-marco-MiniLM-L6-v2 on ONNX Runtime, with 8-bit weights"
    return {
        "script": f"scripts/findings/{script}.py",
        "on": date.today().isoformat(),
        "commit": _commit(),
        "seconds": round(seconds_of_work()),
        "data": [one.about for one in data],
        "models": models,
        "settings": {
            "vector search": "exact scan",
            "word search": "BM25 (lucene, k1 1.5, b 0.75), English stemmer and stop words",
            **settings,
            "draws for an interval": DRAWS,
            "seed": SEED,
        },
        "machine": machine(),
    }


def timed(how: Dict[str, Any]) -> Dict[str, Any]:
    """The settings that say how times were measured, for a results file that has some."""
    return {**how, "processors other work kept busy while timed, at most": others_at_most()}


def _commit() -> str:
    if (ROOT / ".git").exists():
        head, changed = (
            subprocess.run(["git", "-C", str(ROOT), *command], capture_output=True, text=True)
            for command in (["rev-parse", "HEAD"], ["status", "--porcelain", "--", "src", "scripts/findings"])
        )
        if head.returncode == changed.returncode == 0 and not changed.stdout.strip():
            return head.stdout.strip()
    return f"uncommitted, {date.today().isoformat()}"


def machine() -> str:
    info = Path("/proc/cpuinfo")
    model = re.search(r"model name\s*:\s*(.+)", info.read_text()) if info.exists() else None
    memory = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / 2**30
    processors = f"{os.cpu_count()} virtual processors" + (f" ({model.group(1)})" if model else "")
    return f"{processors}, {memory:.0f} GB of memory, no graphics card"


def write(slug: str, results: Dict[str, Any]) -> None:
    """Write ``results``, and say whether the numbers are those of the file that was there."""
    wrong = list(problems(results))
    if wrong:
        raise SystemExit("\n".join(wrong))
    path = CONTENT / f"{slug}.json"
    before = json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(results, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"{path.name}: {path.stat().st_size:,} bytes, {len(results['facts'])} facts, {results['made']['seconds']} s")
    if before is not None:
        same = without_times(before) == without_times(json.loads(path.read_text(encoding="utf-8")))
        print(f"{'the same numbers as' if same else 'OTHER numbers than'} in the file that was there")


def without_times(results: Dict[str, Any]) -> Dict[str, Any]:
    """The results without what the clock measured and without when and where they were made: the rest is the same
    in every run."""
    return {
        "made": {
            **{key: results["made"][key] for key in ("script", "data", "models")},
            "settings": {name: value for name, value in results["made"]["settings"].items() if "timed" not in name},
        },
        "facts": {name: value for name, value in results["facts"].items() if not name.endswith(TIMED_FACTS)},
        "sweeps": {name: s for name, s in results["sweeps"].items() if not {s["x"]["unit"], s["y"]["unit"]} & {*TIMES}},
        "bars": {name: b for name, b in results["bars"].items() if b["y"]["unit"] not in TIMES},
        "tables": {name: _untimed_rows(t) for name, t in results["tables"].items()},
    }


def _untimed_rows(one: Dict[str, Any]) -> List[Dict[str, Any]]:
    timed = {column["key"] for column in one["columns"] if column["unit"] in TIMES}
    return [{key: value for key, value in row.items() if key not in timed} for row in one["rows"]]


def problems(results: Dict[str, Any]) -> Iterator[str]:
    """Where ``results`` is not what types.ts asks for, nor what the pages ask on top of it: five lines in a chart at
    most, short names, shares between 0 and 1, the same keys in every row of a table, and no nulls."""
    parts = ("made", "facts", "sweeps", "bars", "tables")
    yield from _shape("results", results, dict.fromkeys(parts, (dict,)))
    yield from _made_right(results["made"])
    yield from _each("facts", results["facts"], (*NUMBER, *TEXT))
    for name, one in results["sweeps"].items():
        at = f"sweeps.{name}"
        yield from _shape(at, one, {"title": TEXT, "x": (dict,), "y": (dict,), "series": (list,), "usual?": NUMBER})
        yield from _axis_right(f"{at}.x", one["x"])
        yield from _axis_right(f"{at}.y", one["y"])
        if not 1 <= len(one["series"]) <= MOST_LINES:
            yield f"{at}: {len(one['series'])} lines"
        for drawn in one["series"]:
            yield from _shape(f"{at}.series", drawn, {"name": TEXT, "term?": TEXT, "usual?": (bool,), "points": (list,)})
            yield from _name_right(f"{at}.series", drawn["name"])
            for point in drawn["points"]:
                yield from _shape(f"{at}.{drawn['name']}", point, {"x": NUMBER, "y": NUMBER})
                yield from _fits(f"{at}.{drawn['name']}", point["y"], one["y"]["unit"])
    for name, one in results["bars"].items():
        at = f"bars.{name}"
        yield from _shape(at, one, {"title": TEXT, "y": (dict,), "bars": (list,)})
        yield from _axis_right(f"{at}.y", one["y"])
        for bar in one["bars"]:
            yield from _shape(f"{at}.bars", bar, {"name": TEXT, "term?": TEXT, "value": NUMBER})
            yield from _name_right(f"{at}.bars", bar["name"])
            yield from _fits(f"{at}.{bar['name']}", bar["value"], one["y"]["unit"])
    for name, one in results["tables"].items():
        at = f"tables.{name}"
        yield from _shape(at, one, {"title": TEXT, "columns": (list,), "rows": (list,)})
        for column in one["columns"]:
            yield from _shape(f"{at}.columns", column, {"key": TEXT, "label": TEXT, "unit": TEXT})
            if column["unit"] not in (*UNITS, "text"):
                yield f"{at}.{column['key']}: no unit {column['unit']!r}"
        in_all = set.intersection(*map(set, one["rows"])) if one["rows"] else set()
        for number, row in enumerate(one["rows"]):
            keys = {*(column["key"] for column in one["columns"]), *in_all}
            yield from _shape(f"{at}[{number}]", row, dict.fromkeys(sorted(keys), (*NUMBER, *TEXT)))
            for column in one["columns"]:
                yield from _fits(f"{at}[{number}].{column['key']}", row.get(column["key"]), column["unit"])


def _made_right(one: Dict[str, Any]) -> Iterator[str]:
    yield from _shape("made", one, {
        "script": TEXT, "on": TEXT, "commit": TEXT, "seconds": NUMBER, "data": (list,), "models": (dict,),
        "settings": (dict,), "machine": TEXT,
    })
    if not (ROOT / one["script"]).is_file():
        yield f"made.script: there is no {one['script']}"
    if not re.fullmatch(r"\d{4}-\d\d-\d\d", one["on"]):
        yield f"made.on: {one['on']!r} is no day"
    for source in one["data"]:
        yield from _shape("made.data", source, dict.fromkeys(("name", "what", "license", "source", "version?"), TEXT))
    yield from _each("made.models", one["models"], TEXT)
    yield from _each("made.settings", one["settings"], (*NUMBER, *TEXT, bool))


def _shape(at: str, value: Dict[str, Any], keys: Dict[str, Kinds]) -> Iterator[str]:
    """Which keys are missing, unknown, or hold something of the wrong kind. One that may be missing ends in "?"."""
    known = {key.rstrip("?"): kinds for key, kinds in keys.items()}
    for key in keys:
        if not key.endswith("?") and key not in value:
            yield f"{at}: no {key}"
    for key, one in value.items():
        if key in known:
            yield from _kind(f"{at}.{key}", one, known[key])
        else:
            yield f"{at}: unknown key {key}"


def _each(at: str, values: Dict[str, Any], kinds: Kinds) -> Iterator[str]:
    for key, one in values.items():
        yield from _kind(f"{at}.{key}", one, kinds)


def _kind(at: str, value: Any, kinds: Kinds) -> Iterator[str]:
    # ``True`` counts as an int for isinstance.
    if not isinstance(value, kinds) or (isinstance(value, bool) and bool not in kinds):
        yield f"{at}: {value!r} is of the wrong kind"
    elif isinstance(value, float) and not math.isfinite(value):
        yield f"{at}: {value!r} is no number"


def _axis_right(at: str, one: Dict[str, Any]) -> Iterator[str]:
    yield from _shape(at, one, {"label": TEXT, "unit": TEXT, "log?": (bool,)})
    if one["unit"] not in UNITS:
        yield f"{at}: no unit {one['unit']!r}"


def _name_right(at: str, name: str) -> Iterator[str]:
    if len(name) > LONGEST_NAME:
        yield f"{at}: {name!r} is too long for a name"


def _fits(at: str, value: Any, unit: str) -> Iterator[str]:
    if unit == "share" and isinstance(value, NUMBER) and not 0 <= value <= 1:
        yield f"{at}: {value} is no share"
