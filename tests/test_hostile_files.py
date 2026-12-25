"""Small files that ask for hours of work, or for all the memory there is.

Each was found by a security review, or by looking for the like in the other loaders. What
is tested is that the loader itself gives up in time: files are read in this test's
process, without the limits of a process of their own (tests/test_reading_apart.py).
"""

from __future__ import annotations

import csv
import io
import json
import re
import sqlite3
import subprocess
import sys
import zipfile
import zlib
from pathlib import Path
from typing import Any, Dict, Iterable, List, Tuple

import pytest

from src.loaders import default_registry
from src.loaders.base import TOO_MUCH_WORK, Allowance, LoaderError
from src.loaders.csv_loader import CSVLoader, how_it_is_written
from src.loaders.docx_loader import DOCXLoader
from src.loaders.xlsx_loader import XLSXLoader

#: None of these takes more than two seconds on a quiet machine. Before, each took far more than this, or never ended.
SECONDS = 25

_READ = """
import json, sys
from pathlib import Path
from src.loaders import default_registry
path = Path(sys.argv[1])
try:
    document = default_registry("eng").find(path).load(path)
    said = {"text": len(document.total_text), "start": document.total_text[:200], "pages": len(document.pages)}
except Exception as exc:
    said = {"refused": str(exc), "kind": type(exc).__name__}
print(json.dumps(said))
"""


def _read(path: Path) -> Dict[str, Any]:
    """What becomes of a file, read by a Python that can be stopped: the worst of these let no other thread run."""
    import os

    done = subprocess.run(
        [sys.executable, "-c", _READ, str(path)], capture_output=True, text=True, timeout=SECONDS,
        env={**os.environ, "RAG_INGESTION__READ_APART": "false"}, cwd=Path(__file__).parent.parent,
    )
    assert done.returncode == 0, done.stderr[-500:]
    return json.loads(done.stdout)


# --------------------------------------------------------------------------- #
# Making them
# --------------------------------------------------------------------------- #

SHEETS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
WORDS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
RELATIONS = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'


def _packed(path: Path, whole: bytes, parts: Dict[str, str], method: int = zipfile.ZIP_DEFLATED) -> Path:
    """The Office file ``whole`` with some of its parts replaced, or added."""
    with zipfile.ZipFile(io.BytesIO(whole)) as old, zipfile.ZipFile(path, "w", method, compresslevel=9) as new:
        for name in {**dict.fromkeys(old.namelist()), **parts}:
            new.writestr(name, parts[name] if name in parts else old.read(name))
    return path


def _workbook(path: Path, rows: str = "<row><c><v>1</v></c></row>", *, said: str = "", method: int = zipfile.ZIP_DEFLATED,
              before: str = "", **parts: str) -> Path:
    from openpyxl import Workbook

    whole = io.BytesIO()
    book = Workbook()
    book.active["A1"] = "text, so that there is a table of strings"
    book.save(whole)
    sheet = f"{before}<worksheet {SHEETS}>{said}<sheetData>{rows}</sheetData></worksheet>"
    return _packed(path, whole.getvalue(), {"xl/worksheets/sheet1.xml": sheet, **parts}, method)


def _word(path: Path, body: str, before: str = "") -> Path:
    import docx

    whole = io.BytesIO()
    docx.Document().save(whole)
    return _packed(path, whole.getvalue(), {
        "word/document.xml": f"{before}<w:document {WORDS}><w:body>{body}</w:body></w:document>",
    })


def _paragraph(text: str) -> str:
    return f"<w:p><w:r><w:t>{text}</w:t></w:r></w:p>" if text else "<w:p/>"


def _cell(text: str = "", about: str = "") -> str:
    return f"<w:tc><w:tcPr>{about}</w:tcPr>{_paragraph(text)}</w:tc>"


def _table(*rows: Iterable[str]) -> str:
    return "<w:tbl><w:tblPr/><w:tblGrid/>" + "".join(f"<w:tr>{''.join(row)}</w:tr>" for row in rows) + "</w:tbl>"


def _database(path: Path, *statements: str, disguised: Tuple[str, ...] = ()) -> Path:
    connection = sqlite3.connect(path)
    for statement in statements:
        connection.execute(statement)
    if disguised:
        connection.execute("PRAGMA writable_schema=ON")
        connection.executemany("UPDATE sqlite_master SET type='table' WHERE name=?", [(name,) for name in disguised])
    connection.commit()
    connection.close()
    return path


