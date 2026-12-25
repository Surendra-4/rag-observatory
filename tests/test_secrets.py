"""Tests for the backend-only SecretStore."""

from __future__ import annotations

import json
import os
import stat
import sys

import pytest

from src.providers.secrets import SecretStore, redact_secret


@pytest.fixture
def store(temp_dir):
    return SecretStore(path=temp_dir / "secrets.json", key_path=temp_dir / "secret.key")


# --------------------------------------------------------------------------- #
# Redaction
# --------------------------------------------------------------------------- #


def test_redact_masks_body():
    assert redact_secret(None) == "<unset>"
    assert redact_secret("") == "<unset>"
    assert redact_secret("abcd") == "****"
    assert redact_secret("sk-1234567890") == "****7890"


# --------------------------------------------------------------------------- #
# CRUD roundtrip
# --------------------------------------------------------------------------- #


def test_set_get_has_delete(store):
    assert store.get_secret("openai") is None
    assert store.get_secret("openai") is None

    store.set_secret("openai", "sk-abc12345")
    assert store.get_secret("openai") is not None
    assert store.get_secret("openai") == "sk-abc12345"

    assert store.delete_secret("openai") is True
    assert store.get_secret("openai") is None
    assert store.delete_secret("openai") is False  # already gone


def test_set_rejects_empty(store):
    with pytest.raises(ValueError):
        store.set_secret("openai", "")
    with pytest.raises(ValueError):
        store.set_secret("", "x")


def test_describe_never_leaks_raw_value(store):
    store.set_secret("anthropic", "sk-ant-supersecret")
    desc = store.describe()
    assert desc["anthropic"]["configured"] is True
    assert desc["anthropic"]["hint"] == "****cret"
    # The raw value must not appear anywhere in the describe() output.
    assert "supersecret" not in json.dumps(desc)


# --------------------------------------------------------------------------- #
# Persistence + at-rest protection
# --------------------------------------------------------------------------- #


def test_persistence_across_instances(temp_dir):
    p = temp_dir / "secrets.json"
    k = temp_dir / "secret.key"
    s1 = SecretStore(path=p, key_path=k)
    s1.set_secret("groq", "gsk-persist-me")

    s2 = SecretStore(path=p, key_path=k)
    assert s2.get_secret("groq") == "gsk-persist-me"


def test_value_not_plaintext_on_disk(store):
    store.set_secret("openai", "sk-PLAINTEXTLEAK")
    raw = store.path.read_text(encoding="utf-8")
    assert "sk-PLAINTEXTLEAK" not in raw
    # cryptography is installed in this env → store must be encrypted.
    assert store.encrypted is True
    payload = json.loads(raw)
    assert payload["encrypted"] is True
    assert payload["version"] == 1


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX file modes only")
def test_file_perms_are_owner_only(store):
    store.set_secret("openai", "sk-perms")
    mode = stat.S_IMODE(os.stat(store.path).st_mode)
    assert mode == 0o600


def test_env_key_used_when_present(temp_dir, monkeypatch):
    from cryptography.fernet import Fernet

    key = Fernet.generate_key().decode("ascii")
    monkeypatch.setenv("RAG_SECRET_KEY", key)
    # No keyfile should be created when env key is supplied.
    p = temp_dir / "secrets.json"
    kf = temp_dir / "secret.key"
    s = SecretStore(path=p, key_path=kf)
    s.set_secret("openai", "sk-env")
    assert s.encrypted is True
    assert not kf.exists()
    # A second store reading the same env key decrypts successfully.
    s2 = SecretStore(path=p, key_path=kf)
    assert s2.get_secret("openai") == "sk-env"


def test_a_key_saved_with_the_key_file_is_read_once_there_is_a_secret_key(temp_dir, monkeypatch):
    """``python -m src.api`` did not read ``RAG_SECRET_KEY`` in ``.env`` before, and saved keys with the file."""
    from cryptography.fernet import Fernet

    path, file = temp_dir / "secrets.json", temp_dir / "secret.key"

    def stored() -> dict:
        return json.loads(path.read_text(encoding="utf-8"))["secrets"]

    SecretStore(path=path, key_path=file).set_secret("groq", "gsk-before")
    before, made = stored(), file.read_bytes()

    ours = Fernet.generate_key()
    monkeypatch.setenv("RAG_SECRET_KEY", ours.decode())
    s = SecretStore(path=path, key_path=file)
    assert s.get_secret("groq") == "gsk-before" and "unreadable" not in s.describe()["groq"]
    assert stored() == before and file.read_bytes() == made  # reading changes nothing

    # What is saved from now on is encrypted with the key that is configured.
    s.set_secret("openai", "sk-after")
    assert Fernet(ours).decrypt(stored()["openai"].encode()) == b"sk-after"
    assert {p: SecretStore(path=path, key_path=file).get_secret(p) for p in ("groq", "openai")} == {
        "groq": "gsk-before", "openai": "sk-after",
    }


@pytest.mark.parametrize("damaged", [False, True])
def test_a_key_that_opens_with_neither_stays_as_it_is_stored(temp_dir, monkeypatch, damaged):
    from cryptography.fernet import Fernet

    path, file = temp_dir / "secrets.json", temp_dir / "secret.key"
    theirs = Fernet(Fernet.generate_key()).encrypt(b"gsk-theirs").decode()
    path.write_text(json.dumps({"version": 1, "encrypted": True, "secrets": {"groq": theirs}}), encoding="utf-8")
    file.write_bytes(b"not a key" if damaged else Fernet.generate_key())
    monkeypatch.setenv("RAG_SECRET_KEY", Fernet.generate_key().decode())
    s = SecretStore(path=path, key_path=file)
    assert s.get_secret("groq") is None and s.describe()["groq"] == {"configured": False, "unreadable": True}
    s.set_secret("openai", "sk-after")
    assert json.loads(path.read_text(encoding="utf-8"))["secrets"]["groq"] == theirs


def test_corrupt_entry_is_dropped_not_fatal(temp_dir):
    p = temp_dir / "secrets.json"
    p.write_text(json.dumps({
        "version": 1, "encrypted": True,
        "secrets": {"openai": "not-valid-fernet-token"},
    }), encoding="utf-8")
    # Should load without raising; the bad entry is simply absent.
    s = SecretStore(path=p, key_path=temp_dir / "secret.key")
    assert s.get_secret("openai") is None
