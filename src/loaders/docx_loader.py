"""DOCX loader via ``python-docx``."""

from __future__ import annotations

from pathlib import Path

from src.loaders.base import BaseLoader, LoadedDocument, LoaderError


class DOCXLoader(BaseLoader):
    """One page: all paragraphs, then all tables (.docx has no page boundaries)."""

    name = "docx"
    extensions = (".docx",)
    mime_types = ("application/vnd.openxmlformats-officedocument.wordprocessingml.document",)

    def load(self, path: Path) -> LoadedDocument:
        import docx

        path = self._resolve(path)
        try:
            doc = docx.Document(str(path))
            parts = [p.text for p in doc.paragraphs if p.text.strip()]
            for table in doc.tables:
                for row in table.rows:
                    cells = [cell.text.strip() for cell in row.cells]
                    if any(cells):
                        parts.append(" | ".join(cells))
        except Exception as exc:
            raise LoaderError(f"Could not read docx {path}: {exc}") from exc

        metadata = {}
        try:
            for attr in ("author", "title", "subject", "created", "modified"):
                if getattr(doc.core_properties, attr, None):
                    metadata[attr] = str(getattr(doc.core_properties, attr))
        except Exception:  # pragma: no cover - malformed properties must not sink the text
            pass
        return self._document(path, [self._page(path, "\n".join(parts))], **metadata)