def _pdf(path: Path, *objects: bytes) -> Path:
    out, places = b"%PDF-1.7\n", []
    for number, body in enumerate(objects, start=1):
        places.append(len(out))
        out += b"%d 0 obj\n%s\nendobj\n" % (number, body)
    table = b"".join(b"%010d 00000 n \n" % place for place in places)
    path.write_bytes(out + b"xref\n0 %d\n0000000000 65535 f \n%strailer\n<</Size %d /Root 1 0 R>>\nstartxref\n%d\n%%%%EOF" % (
        len(objects) + 1, table, len(objects) + 1, len(out),
    ))
    return path


def _drawing(orders: bytes) -> bytes:
    packed = zlib.compress(orders, 9)
    return b"<</Filter/FlateDecode/Length %d>>stream\n%s\nendstream" % (len(packed), packed)


FONT = b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"
CATALOG = b"<</Type/Catalog/Pages 2 0 R>>"


def _page(drawing: int, font: int) -> bytes:
    return b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]/Contents %d 0 R/Resources<</Font<</F %d 0 R>>>>>>" % (drawing, font)


def _quotes(count: int) -> str:
    return 'a,"x",b\n,' + '"' * count + "a\n"


ENDLESS = "CREATE VIEW v AS WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT x AS rowid, x AS a FROM c WHERE x < 0"
#: Ten of the one before, seven times over.
LAUGHS = '<!DOCTYPE d [<!ENTITY a "haha">' + "".join(
    f'<!ENTITY {name} "{f"&{of};" * 10}">' for of, name in zip("abcdefg", "bcdefgh")
) + "]>"


def _saved(path: Path, content: Any) -> Path:
    path.write_bytes(content if isinstance(content, bytes) else content.encode())
    return path


# --------------------------------------------------------------------------- #
# Tables of values
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("quotes, size", [(230, 241), (300, 311), (4000, 4011), (1_000_000, 1_000_011)])
def test_a_row_of_quotes_in_a_csv(tmp_path, quotes, size):
    """``csv.Sniffer`` took 14.7 seconds for the first and 40 for the second, and nobody else got an answer meanwhile."""
    path = _saved(tmp_path / "a.csv", _quotes(quotes))
    assert path.stat().st_size == size
    said = _read(path)
    if quotes < 200_000:  # a longer value is more than the csv module takes
        assert said["start"].startswith("a | x | b\n | \"")
    else:
        assert "field larger than field limit" in said["refused"]


@pytest.mark.parametrize("text, separator, quote", [
    ("name,age\nAnn,41\n", ",", '"'),
    ("name;height\nAnn;1,70\nBob;1,82\n", ";", '"'),
    ("name\tnote\nAnn\tlikes tea, coffee; both\n", "\t", '"'),
    ("a|b|c\n1|2|3\n", "|", '"'),
    ("id;note\n1;\"one, two, three\"\n2;four\n3;five, six\n", ";", '"'),
    ("id, note\n1, \"one; two\"\n", ",", '"'),
    ("'id','note'\n'1','one, two'\n", ",", "'"),
    ("name,note\nO'Brien,isn't here\n", ",", '"'),
    ("one column\nof words\n", ",", '"'),
    ("", ",", '"'),
])
def test_how_a_csv_is_written_is_found_out(text, separator, quote):
    found = how_it_is_written(text)
    assert (found["delimiter"], found["quotechar"]) == (separator, quote)


def test_a_csv_is_read_as_before(tmp_path):
    rows = [["name", "said"], ["Ann", 'a "good" day, she said'], ["Bob", "two\nlines"], ["", "x"]]
    path = tmp_path / "t.csv"
    for separator in ",;\t|":
        with path.open("w", newline="", encoding="utf-8") as file:
            csv.writer(file, delimiter=separator).writerows(rows)
        document = CSVLoader().read(path, Allowance())
        assert document.pages[0].text == "\n".join(" | ".join(row) for row in rows)
        assert (document.metadata["row_count"], document.metadata["column_count"]) == (4, 2)


def test_numbers_deep_inside_json(tmp_path):
    """Each on a line of its own, indented by 1,800 blanks: 200 KB made 182 million characters."""
    said = _read(_saved(tmp_path / "deep.json", "[" * 900 + ",".join("0" * 100_000) + "]" * 900))
    assert said["text"] < 1_000_000 and said["start"].startswith("[[[[")


@pytest.mark.parametrize("content, why", [
    ("[" * 100_000 + "]" * 100_000, "it is nested too deeply"),
    ("[" * 2_000 + "]" * 2_000, "it is nested too deeply"),
    ("9" * 1_000_000, "it holds a number with too many digits"),
])
def test_json_that_python_does_not_take(tmp_path, content, why):
    assert why in _read(_saved(tmp_path / "a.json", content))["refused"]


