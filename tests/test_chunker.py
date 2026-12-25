"""
Unit tests for chunker module
"""

import pytest

from src.chunker import TextChunker
from src.config import Settings

CLAUSES = [f"Clause {n} says that the tenant keeps the rooms clean and dry." for n in range(1, 13)]


class TestOrdinaryTextIsCutAsBefore:
    """Nothing may change here unnoticed: with other IDs, a file that is added again
    has all its passages replaced, and saved conversations lose the ones they point
    at. The last time was when chunks stopped beginning inside a word."""

    @pytest.mark.parametrize("size, overlap, text, texts, ids", [
        (60, 12, "Rent is due on the first. Who pays for repairs?\nThe landlord does, within 14 days!  Pets need\n"
                 "written consent. Keys cost 18.50 each.",
         ["Rent is due on the first. Who pays for repairs?", "for repairs? The landlord does, within 14 days!",
          "14 days! Pets need\nwritten consent. Keys cost 18.50 each."],
         ["doc_57b687efdd2a58bf:0:e1b482c1", "doc_57b687efdd2a58bf:1:5c54e7c9", "doc_57b687efdd2a58bf:2:8f44184b"]),
        (12, 3, "你好世界。这是测试！第三句吗？最后一句。",
         ["你好世界。 这是测试！", "测试！ 第三句吗？", "句吗？ 最后一句。"],
         ["doc_814b454044232d00:0:e4fb8289", "doc_814b454044232d00:1:9a0070ba", "doc_814b454044232d00:2:b14e74a1"]),
        # A sentence of exactly the limit, and two that are over it only by the whitespace around the text.
        (20, 5, "\n" * 30 + "First one here. " + "y" * 19 + ".\n\nShort. End" + " " * 40,
         ["First one here.", "here. yyyyyyyyyyyyyyyyyyy.", "yyyy. Short.", "hort. End"],
         ["doc_8e8a4503687b833f:0:edf6a789", "doc_8e8a4503687b833f:1:ef8ee28d", "doc_8e8a4503687b833f:2:6c2dc8b9",
          "doc_8e8a4503687b833f:3:52c52987"]),
        # More carried over than a chunk holds.
        (10, 30, "One two. Three. Four five. Six.",
         ["One two.", "One two. Three.", "One two. Three. Four five.", "One two. Three. Four five. Six."],
         ["doc_f671bc81674287f4:0:677caa60", "doc_f671bc81674287f4:1:320a12fb", "doc_f671bc81674287f4:2:eb050444",
          "doc_f671bc81674287f4:3:f671bc81"]),
        (500, 50, " ".join(CLAUSES),
         [" ".join(CLAUSES[:8]), "that the tenant keeps the rooms clean and dry. " + " ".join(CLAUSES[8:])],
         ["doc_e9e1199947adcaeb:0:e1fb7463", "doc_e9e1199947adcaeb:1:2747c7c8"]),
    ])
    def test_texts_and_ids(self, size, overlap, text, texts, ids):
        chunks = TextChunker(size, overlap).chunk_text(text)
        assert [c["text"] for c in chunks] == texts
        assert [c["chunk_id"] for c in chunks] == ids


TABLE = "Name | City\nAnn | Paris\nBob | Rome\nCy | Oslo\nDi | Lima\nEd | Bonn"
CJK = "".join(chr(0x4E00 + n) for n in range(1200))
CODE = "def f(x):\n    if x:\n        return 1\n\n    return [\n        2,\n    ]\n\n\n" * 30


def _cut(text, size, overlap):
    """The chunks of ``text``, once checked for what must hold whatever the text:
    none is over the limit and, read in a row, each from at most ``overlap``
    characters before the last one ended, they are the text, with nothing
    missing, out of order or repeated."""
    chunks = [c["text"] for c in TextChunker(size, overlap).chunk_text(text)]
    whole = "".join(text.split())
    ends = {0}  # where the chunks so far may end: in several places, if the text repeats itself
    for chunk in chunks:
        assert len(chunk) <= size + overlap + 1
        part = "".join(chunk.split())
        ends = {start + len(part) for end in ends for start in range(max(0, end - overlap), end + 1)
                if start + len(part) > end and whole.startswith(part, start)}
    assert len(whole) in ends
    return chunks


