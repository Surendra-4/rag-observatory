"""A reply of the chat model in a fixed form: how it is asked for, and how it is read.

``src/pipelines/export`` takes this file along with an exported pipeline, so it needs nothing of the server.
"""

from __future__ import annotations

import json
import math
import re
from typing import Any, Dict, Mapping, Optional


def in_a_form(rules: str, form: Mapping[str, Any]) -> str:
    """``rules`` with the JSON schema that the reply has to fit. A provider that can hold a reply to it is told it besides."""
    return f"{rules}\n\nReply with JSON alone, and nothing before or after it. It has to fit this schema:\n{json.dumps(form)}"


_KINDS: Dict[str, Any] = {
    "object": dict, "array": list, "string": str, "integer": int, "number": (int, float), "boolean": bool, "null": type(None),
}
_FENCED = re.compile(r"\s*```(?:json)?\s*\n(.*?)\n\s*```\s*", re.S)


def fits(value: Any, form: Mapping[str, Any]) -> bool:
    """Whether ``value`` fits a JSON schema, as far as the forms here use one: type, enum, anyOf, the fields of an object
    and the items of a list, and how many or how much there may be."""
    if "enum" in form and value not in form["enum"]:
        return False
    if "anyOf" in form and not any(fits(value, one) for one in form["anyOf"]):
        return False
    kinds = [form["type"]] if isinstance(form.get("type"), str) else form.get("type", ())
    if kinds and not any(isinstance(value, _KINDS[kind]) and (kind == "boolean" or not isinstance(value, bool)) for kind in kinds):
        return False
    if isinstance(value, dict):
        fields = form.get("properties", {})
        if not set(form.get("required", ())) <= set(value) or (form.get("additionalProperties") is False and not set(value) <= set(fields)):
            return False
        return all(fits(value[name], fields[name]) for name in fields if name in value)
    if isinstance(value, list):
        return form.get("minItems", 0) <= len(value) <= form.get("maxItems", math.inf) and all(fits(item, form.get("items", {})) for item in value)
    if isinstance(value, (int, float)):
        return bool(form.get("minimum", -math.inf) <= value <= form.get("maximum", math.inf))
    return True


def read_as(form: Mapping[str, Any], said: str) -> Optional[Dict[str, Any]]:
    """What the chat model wrote, if it is JSON of this form and nothing else. A frame of Markdown around it is no harm."""
    fenced = _FENCED.fullmatch(said)
    try:
        value = json.loads(fenced.group(1) if fenced else said)
    except (ValueError, RecursionError):
        return None
    return value if isinstance(value, dict) and fits(value, form) else None