def test_json_is_still_indented(tmp_path):
    content = {"b": [1, {"c": "é"}], "a": None}
    document = default_registry("eng").find(Path("a.json")).read(_saved(tmp_path / "a.json", json.dumps(content)), Allowance())
    assert document.pages[0].text == json.dumps(content, ensure_ascii=False, indent=2, sort_keys=True)


# --------------------------------------------------------------------------- #
# Excel
# --------------------------------------------------------------------------- #


def test_a_row_far_down_a_sheet(tmp_path):
    """``openpyxl`` makes every row in between, of which there are a quadrillion."""
    said = _read(_workbook(tmp_path / "far.xlsx", '<row r="1"><c><v>1</v></c></row><row r="1000000000000000"><c><v>2</v></c></row>'))
    assert (said["pages"], said["start"]) == (1, "1\n2")


def test_cells_far_to_the_right_of_a_sheet(tmp_path):
    """Each came with 50 KB of blanks for the cells before it."""
    said = _read(_workbook(tmp_path / "far.xlsx", "".join(f'<row><c r="XFD{n}"><v>1</v></c></row>' for n in range(1, 30_001))))
    assert said["text"] < 100_000 and said["start"].startswith("1\n1\n")


def test_a_sheet_that_says_it_is_as_wide_as_a_sheet_can_be(tmp_path):
    rows = "".join(f'<row r="{n}"><c r="A{n}"><v>1</v></c></row>' for n in range(1, 30_001))
    said = _read(_workbook(tmp_path / "wide.xlsx", rows, said='<dimension ref="A1:XFD1048576"/>'))
    assert said["text"] < 100_000 and said["start"].startswith("1\n1\n")


def test_one_long_text_in_every_cell(tmp_path):
    """5 MB of it, 10,000 times, out of 10 KB."""
    with zipfile.ZipFile(_workbook(tmp_path / "plain.xlsx")) as plain:  # which has its texts in the cells
        types = plain.read("[Content_Types].xml").decode()
    strings = '<Override PartName="/xl/sharedStrings.xml" ContentType="' \
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>'
    path = _workbook(tmp_path / "long.xlsx", ("<row>" + '<c t="s"><v>0</v></c>' * 100 + "</row>") * 100, **{
        "[Content_Types].xml": types.replace("</Types>", f"{strings}</Types>"),
        "xl/sharedStrings.xml": f"<sst {SHEETS}><si><t>{'A' * 5_000_000}</t></si></sst>",
    })
    assert path.stat().st_size < 20_000
    assert "more text than this server reads from one file" in _read(path)["refused"]


def test_a_thousand_sheets_that_are_one(tmp_path):
    sheets = "".join(f'<sheet name="n{n}" sheetId="{n + 1}" r:id="rId1"/>' for n in range(1000))
    path = _workbook(
        tmp_path / "names.xlsx", "<row><c><v>1</v></c></row>" * 100_000,
        **{"xl/workbook.xml": f"<workbook {SHEETS} {RELATIONS}><sheets>{sheets}</sheets></workbook>"},
    )
    assert _read(path)["refused"] == TOO_MUCH_WORK


@pytest.mark.parametrize("rows, how", [
    ("<row><c><v>1</v></c></row>" * 1_000_000, {}),  # 26 MB out of 60 KB
    ("<row><c><v>1</v></c></row>" * 50_000, {"method": zipfile.ZIP_BZIP2}),  # which has no bound of its own
    ("<row>" + "<c/>" * 1_000_000 + "</row>", {}),  # more cells than a row can have
    ('<row><c t="inlineStr"><is><t>&h;</t></is></c></row>', {"before": LAUGHS}),
    ('<row><c t="inlineStr"><is><t>&h;</t></is></c></row>', {"before": f"<!-- {'x' * 5000} -->" + LAUGHS}),
], ids=["unpacks", "unpacks with bzip2", "one row", "entities", "entities further on"])
def test_a_workbook_that_is_more_than_its_size(tmp_path, rows, how):
    assert _read(_workbook(tmp_path / "big.xlsx", rows, **how))["refused"] == TOO_MUCH_WORK


