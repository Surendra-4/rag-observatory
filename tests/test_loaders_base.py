"""Tests for the loader foundation: model, protocol, registry."""

from __future__ import annotations

from pathlib import Path

import pytest

from src.loaders.base import (
    BaseLoader,
    LoadedDocument,
    LoadedPage,
    LoaderError,
)
from src.loaders.registry import LoaderRegistry

# --------------------------------------------------------------------------- #
# Model
# --------------------------------------------------------------------------- #


class TestLoadedPage:
    def test_minimal_construction(self):
        page = LoadedPage(text="hello")
        assert page.text == "hello"
        assert page.page_number is None
        assert page.metadata == {}

    def test_with_metadata(self):
        page = LoadedPage(text="x", page_number=3, metadata={"sheet_name": "Q1"})
        assert page.page_number == 3
        assert page.metadata["sheet_name"] == "Q1"

    def test_frozen(self):
        page = LoadedPage(text="x")
        with pytest.raises(Exception):
            page.text = "y"  # type: ignore[misc]


class TestLoadedDocument:
    def test_total_text_concatenates(self):
        doc = LoadedDocument(
            source_path="/x.txt",
            document_name="x.txt",
            mime_type="text/plain",
            pages=[LoadedPage("alpha"), LoadedPage("beta"), LoadedPage("gamma")],
        )
        assert doc.total_text == "alpha\n\nbeta\n\ngamma"

    def test_metadata_default(self):
        doc = LoadedDocument(source_path="/x", document_name="x", mime_type="t/p", pages=[])
        assert doc.metadata == {}


# --------------------------------------------------------------------------- #
# BaseLoader
# --------------------------------------------------------------------------- #


class _StubLoader(BaseLoader):
    name = "stub"
    extensions = (".stub",)
    mime_types = ("application/x-stub",)

    def load(self, path: Path) -> LoadedDocument:
        path = self._resolve(path)
        return self._document(path, [self._page(path, "stub content")])


class TestBaseLoader:
    def test_can_load_by_extension(self, tmp_path):
        p = tmp_path / "f.stub"
        p.touch()
        assert _StubLoader().can_load(p) is True

    def test_can_load_rejects_other_extensions(self, tmp_path):
        p = tmp_path / "f.other"
        p.touch()
        assert _StubLoader().can_load(p) is False

    def test_resolve_raises_for_missing(self):
        with pytest.raises(FileNotFoundError):
            _StubLoader()._resolve(Path("/definitely/does/not/exist/abc.stub"))

    def test_page_metadata_has_canonical_keys(self, tmp_path):
        p = tmp_path / "demo.stub"
        p.write_text("x")
        page = _StubLoader()._page(p, "x", 2, sheet_name="Q1")
        meta = page.metadata
        assert page.page_number == 2
        assert meta["sheet_name"] == "Q1"
        assert meta["document_name"] == "demo.stub"
        assert meta["source_path"] == str(p)
        assert meta["page_number"] == 2
        assert meta["loader"] == "_StubLoader"
        assert "mime_type" in meta

    def test_a_character_read_as_two_halves_is_made_whole(self, tmp_path):
        """No file can be written with a half in it, so the passage could not be stored."""
        page = _StubLoader()._page(tmp_path / "demo.stub", "A \ud83d\ude00, a lone \ud83d and \ude00.", sheet_name="\ud83d\ude00\ud83d")
        assert page.text == "A \U0001f600, a lone ? and ?."
        assert page.metadata["sheet_name"] == "\U0001f600?"


# --------------------------------------------------------------------------- #
# Registry
# --------------------------------------------------------------------------- #


class _Loader1(BaseLoader):
    name = "first"
    extensions = (".one",)


class TestRegistry:
    def test_empty(self):
        r = LoaderRegistry()
        assert len(r) == 0

    def test_register_and_find_by_extension(self, tmp_path):
        r = LoaderRegistry()
        r.register(_Loader1())
        p = tmp_path / "a.one"
        p.touch()
        loader = r.find(p)
        assert loader.name == "first"

    def test_first_match_wins(self, tmp_path):
        """When multiple loaders claim a path, registration order decides."""
        class _ClaimEverything(BaseLoader):
            name = "greedy"
            extensions = (".one",)

        r = LoaderRegistry()
        r.register(_Loader1())
        r.register(_ClaimEverything())

        p = tmp_path / "a.one"
        p.touch()
        loader = r.find(p)
        assert loader.name == "first"  # registered first

    def test_no_loader_raises(self, tmp_path):
        r = LoaderRegistry()
        r.register(_Loader1())
        p = tmp_path / "a.unknown"
        p.touch()
        with pytest.raises(LoaderError):
            r.find(p)

    def test_register_rejects_non_baseloader(self):
        r = LoaderRegistry()
        with pytest.raises(TypeError):
            r.register("not a loader")  # type: ignore[arg-type]