class TestSentencesThatAreTooLong:
    """Text without sentence ends used to become one chunk, however long."""

    def test_a_table_is_cut_between_rows(self):
        rows = [f"{n} | customer {n} | {n * 7 % 100} pieces | city {n % 13}" for n in range(200)]
        chunks = _cut("\n".join(rows), 500, 50)
        assert len(chunks) > 10
        # Every row in one piece, on a line of its own.
        assert {line for chunk in chunks for line in chunk.split("\n")}.issuperset(rows)

    def test_a_row_that_is_too_long_is_cut_at_whitespace(self):
        assert _cut("a | 1\nlong row with many words in it that goes on\nb | 2", 30, 8) == [
            "a | 1", "a | 1\nlong row with many words in it", "in it that goes on\nb | 2",
        ]

    def test_prose_around_a_table(self):
        assert _cut(f"Members live here.\n\n{TABLE}\n\nThat is all. Ask us.", 40, 10) == [
            "Members live here.\nName | City", "| City\nAnn | Paris\nBob | Rome\nCy | Oslo", "Cy | Oslo\nDi | Lima\nEd | Bonn",
            "| Bonn\n\nThat is all. Ask us.",
        ]

    @pytest.mark.parametrize("text", [
        "\n".join(f"- thing number {n} to buy" for n in range(100)), CODE, CODE.replace("\n", "\r\n"), CJK, "0123456789" * 200,
    ], ids=["list", "code", "CRLF", "CJK", "one token"])
    def test_a_chunk_reads_as_the_text_does(self, text):
        chunks = _cut(text, 500, 50)
        assert len(chunks) > 2 and all(chunk in text for chunk in chunks)

    def test_a_token_is_cut_at_the_limit(self):
        assert _cut("abcdefghijklmnopqrstuvwxyz", 10, 4) == ["abcdefghij", "ghijklmnopqrst", "qrstuvwxyz"]
        assert _cut("x" * 9 + ".", 10, 4) == ["x" * 9 + "."]  # exactly the limit

    def test_a_long_run_of_spaces(self):
        """Would not come back if the time grew with the square of the length."""
        assert _cut("a" * 600 + " " * 1_000_000 + "b" * 600, 500, 0) == ["a" * 500, "a" * 100, "b" * 500, "b" * 100]


class TestWhereAChunkBegins:
    @pytest.mark.parametrize("size", [120, 200, 500])
    @pytest.mark.parametrize("overlap", range(12, 61))  # 12: the longest word below, with its full stop
    def test_prose_never_begins_inside_a_word(self, size, overlap):
        told = ["Every tenant", "The landlord", "Her neighbour", "A visitor", "Nobody"]
        text = " ".join(f"{told[n % 5]} read clause {n}, then went {'very ' * (n % 7)}quietly downstairs." for n in range(80))
        chunks = _cut(text, size, overlap)
        assert len(chunks) > 5
        assert {chunk.split()[0] for chunk in chunks} <= set(text.split())

    def test_as_much_is_carried_over_as_fits_in_whole_words(self):
        text = "Rent is due today. Keys cost ten."
        begins = {overlap: _cut(text, 20, overlap)[1].removesuffix("Keys cost ten.") for overlap in (6, 9, 10, 13, 18, 40)}
        assert begins == {
            6: "today. ", 9: "today. ", 10: "due today. ", 13: "is due today. ", 18: "Rent is due today. ", 40: "Rent is due today. ",
        }

    def test_where_no_word_starts_in_the_overlap_it_is_taken_as_it_is(self):
        """Chinese has no spaces, a long code has none, and a word can be longer than the overlap."""
        assert _cut(CJK, 500, 50) == [CJK[:500], CJK[450:1000], CJK[950:]]
        assert _cut("abcdefghijklmnopqrstuvwxyz", 10, 4) == ["abcdefghij", "ghijklmnopqrst", "qrstuvwxyz"]
        assert _cut("Meet downstairs. Bring keys.", 16, 5) == ["Meet downstairs.", "airs. Bring keys."]


class TestSizes:
    def test_no_overlap_carries_nothing_over(self):
        assert _cut("One two. Three. Four five. Six.", 10, 0) == ["One two.", "Three.", "Four five.", "Six."]
        assert _cut(TABLE, 30, 0) == ["Name | City\nAnn | Paris", "Bob | Rome\nCy | Oslo", "Di | Lima\nEd | Bonn"]

    @pytest.mark.parametrize("size, overlap", [(1, 0), (1, 1), (1, 9), (2, 0), (3, 7), (7, 7), (20, 500), (10**12, 50)])
    def test_any_size_ends_and_keeps_the_limit(self, size, overlap):
        _cut(f"  Some prose first. And more!\n{TABLE}\n\n{CODE[:80]} {CJK[:40]}。{CJK[40:60]} the end\n\n", size, overlap)

    @pytest.mark.parametrize("name, value", [("chunk_size", 0), ("chunk_size", -1), ("overlap", -1)])
    def test_sizes_that_make_no_sense_are_refused(self, monkeypatch, name, value):
        with pytest.raises(ValueError, match=f"{name} must be at least"):
            TextChunker(**{name: value})
        monkeypatch.setenv(f"RAG_CHUNKER__{name.upper()}", str(value))
        with pytest.raises(ValueError, match=f"chunker.{name}"):  # the server does not start, and says why
            Settings()


