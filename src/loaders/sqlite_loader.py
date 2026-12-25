"""SQLite loader — one page per table (schema + rows)."""

from __future__ import annotations

import sqlite3
import time
from pathlib import Path
from typing import Any, List

from src.loaders.base import TOO_MUCH_WORK, Allowance, BaseLoader, LoadedDocument, LoadedPage, LoaderError

#: How long the rows of one table may take. A column can be worked out from others by whatever
#: the file says, and the rows of some tables come from a query in it.
TABLE_SECONDS = 10.0


class SQLiteLoader(BaseLoader):
    """Each page holds a table's column names + types, then its rows (capped)."""

    name = "sqlite"
    extensions = (".db", ".sqlite", ".sqlite3")
    mime_types = ("application/x-sqlite3",)
    apart = True

    MAX_ROWS_PER_TABLE = 10_000

    def read(self, path: Path, allowance: Allowance) -> LoadedDocument:
        try:
            conn = sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True)
        except sqlite3.Error as exc:
            raise LoaderError(f"Could not open sqlite {path}: {exc}") from exc

        pages: List[LoadedPage] = []
        cut: List[str] = []
        late = time.monotonic() + TABLE_SECONDS
        try:
            _hold_back(conn, allowance)
            conn.set_progress_handler(lambda: time.monotonic() > late, 100_000)
            tables = [row[0] for row in conn.execute(  # SQLite keeps names that start with sqlite_ for itself
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite!_%' ESCAPE '!' ORDER BY name"
            )]
            # The tables that a full-text index keeps for itself, and a query that calls itself a
            # table in the list above. SQLite before 3.37 does not say which they are.
            inner = {name for _, name, kind, *_ in conn.execute("PRAGMA table_list") if kind in ("shadow", "view")}
            for number, table in enumerate([table for table in tables if table not in inner], start=1):
                late = time.monotonic() + TABLE_SECONDS
                quoted = '"' + table.replace('"', '""') + '"'
                # The columns that SELECT * gives: the last value is 1 for those it leaves out.
                columns = [column for column in conn.execute(f"PRAGMA table_xinfo({quoted})") if column[6] != 1]
                lines: List[str] = []
                # One more than is kept, which tells whether there are more.
                for row in conn.execute(f"SELECT * FROM {quoted} LIMIT ?", (self.MAX_ROWS_PER_TABLE + 1,)):
                    if len(lines) == self.MAX_ROWS_PER_TABLE:
                        cut.append(table)
                        break
                    lines.append(allowance.row(row))
                text = f"TABLE {table}\nCOLUMNS: " + ", ".join(f"{c[1]} {c[2] or 'ANY'}" for c in columns)
                allowance.take(len(text))
                if lines:
                    text += "\n\n" + "\n".join(lines)
                pages.append(self._page(
                    path, text, number, table_name=table, row_count=len(lines), column_count=len(columns),
                ))
        except sqlite3.Error as exc:
            if time.monotonic() > late or "not authorized" in str(exc):  # the second is what _hold_back says no to
                raise LoaderError(TOO_MUCH_WORK) from exc
            raise LoaderError(f"Error reading sqlite {path}: {exc}") from exc
        finally:
            conn.close()
        problem = f"Only the first {self.MAX_ROWS_PER_TABLE:,} rows were read of: {', '.join(cut)}." if cut else None
        return self._document(path, pages, problem, table_count=len(pages))


def _hold_back(conn: Any, allowance: Allowance) -> None:
    """Keep the file's own SQL from what reading rows never needs. A few bytes of it can ask
    for a value of a gigabyte, or for a query without an end."""
    if hasattr(conn, "setlimit"):  # Python 3.11
        conn.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, min(allowance.chars, 1_000_000_000))  # type: ignore[attr-defined]
    conn.set_authorizer(lambda action, *_: sqlite3.SQLITE_DENY if action == sqlite3.SQLITE_RECURSIVE else sqlite3.SQLITE_OK)