def test_a_workbook_is_read_as_before(tmp_path):
    from openpyxl import Workbook, load_workbook

    book = Workbook()
    first = book.active
    first.append(["name", "born", None, "paid"])
    first.append([None, None, None, None])
    first["B4"], first["D4"], first["A6"] = "x", 1.5, True
    second = book.create_sheet("Second & last")
    second["C3"] = " blanks around "
    book.create_sheet("Empty")
    path = tmp_path / "book.xlsx"
    book.save(path)

    expected = []
    for name in ("Sheet", "Second & last", "Empty"):
        sheet = load_workbook(path, read_only=True, data_only=True)[name]
        rows = [row for row in sheet.iter_rows(values_only=True) if any(value not in (None, "") for value in row)]
        expected.append((name, "\n".join(" | ".join("" if v is None else str(v).strip() for v in row) for row in rows)))
    document = XLSXLoader().read(path, Allowance())
    assert [(page.metadata["sheet_name"], page.text) for page in document.pages] == expected
    assert expected[0][1] == "name | born |  | paid\n | x |  | 1.5\nTrue |  |  | "
    assert (document.metadata["sheet_count"], document.metadata["total_rows"]) == (3, 4)


# --------------------------------------------------------------------------- #
# Word
# --------------------------------------------------------------------------- #


def test_a_cell_that_spans_a_million_columns(tmp_path):
    said = _read(_word(tmp_path / "wide.docx", _table([_cell("hi", '<w:gridSpan w:val="1000000"/>')])))
    assert said["text"] == len(" | ".join(["hi"] * 63))  # as many as a table in Word can have


def test_cells_merged_down_thousands_of_rows(tmp_path):
    """Each looked through all the rows above for its text: after some hundred, Python gave up on it."""
    rows = [[_cell("hi", '<w:vMerge w:val="restart"/>')], *([[_cell("", "<w:vMerge/>")]] * 5000)]
    said = _read(_word(tmp_path / "down.docx", _table(*rows)))
    assert said["text"] == len("hi\n") * 5001 - 1


def test_very_many_short_paragraphs(tmp_path):
    said = _read(_word(tmp_path / "short.docx", _paragraph("A") * 250_000))
    assert said["text"] == 2 * 250_000 - 1


@pytest.mark.parametrize("body, before", [
    (_paragraph("A" * 60_000_000), ""), (_paragraph("&h;"), LAUGHS),
], ids=["unpacks", "entities"])
def test_a_document_that_is_more_than_its_size(tmp_path, body, before):
    assert _read(_word(tmp_path / "big.docx", body, before))["refused"] == TOO_MUCH_WORK


def test_a_document_is_read_as_before(tmp_path):
    """The text ``python-docx`` gives, of every kind of thing a paragraph and a table can hold."""
    import docx

    run = '<w:r><w:t xml:space="preserve">{}</w:t></w:r>'
    link = f'<w:hyperlink w:anchor="x">{run.format("a link")}</w:hyperlink>'
    marks = '<w:r><w:tab/><w:t>b</w:t><w:br/><w:t>c</w:t><w:br w:type="page"/><w:noBreakHyphen/><w:cr/><w:t>d</w:t></w:r>'
    path = _word(tmp_path / "all.docx", (
        f"<w:p>{run.format('  one ')}{link}{marks}<w:ins>{run.format('not this')}</w:ins></w:p>" + _paragraph("") + _paragraph("two")
        + _table(
            [_cell("a", '<w:gridSpan w:val="2"/>'), _cell("b", '<w:vMerge w:val="restart"/>')],
            [_cell("c"), _cell("d"), _cell("", "<w:vMerge/>")],
            [_cell(), _cell(), _cell("", '<w:vMerge w:val="restart"/>')],
            [_cell("e", '<w:gridSpan w:val="2"/><w:vMerge w:val="restart"/>'), _cell("f")],
            [_cell("", '<w:gridSpan w:val="2"/><w:vMerge/>'), _cell("g")],
        )
    ))
    document = docx.Document(str(path))
    expected = [paragraph.text for paragraph in document.paragraphs if paragraph.text.strip()]
    for table in document.tables:
        rows = [[cell.text.strip() for cell in row.cells] for row in table.rows]
        expected += [" | ".join(row) for row in rows if any(row)]
    text = DOCXLoader().read(path, Allowance()).pages[0].text
    assert text == "\n".join(expected)
    assert text.endswith("a | a | b\nc | d | b\ne | e | f\ne | e | g")


# --------------------------------------------------------------------------- #
# SQLite
# --------------------------------------------------------------------------- #


def test_values_that_a_database_makes_as_it_is_read(tmp_path):
    """8 KB that gave 100 million characters for each row."""
    path = _database(
        tmp_path / "made.db", "CREATE TABLE t (a, b AS (hex(zeroblob(50000000))))", "INSERT INTO t(a) VALUES (1), (2), (3), (4), (5)",
    )
    assert path.stat().st_size < 10_000
    assert re.search("more text than this server reads|too big", _read(path)["refused"])


