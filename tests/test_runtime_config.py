"""Tests for the RuntimeConfigStore."""

from __future__ import annotations

import json
from typing import Any, Dict, List, Tuple

import pytest

from src.config import ENGLISH_RERANKER_MODEL, Settings
from src.providers import SecretStore
from src.runtime_config import (
    LiveQuerySettings,
    RuntimeConfigError,
    RuntimeConfigStore,
    _deep_merge,
)


@pytest.fixture(autouse=True)
def keys(monkeypatch, temp_dir):
    """A provider that is chosen has its key read: from here, not from the project's own ``var`` folder."""
    monkeypatch.setattr("src.providers.secrets._STORE", SecretStore(path=temp_dir / "secrets.json"))


@pytest.fixture
def base_settings():
    return Settings()


@pytest.fixture
def store(base_settings, temp_dir):
    return RuntimeConfigStore(settings=base_settings, path=temp_dir / "runtime_config.json")


# --------------------------------------------------------------------------- #
# Hydration from Settings
# --------------------------------------------------------------------------- #


def test_live_settings_hydrate_from_settings(base_settings):
    live = LiveQuerySettings.from_settings(base_settings)
    assert live.chat.provider == "ollama"
    assert live.chat.model == base_settings.llm.model
    assert live.reranker_enabled is False  # English baseline
    assert live.expansion_enabled is False
    assert live.retrieval_rrf_k == base_settings.retrieval.rrf_k


def test_initial_store_state_matches_settings(store, base_settings):
    assert store.live.chat.model == base_settings.llm.model


# --------------------------------------------------------------------------- #
# Roundtrips
# --------------------------------------------------------------------------- #


def test_live_roundtrip(base_settings):
    live = LiveQuerySettings.from_settings(base_settings)
    live.reranker_enabled = True
    live.expansion_strategies = ["multi_query", "hyde"]
    d = live.to_dict()
    rebuilt = LiveQuerySettings.from_dict(d)
    assert rebuilt == live


# --------------------------------------------------------------------------- #
# Snapshot views are immutable from the outside
# --------------------------------------------------------------------------- #


def test_live_view_is_a_copy(store):
    live = store.live
    live.reranker_enabled = True  # mutate the copy
    assert store.live.reranker_enabled is False  # store is unaffected


# --------------------------------------------------------------------------- #
# update_live
# --------------------------------------------------------------------------- #


def test_update_live_partial_patch(store):
    new = store.update_live({"reranker_enabled": True, "retrieval_rrf_k": 90})
    assert new.reranker_enabled is True
    assert new.retrieval_rrf_k == 90
    # Untouched fields unchanged.
    assert new.chat.provider == "ollama"
    # Persisted.
    assert json.loads(store.path.read_text())["live"]["retrieval_rrf_k"] == 90


def test_update_live_chat_provider_validation(store):
    with pytest.raises(RuntimeConfigError) as ei:
        store.update_live({"chat": {"provider": "no-such-provider"}})
    assert ei.value.field == "chat.provider"


def test_update_live_bad_expansion_strategy(store):
    with pytest.raises(RuntimeConfigError) as ei:
        store.update_live({"expansion_strategies": ["multi_query", "telepathy"]})
    assert ei.value.field == "expansion_strategies"


# Values of every kind, sent to every setting, and what each setting takes: in the words of its
# refusal, and which of these values.
ODD: List[Any] = [
    None, True, False, 0, 1, -1, 2.5, 10**9, float("nan"), "", " ", "3", "no", "abc", "a\x00b", "\ud800", "ftp://a.example",
    "http://a.example", [], ["hyde"], ["hyde", "hyde"], ["hyde", ["multi_query"]], ["telepathy"], {},
]
NAMES = ["3", "no", "abc", "ftp://a.example", "http://a.example"]
TAKES: Dict[str, Tuple[str, List[Any]]] = {
    "chat": ("an object that holds the settings to change", [{}]),
    "chat.provider": ("one of ollama, anthropic, gemini, groq, openai, openrouter", []),
    "chat.model": ("the name of a model", NAMES),
    "chat.base_url": (
        "an address that starts with http:// or https://, or null for the provider's own", [None, "", "http://a.example"],
    ),
    "chat.request_timeout_s": ("a whole number from 1 to 3600", [1]),
    "reranker_enabled": ("true or false", [True, False]),
    "reranker": ("an object that holds the settings to change", [{}]),
    "reranker.model": ("the name of a model", NAMES),
    "reranker.device": ("the name of a device, such as cpu or cuda, or null to have it chosen", [None, *NAMES]),
    "expansion_enabled": ("true or false", [True, False]),
    "expansion_strategies": ("a list that holds multi_query, hyde or both", [["hyde"]]),
    "expansion_multi_query_count": ("a whole number from 1 to 10", [1]),
    "expansion_hyde_count": ("a whole number from 1 to 5", [1]),
    "retrieval_candidates_per_modality": ("a whole number from 1 to 200", [1]),
    "retrieval_rrf_k": ("a whole number from 1 to 1000", [1]),
}