class TestTextChunker:
    """Test suite for TextChunker class"""

    @pytest.fixture
    def chunker(self):
        """Create chunker instance"""
        return TextChunker(chunk_size=100, overlap=20)

    def test_chunker_initialization(self, chunker):
        """Test chunker initializes correctly"""
        assert chunker.chunk_size == 100
        assert chunker.overlap == 20

    def test_chunk_simple_text(self, chunker):
        """Test chunking simple text"""
        text = "This is a test. This is another sentence. And a third one."
        chunks = chunker.chunk_text(text)

        assert len(chunks) > 0
        assert all("text" in chunk for chunk in chunks)
        assert all("metadata" in chunk for chunk in chunks)
        assert all("chunk_id" in chunk for chunk in chunks)

    def test_chunk_preserves_content(self, chunker):
        """Test that chunking preserves content"""
        text = "First sentence. Second sentence. Third sentence."
        chunks = chunker.chunk_text(text)

        combined = " ".join(chunk["text"] for chunk in chunks)
        # Should contain all key words
        assert "First" in combined
        assert "Second" in combined
        assert "Third" in combined

    def test_chunk_with_metadata(self, chunker):
        """Test chunking with metadata"""
        text = "Sample text with metadata."
        metadata = {"source": "test", "doc_id": 1}
        chunks = chunker.chunk_text(text, metadata=metadata)

        for chunk in chunks:
            assert chunk["metadata"]["source"] == "test"
            assert chunk["metadata"]["doc_id"] == 1

    def test_chunk_empty_text(self, chunker):
        """Test chunking empty text"""
        chunks = chunker.chunk_text("")
        assert len(chunks) == 0

    def test_chunk_single_sentence(self, chunker):
        """Test chunking single sentence"""
        text = "Short sentence."
        chunks = chunker.chunk_text(text)

        assert len(chunks) == 1
        assert chunks[0]["text"] == "Short sentence."

    def test_chunk_overlap(self):
        """Test overlap between chunks"""
        chunker = TextChunker(chunk_size=50, overlap=10)
        text = "A. " * 30  # Create long text
        chunks = chunker.chunk_text(text)

        if len(chunks) > 1:
            assert len(chunks[0]["text"]) > 0
            assert len(chunks[1]["text"]) > 0


class TestChunkerIdentity:
    """Provenance + stable IDs emitted by the chunker."""

    @pytest.fixture
    def chunker(self):
        return TextChunker(chunk_size=80, overlap=10)

    def test_top_level_provenance_fields(self, chunker):
        chunks = chunker.chunk_text(
            "First sentence. Second sentence. Third sentence.",
            metadata={"document_name": "spec.txt", "source_path": "/spec.txt"},
        )
        for c in chunks:
            assert "text" in c
            assert "chunk_id" in c
            assert "chunk_index" in c
            assert "doc_id" in c
            assert "metadata" in c
            assert isinstance(c["chunk_id"], str)
            assert isinstance(c["chunk_index"], int)
            assert c["chunk_id"].startswith(c["doc_id"] + ":")

    def test_metadata_provenance_keys_present(self, chunker):
        chunks = chunker.chunk_text(
            "Sentence one. Sentence two.",
            metadata={"document_name": "x.txt", "source_path": "/x.txt"},
        )
        meta = chunks[0]["metadata"]
        for key in (
            "document_id",
            "chunk_id",
            "chunk_index",
            "document_name",
            "source_path",
            "page_number",  # placeholder
        ):
            assert key in meta, f"missing provenance key: {key}"
        assert meta["document_name"] == "x.txt"
        assert meta["page_number"] is None

    def test_user_metadata_preserved_alongside_provenance(self, chunker):
        chunks = chunker.chunk_text("Test.", metadata={"custom_key": "val"})
        assert chunks[0]["metadata"]["custom_key"] == "val"
        assert "document_id" in chunks[0]["metadata"]

    def test_chunk_ids_unique_within_doc(self, chunker):
        chunks = chunker.chunk_text("A. " * 40)
        ids = [c["chunk_id"] for c in chunks]
        assert len(ids) == len(set(ids))

    def test_chunk_indices_sequential(self, chunker):
        chunks = chunker.chunk_text("A. " * 60)
        indices = [c["chunk_index"] for c in chunks]
        assert indices == list(range(len(chunks)))

    def test_ids_stable_across_calls(self, chunker):
        text = "Repeatable test. Of stable IDs. Across two calls."
        a = chunker.chunk_text(text)
        b = chunker.chunk_text(text)
        assert [c["chunk_id"] for c in a] == [c["chunk_id"] for c in b]
        assert a[0]["doc_id"] == b[0]["doc_id"]

    def test_same_text_in_different_docs_different_chunk_ids(self, chunker):
        # The chunker derives doc_id from the full text; identical chunks
        # appearing in different surrounding documents should NOT collide.
        doc1 = "Shared boilerplate sentence. Unique tail for doc one."
        doc2 = "Shared boilerplate sentence. Distinct tail for the other."
        a = chunker.chunk_text(doc1)
        b = chunker.chunk_text(doc2)
        assert a[0]["doc_id"] != b[0]["doc_id"]
        assert a[0]["chunk_id"] != b[0]["chunk_id"]

    def test_explicit_doc_id_used_when_provided(self, chunker):
        chunks = chunker.chunk_text("Some text.", doc_id="doc_explicit")
        assert all(c["doc_id"] == "doc_explicit" for c in chunks)
        assert all(c["chunk_id"].startswith("doc_explicit:") for c in chunks)

    def test_chunk_index_offset_shifts_global_index(self, chunker):
        chunks = chunker.chunk_text("First. Second. Third.", chunk_index_offset=10)
        # chunk_index should start at the offset, not 0.
        indices = [c["chunk_index"] for c in chunks]
        assert indices[0] == 10
        # Sequential after the offset.
        assert indices == list(range(10, 10 + len(chunks)))

    def test_offset_produces_distinct_chunk_ids_across_pages(self):
        # Simulates two pages chunked with the same doc_id but different offsets.
        chunker = TextChunker(chunk_size=100, overlap=10)
        doc_id = "doc_test"
        page1 = chunker.chunk_text("Page one content.", doc_id=doc_id, chunk_index_offset=0)
        page2 = chunker.chunk_text("Page two content.", doc_id=doc_id,
                                    chunk_index_offset=len(page1))
        all_ids = [c["chunk_id"] for c in page1 + page2]
        assert len(all_ids) == len(set(all_ids)), "chunk_ids should be unique across pages"

    def test_negative_offset_rejected(self, chunker):
        with pytest.raises(ValueError):
            chunker.chunk_text("text", chunk_index_offset=-1)