def test_a_query_without_an_end(tmp_path):
    """The rows of a full-text index can come from any query of the file's. This one kept the server busy for good."""
    path = _database(tmp_path / "endless.db", ENDLESS, "CREATE VIRTUAL TABLE f USING fts5(a, content='v')")
    assert _read(path)["refused"] == TOO_MUCH_WORK


def test_a_query_that_takes_for_ever(tmp_path, monkeypatch, read_here):
    from src.loaders import sqlite_loader

    monkeypatch.setattr(sqlite_loader, "TABLE_SECONDS", 0.5)
    path = _database(
        tmp_path / "crossed.db", "CREATE TABLE n (x)", f"INSERT INTO n VALUES {', '.join(['(1)'] * 500)}",
        "CREATE VIEW v AS SELECT p.x AS rowid, q.x AS a FROM n p, n q, n r, n s, n t WHERE p.x + q.x + r.x + s.x + t.x < 0",
        "CREATE VIRTUAL TABLE f USING fts5(a, content='v')",
    )
    with pytest.raises(LoaderError, match="far more work"):
        default_registry("eng").find(path).load(path)


# --------------------------------------------------------------------------- #
# PDF and pictures
# --------------------------------------------------------------------------- #


def test_a_pdf_that_names_one_page_ten_thousand_times(tmp_path, monkeypatch):
    """Under a kilobyte of it. Each time its text was worked out anew."""
    from pypdf import PageObject

    nodes = [b"<</Type/Pages/Count %d/Kids[%s]>>" % (10 ** (4 - n), b" ".join([b"%d 0 R" % (3 + n)] * 10)) for n in range(4)]
    path = _pdf(tmp_path / "tree.pdf", CATALOG, *nodes, _page(7, 8), _drawing(b"BT /F 9 Tf (hello) Tj ET"), FONT)
    assert path.stat().st_size < 1_200
    extracted: List[Any] = []
    whole = PageObject.extract_text
    monkeypatch.setattr(PageObject, "extract_text", lambda page, **how: extracted.append(page) or whole(page, **how))
    document = default_registry("eng").find(path).read(path, Allowance())
    assert (len(document.pages), len(extracted)) == (10_000, 1)
    assert {page.text.strip() for page in document.pages} == {"hello"}


@pytest.mark.parametrize("orders, refused", [(100_000, True), (900_000, False)])
def test_a_pdf_with_very_many_orders_in_a_few_kilobytes(tmp_path, orders, refused):
    """A million took ten seconds. pypdf leaves out a page with far too many by itself, once it is told how many those are."""
    drawing = _drawing(b"BT /F 9 Tf " + b"(hello) Tj " * orders + b"ET")
    path = _pdf(tmp_path / "orders.pdf", CATALOG, b"<</Type/Pages/Count 1/Kids[3 0 R]>>", _page(4, 5), drawing, FONT)
    assert path.stat().st_size < 30_000
    said = _read(path)
    assert said.get("refused") == TOO_MUCH_WORK if refused else (said["pages"], said["text"]) == (1, 0)


def test_pages_of_nothing_in_a_picture(tmp_path, monkeypatch):
    """14 KB held twenty of them, and Tesseract took a second for each."""
    from PIL import Image

    read: List[Tuple[int, int]] = []
    monkeypatch.setattr("src.loaders.image_ocr_loader.shutil.which", lambda name: name)
    monkeypatch.setattr("pytesseract.image_to_string", lambda picture, lang: read.append(picture.size) or "")
    page = Image.new("1", (3000, 3000))
    page.save(tmp_path / "white.tiff", save_all=True, append_images=[page] * 39, compression="group4")
    loader = default_registry("eng").find(tmp_path / "white.tiff")
    with pytest.raises(LoaderError, match="far more work"):
        loader.read(tmp_path / "white.tiff", Allowance())
    assert 10 <= len(read) <= 20


def test_a_program_that_calls_itself_a_picture_is_not_run(tmp_path, monkeypatch):
    """Pillow gives a file that is PostScript inside to Ghostscript, whatever it is called."""
    monkeypatch.setattr("src.loaders.image_ocr_loader.shutil.which", lambda name: name)
    path = _saved(tmp_path / "a.png", b"%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 10 10\n%%EndComments\nshowpage\n")
    with pytest.raises(LoaderError, match="cannot identify image file"):
        default_registry("eng").find(path).read(path, Allowance())