def _patch(name: str, value: Any) -> Dict[str, Any]:
    group, _, own = name.rpartition(".")
    return {group: {own: value}} if group else {name: value}


@pytest.mark.parametrize("name", TAKES)
def test_a_setting_refuses_a_value_it_cannot_use_and_says_what_it_takes(store, name):
    words, taken = TAKES[name]
    for value in ODD:
        before = store.live
        if repr(value) in map(repr, taken):  # by how it is written, as ``True`` equals 1
            store.update_live(_patch(name, value))
            continue
        with pytest.raises(RuntimeConfigError) as ei:
            store.update_live(_patch(name, value))
        assert (ei.value.field, str(ei.value)) == (name, f"{name} must be {words}."), repr(value)
        assert store.live == before


def test_every_setting_there_is_is_checked(store):
    live = store.live.to_dict()
    assert set(TAKES) == {*live, *(f"{group}.{name}" for group in ("chat", "reranker") for name in live[group])}


@pytest.mark.parametrize("name, most", [
    ("chat.request_timeout_s", 3600), ("expansion_multi_query_count", 10), ("expansion_hyde_count", 5),
    ("retrieval_candidates_per_modality", 200), ("retrieval_rrf_k", 1000),
])
def test_a_number_goes_up_to_its_bound_and_no_further(store, name, most):
    with pytest.raises(RuntimeConfigError, match=f"{name} must be a whole number from 1 to {most}"):
        store.update_live(_patch(name, most + 1))
    live = store.update_live(_patch(name, most)).to_dict()
    assert (live["chat"] if "." in name else live)[name.rpartition(".")[2]] == most


def test_a_setting_that_was_not_sent_is_not_checked(temp_dir):
    """What the environment says is up to whoever runs the server."""
    settings = Settings(llm={"request_timeout_s": 7200}, retrieval={"candidates_per_modality": 500})
    store = RuntimeConfigStore(settings, path=temp_dir / "rc.json")
    live = store.update_live({"chat": {"model": "llama3.2:1b"}, "retrieval_rrf_k": 42})
    assert (live.chat.request_timeout_s, live.retrieval_candidates_per_modality, live.retrieval_rrf_k) == (7200, 500, 42)


@pytest.mark.parametrize("name, patch", [
    ("retrieval_k_default", {"retrieval_k_default": 7}),
    ("chat.max_tokens", {"chat": {"max_tokens": 256}}),
    ("chat.temperature", {"chat": {"temperature": 0.2}}),
    ("chat.model", {"chat.model": "llama3.2:1b"}),  # a setting of its group, not beside it
    ("reranker.top_n", {"reranker": {"top_n": 7}}),
    ("reranker.enabled", {"reranker_enabled": True, "reranker": {"enabled": True}}),
])
def test_a_setting_that_nothing_read_is_refused_by_name(store, name, patch):
    with pytest.raises(RuntimeConfigError) as ei:
        store.update_live(patch)
    assert ei.value.field == name
    assert store.live.reranker_enabled is False and not store.path.exists()  # nothing of the patch was taken


def test_update_live_switches_to_online_provider(store):
    new = store.update_live({"chat": {"provider": "openai", "model": "gpt-4o-mini"}})
    assert new.chat.provider == "openai"
    assert new.chat.model == "gpt-4o-mini"


def test_another_provider_does_not_take_the_last_ones_model_along(temp_dir):
    """Its model was kept, which the new provider does not have, so every question failed."""
    settings = Settings()
    settings.llm.model = "llama3.2:1b"
    store = RuntimeConfigStore(settings=settings, path=temp_dir / "runtime_config.json")
    store.update_live({"chat": {"model": "tinyllama"}})
    with pytest.raises(RuntimeConfigError, match="another chat.provider needs a chat.model with it") as ei:
        store.update_live({"chat": {"provider": "groq"}})
    assert ei.value.field == "chat.model"
    assert (store.live.chat.provider, store.live.chat.model) == ("ollama", "tinyllama")  # nothing was changed

    store.update_live({"chat": {"provider": "groq", "model": "openai/gpt-oss-120b"}})
    assert store.update_live({"chat": {"provider": "groq"}}).chat.model == "openai/gpt-oss-120b"
    # Back to the local one without a model: the model whoever runs the server chose for it.
    local = store.update_live({"chat": {"provider": "ollama"}}).chat
    assert (local.provider, local.model) == ("ollama", "llama3.2:1b")