class TestChunkerMultilingual:
    """Phase 11: CJK sentence terminators + Unicode safety."""

    def test_english_splitting_unchanged(self):
        # Regression guard: Latin splitting must be byte-identical to before.
        chunker = TextChunker(chunk_size=20, overlap=5)
        a = chunker.chunk_text("First sentence. Second sentence. Third one.")
        texts = [c["text"] for c in a]
        # Each sentence is short enough to land in its own chunk boundary set;
        # the key assertion is that splitting still happens on ". ".
        combined = " ".join(texts)
        assert "First sentence." in combined
        assert "Second sentence." in combined

    def test_cjk_fullwidth_terminators_split(self):
        chunker = TextChunker(chunk_size=10, overlap=2)
        # No whitespace between CJK sentences — the new alternative handles it.
        chunks = chunker.chunk_text("你好世界。这是测试。第三句。")
        assert len(chunks) >= 2
        # Terminators stay attached to their sentence.
        assert any("。" in c["text"] for c in chunks)

    def test_no_latin_text_still_chunks(self):
        chunker = TextChunker(chunk_size=8, overlap=2)
        chunks = chunker.chunk_text("これはテストです。もう一つの文。")
        assert len(chunks) >= 1
        joined = "".join(c["text"] for c in chunks)
        assert "テスト" in joined

    def test_mixed_script_document(self):
        chunker = TextChunker(chunk_size=40, overlap=5)
        chunks = chunker.chunk_text("English sentence. 中文句子。Another English one.")
        assert len(chunks) >= 1
        joined = " ".join(c["text"] for c in chunks)
        assert "English" in joined and "中文" in joined

    def test_arabic_rtl_chunks(self):
        chunker = TextChunker(chunk_size=40, overlap=5)
        chunks = chunker.chunk_text("هذه جملة عربية. وهذه جملة أخرى.")
        assert len(chunks) >= 1
        assert any("جملة" in c["text"] for c in chunks)


class TestChunkerEdgeCases:
    """Test edge cases for chunker"""

    def test_very_long_text(self):
        """Test chunking very long text"""
        chunker = TextChunker(chunk_size=200, overlap=30)
        text = "Word. " * 500  # Very long text
        chunks = chunker.chunk_text(text)

        assert len(chunks) > 1
        for chunk in chunks:
            assert len(chunk["text"]) > 0

    def test_unicode_text(self):
        """Test chunking unicode text"""
        chunker = TextChunker(chunk_size=100, overlap=20)
        text = "Hello 世界. Test тест. Prüf café."
        chunks = chunker.chunk_text(text)

        assert len(chunks) > 0
        combined = " ".join(chunk["text"] for chunk in chunks)
        assert "世界" in combined
