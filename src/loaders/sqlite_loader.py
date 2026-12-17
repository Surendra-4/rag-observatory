"""SQLite loader — one page per table (schema + rows)."""

from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import List

from src.loaders.base import BaseLoader, LoadedDocument, LoadedPage, LoaderError, format_row


class SQLiteLoader(BaseLoader):
    """Each page holds a table's column names + types, then its rows (capped)."""

    name = "sqlite"
    extensions = (".db", ".sqlite", ".sqlite3")
    mime_types = ("application/x-sqlite3",)

    MAX_ROWS_PER_TABLE = 10_000

    def load(self, path: Path) -> LoadedDocument:
        path = self._resolve(path)
        try:
            conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        except sqlite3.Error as exc:
            raise LoaderError(f"Could not open sqlite {path}: {exc}") from exc

        pages: List[LoadedPage] = []
        try:
            tables = [row[0] for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
            )]
            for number, table in enumerate(tables, start=1):
                columns = conn.execute(f"PRAGMA table_info({table})").fetchall()
                rows = conn.execute(f"SELECT * FROM {table} LIMIT ?", (self.MAX_ROWS_PER_TABLE,)).fetchall()
                text = f"TABLE {table}\nCOLUMNS: " + ", ".join(f"{c[1]} {c[2] or 'ANY'}" for c in columns)
                if rows:
                    text += "\n\n" + "\n".join(map(format_row, rows))
                pages.append(self._page(
                    path, text, number, table_name=table, row_count=len(rows), column_count=len(columns),
                ))
        except sqlite3.Error as exc:
            raise LoaderError(f"Error reading sqlite {path}: {exc}") from exc
        finally:
            conn.close()
        return self._document(path, pages, table_count=len(pages))