# --------------------------------------------------------------------------- #
# The onnx engine has one reranker, the one it ships with
# --------------------------------------------------------------------------- #


@pytest.fixture
def onnx_settings(monkeypatch, temp_dir):
    """The reranker is there until a test takes it away."""
    monkeypatch.setattr("src.reranker.PROJECT_ROOT", temp_dir)
    model = temp_dir / "models" / "reranker" / "model.onnx"
    model.parent.mkdir(parents=True)
    model.touch()
    return Settings(embedder={"engine": "onnx"}, reranker={"model_name": "some/other-reranker"})


def test_a_choice_of_reranker_that_cannot_be_kept_is_refused(onnx_settings, temp_dir):
    path = temp_dir / "rc.json"
    store = RuntimeConfigStore(onnx_settings, path=path)
    assert store.live.reranker.model == ENGLISH_RERANKER_MODEL  # the one that reads, whatever the environment says
    for choice in ({"model": "BAAI/bge-reranker-v2-m3"}, {"device": "cuda"}):
        with pytest.raises(RuntimeConfigError, match=ENGLISH_RERANKER_MODEL) as ei:
            store.update_live({"reranker": choice})
        assert ei.value.field == "reranker"

    # One saved while the server ran another engine is not kept either, and stops nothing.
    path.write_text(json.dumps({"version": 1, "live": {"reranker": {"model": "BAAI/bge-reranker-v2-m3"}, "retrieval_rrf_k": 77}}))
    store = RuntimeConfigStore(onnx_settings, path=path)
    assert (store.live.reranker.model, store.live.retrieval_rrf_k) == (ENGLISH_RERANKER_MODEL, 77)
    assert store.update_live({"retrieval_rrf_k": 78}).retrieval_rrf_k == 78


def test_the_second_reading_cannot_be_switched_on_without_its_model(onnx_settings, temp_dir):
    path = temp_dir / "rc.json"
    assert RuntimeConfigStore(onnx_settings, path=path).update_live({"reranker_enabled": True}).reranker_enabled

    (temp_dir / "models" / "reranker" / "model.onnx").unlink()
    # It is on already: that stands, and says nothing against the other settings.
    store = RuntimeConfigStore(onnx_settings, path=path)
    assert store.update_live({"reranker_enabled": True, "retrieval_rrf_k": 42}).retrieval_rrf_k == 42
    assert store.update_live({"reranker_enabled": False}).reranker_enabled is False
    with pytest.raises(RuntimeConfigError, match="not installed on this server") as ei:
        store.update_live({"reranker_enabled": True})
    assert ei.value.field == "reranker_enabled"
    assert store.live.reranker_enabled is False


# --------------------------------------------------------------------------- #
# Persistence
# --------------------------------------------------------------------------- #

# As a server saved it while it still took settings that nothing read.
SAVED_BEFORE = {
    "chat": {
        "provider": "groq", "model": "openai/gpt-oss-120b", "base_url": None, "max_tokens": 512, "temperature": 0.7,
        "request_timeout_s": 90,
    },
    "reranker_enabled": True,
    "reranker": {"provider": "cross_encoder", "model": "some/reranker", "enabled": False, "top_n": 3, "device": "cpu"},
    "expansion_enabled": True, "expansion_strategies": ["hyde"], "expansion_multi_query_count": 4, "expansion_hyde_count": 2,
    "retrieval_k_default": 5, "retrieval_candidates_per_modality": 25, "retrieval_rrf_k": 42,
}


def test_saved_settings_that_are_gone_are_ignored_without_an_error(base_settings, temp_dir, caplog):
    path = temp_dir / "rc.json"
    path.write_text(json.dumps({"version": 1, "live": SAVED_BEFORE}), encoding="utf-8")
    store = RuntimeConfigStore(base_settings, path=path)
    assert store.live.to_dict() == {
        "chat": {"provider": "groq", "model": "openai/gpt-oss-120b", "base_url": None, "request_timeout_s": 90},
        "reranker_enabled": True,
        "reranker": {"model": "some/reranker", "device": "cpu"},
        "expansion_enabled": True, "expansion_strategies": ["hyde"], "expansion_multi_query_count": 4, "expansion_hyde_count": 2,
        "retrieval_candidates_per_modality": 25, "retrieval_rrf_k": 42,
    }
    assert caplog.text == ""
    assert json.loads(json.dumps(store.update_live({"retrieval_rrf_k": 43}).to_dict())) == json.loads(path.read_text())["live"]


def test_a_saved_count_that_cannot_be_used_leaves_the_others_alone(base_settings, temp_dir):
    """Counts were saved unchecked while they had no effect. The chat model must not go with one."""
    path = temp_dir / "rc.json"
    saved = {**SAVED_BEFORE, "expansion_multi_query_count": 0, "expansion_hyde_count": 50}
    path.write_text(json.dumps({"version": 1, "live": saved}), encoding="utf-8")
    live = RuntimeConfigStore(base_settings, path=path).live
    assert (live.expansion_multi_query_count, live.expansion_hyde_count) == (3, 1)
    assert (live.chat.provider, live.retrieval_rrf_k) == ("groq", 42)


def test_a_value_saved_before_it_was_checked_leaves_the_others_alone(base_settings, temp_dir, caplog):
    path = temp_dir / "rc.json"

    def started_with(**wrong: Any) -> Dict[str, Any]:
        path.write_text(json.dumps({"version": 1, "live": {**SAVED_BEFORE, **wrong}}), encoding="utf-8")
        return RuntimeConfigStore(base_settings, path=path).live.to_dict()

    as_saved, boot = started_with(), LiveQuerySettings.from_settings(base_settings).to_dict()
    assert started_with(reranker_enabled="no") == {**as_saved, "reranker_enabled": False}
    assert "reranker_enabled must be true or false" in caplog.text  # so whoever runs the server can see why it is off
    assert started_with(retrieval_rrf_k="abc", expansion_strategies="hyde") == {
        **as_saved, "retrieval_rrf_k": 60, "expansion_strategies": ["multi_query"],
    }

    chat = SAVED_BEFORE["chat"]
    assert started_with(chat={**chat, "request_timeout_s": "90"}) == {**as_saved, "chat": {**as_saved["chat"], "request_timeout_s": 120}}
    # A provider, its model and its address belong together: a key must not go to the address of another provider.
    for wrong in ({"provider": "gone"}, {"model": ""}, {"base_url": 5}):
        assert started_with(chat={**chat, **wrong}) == {**as_saved, "chat": boot["chat"]}


def test_persistence_across_instances(base_settings, temp_dir):
    path = temp_dir / "rc.json"
    s1 = RuntimeConfigStore(base_settings, path=path)
    s1.update_live({"chat": {"provider": "anthropic", "model": "claude-3-5-haiku-latest"}})

    s2 = RuntimeConfigStore(base_settings, path=path)
    assert s2.live.chat.provider == "anthropic"
    assert s2.live.chat.model == "claude-3-5-haiku-latest"


def test_file_from_older_version_with_extra_keys_loads(base_settings, temp_dir):
    path = temp_dir / "rc.json"
    path.write_text(json.dumps({
        "version": 1, "live": {"retrieval_rrf_k": 77}, "staged_index": {"chunk_size": 9}, "active_index": {},
    }), encoding="utf-8")
    assert RuntimeConfigStore(base_settings, path=path).live.retrieval_rrf_k == 77


def test_corrupt_file_falls_back_to_defaults(base_settings, temp_dir):
    path = temp_dir / "rc.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("{not valid json", encoding="utf-8")
    s = RuntimeConfigStore(base_settings, path=path)
    assert s.live.chat.provider == "ollama"  # boot default


def test_version_mismatch_uses_defaults(base_settings, temp_dir):
    path = temp_dir / "rc.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({
        "version": 9999, "live": {},
    }), encoding="utf-8")
    s = RuntimeConfigStore(base_settings, path=path)
    assert s.live.chat.provider == "ollama"


# --------------------------------------------------------------------------- #
# Snapshot + helper
# --------------------------------------------------------------------------- #


def test_snapshot_serializes_full_state(store):
    snap = store.snapshot()
    assert snap["version"] == 1
    assert snap["live"] == store.live.to_dict()


def test_deep_merge():
    assert _deep_merge({"a": 1}, {"b": 2}) == {"a": 1, "b": 2}
    assert _deep_merge({"a": {"x": 1, "y": 2}}, {"a": {"y": 9, "z": 3}}) == {
        "a": {"x": 1, "y": 9, "z": 3},
    }
    # Non-dict value at depth replaces, never merges into a dict shape.
    assert _deep_merge({"a": {"x": 1}}, {"a": 5}) == {"a": 5}
