import type { WrittenChapter } from "@/lib/learn/course";
import { either, more, stageHref } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "ingestion",
  term: "ingestion",
  line: "If text never makes it out of a file, no search will find it.",
  able: "check what a PDF, scan or office file loses on the way in.",
  head: {
    title: "Document ingestion for RAG, explained",
    description: "How files become text for RAG: the text layer of a PDF, columns and tables, OCR for scans, cleaning, metadata, de-duplication, checks and re-indexing.",
  },
  about: "ingestion",
  sections: [
    {
      id: "right",
      title: "What a reader has to get right",
      blocks: [
        {
          type: "p",
          text: "A page may be stored as letters with their positions, as a bundle of small files, or as a picture. A *loader* (or *parser*) turns it into plain text, and every later step works on that text alone. A line lost here cannot be found later.",
        },
        { type: "p", text: "Four things can go wrong, usually with no warning:" },
        {
          type: "ways",
          ways: [
            { name: "Words are missing", text: "A scanned page is a picture, so you get no text from it." },
            { name: "Words are in the wrong order", text: "Two columns get read straight across, or table cells run together, and the text comes out scrambled." },
            { name: "The structure is gone", text: "Headings turn into ordinary lines, and numbers lose their column names." },
            { name: "Too much is there", text: "A header repeated on every page, or the menu around a web page." },
          ],
        },
        { type: "step", id: "read" },
        {
          type: "sum",
          costs: "Reading costs hardly anything when a file holds its text as text. Scans and hard layouts need a model of their own.",
        },
      ],
    },
    {
      id: "pdf",
      title: "PDF: lines, columns, tables",
      blocks: [
        {
          type: "p",
          text: "A PDF records where each letter sits on the page. Words, paragraphs and the order of two columns are not stored, so [a program has to work them out](https://pypdf.readthedocs.io/en/stable/user/extract-text.html) from the positions.",
        },
        { type: "figure", of: "reading-order", caption: "A made-up two-column page, read two ways. Only the second keeps the sentence about the garden whole." },
        {
          type: "ways",
          ways: [
            { name: "By the letters", term: "text layer", text: "Joins letters by their positions. Fast, needs no model, and fine for a single column.", costs: "Sometimes the column order, and most of what a table means." },
            { name: "By the layout", term: "layout analysis", text: "A model finds the blocks on the page, their reading order and the cells of tables. [Docling](https://docling-project.github.io/docling/) and [Unstructured](https://docs.unstructured.io/open-source/core-functionality/partitioning) do this.", costs: "Models of its own, and their time for every page." },
          ],
        },
        {
          type: "p",
          text: "To see which you need, add a file with a table and a two-column page and read its passages. A sentence that jumps subject halfway means the order is wrong.",
        },
        { type: "note", title: "What a table loses", text: "Even in the right order, a table comes out as a row of numbers. Their position showed which column they were in, and plain text has no positions." },
        {
          type: "sum",
          without: "Skip layout analysis when your PDFs are plain text in one column.",
          here: "This site reads the text layer with pypdf, page by page, with no layout analysis.",
        },
      ],
    },
    {
      id: "scans",
      title: "Scans: text recognition (OCR)",
      blocks: [
        {
          type: "p",
          text: "A scanned page is a picture, even when it looks like text. OCR (optical character recognition) reads the letters out of it.",
        },
        {
          type: "p",
          text: "The sharper the scan, the better. [Tesseract](https://tesseract-ocr.github.io/tessdoc/ImproveQuality.html), an OCR program, works best from 300 dots an inch. Its mistakes look like real words, such as an l for a 1. In prose that hardly matters, but word search will miss a misread name or number.",
        },
        { type: "note", title: "Is it a scan?", text: "Try to select a line with the mouse. If you can copy the words, the file has its text and needs no OCR." },
        {
          type: "sum",
          costs: "OCR needs a program, takes time on every page and makes mistakes that nothing marks.",
          here: "On this site, scanned pages in a PDF are not read, and the file’s page says how many pages had text. A server with Tesseract can read pictures of text, and the hosted site has none.",
        },
      ],
    },
    {
      id: "kinds",
      title: "Office files, web pages, code, tables",
      blocks: [
        { type: "p", text: "Word, HTML and Markdown files mark what is a heading or a table. Check that your loader keeps that." },
        {
          type: "ways",
          ways: [
            { name: "Word, slides, spreadsheets", term: "office files", text: "Headings, lists and cells are marked, so nothing is guessed. Keep the headings and you can [cut by them](learn:step-cut) later." },
            { name: "Markdown and plain text", text: "Markdown marks headings with `#`. Plain text only has empty lines, so keep them." },
            { name: "Web pages", term: "HTML", text: "The text sits among menus, banners and scripts. Use the tags to keep headings and lists, and drop the rest." },
            { name: "Program code", text: "Code has no sentences. It is best cut between functions, or at least between blocks of lines." },
            { name: "Tables and databases", term: "table linearization", text: "Each row becomes a line of text. Put the column name before each value, so “Room: attic, rent: due monthly” makes sense on its own where “attic, monthly” does not." },
          ],
        },
        {
          type: "sum",
          costs: "Every kind of file needs its own reader, and repeating column names makes a table longer, so it comes to more passages.",
          without: "Add only the file types you need, since each loader is one more thing that can lose text.",
          here: either("This site reads PDF, Word, Excel, CSV and TSV, JSON, SQLite, Markdown and plain text. The headings of a Word file become plain lines, and its tables come after all of its other text. Of a database, up to {site/rows_of_a_table:count} rows of each table are read. There is no reader for web pages, slides or e-mail.", "This site reads PDF, Word, Excel, CSV, TSV, JSON, SQLite, Markdown and plain text, with up to {site/rows_of_a_table:count} rows of each database table. There is no reader for web pages, slides or e-mail. Word headings become plain lines, and Word tables land after the rest of the text. In Build, [Cutting into passages](build:cutting) can cut at headings (“By headings”), and [Cleaning the text](build:cleaning) has “Repeat the column names” for tables."),
        },
      ],
    },
    {
      id: "cleaning",
      title: "Cleaning the text: normalization",
      blocks: [
        {
          type: "p",
          text: "Text that looks the same can be stored differently. An é can be one character or an e plus an accent, and word search treats those as different words. So clean the text before cutting and searching it:",
        },
        {
          type: "ways",
          ways: [
            { name: "Tidy the text", term: "normalization", text: "Puts each character into one form, collapses spaces and rejoins words split at line ends." },
            { name: "Drop repeated lines", term: "boilerplate removal", text: "Drops lines found on most pages (headers, page numbers) that would otherwise make passages look alike." },
            { name: "Repeat the column names", term: "table linearization", text: "Writes the name of the column before each value of a table, as above.", costs: "Longer rows." },
            { name: "Hide personal details", term: "PII redaction", text: "Masks e-mail addresses, phone numbers and card numbers. Rules only catch common formats, and [the makers of one such program](https://presidio.dataprivacystack.org/) warn that it misses things." },
          ],
        },
        {
          type: "p",
          text: "Clean the copy you search, but show the original, so that answers quote the file as it was written.",
        },
        { type: "note", title: "Not every form is harmless", text: "NFKC, the strongest Unicode normalization, turns a small raised 5 into a plain 5. [The Unicode report](https://unicode.org/reports/tr15/) warns against applying it blindly." },
        {
          type: "sum",
          costs: "Cleaning needs no model and hardly any time, but a rule that fits one file badly can delete text that mattered.",
          without: "Turn on only the rules your files need. Look at the passages first, and clean what you see.",
          here: either("Here passages keep the text as it was read. Characters and spaces are brought to one form only where texts are compared, to recognise a file that is added again and for word search.", "Here passages keep the text as it was read. Characters and spaces are normalised only for word search and to spot a file added again. Build’s [Cleaning the text](build:cleaning) has all four."),
        },
      ],
    },
    {
      id: "metadata",
      title: "Facts about a file: metadata",
      blocks: [
        {
          type: "p",
          text: "“It ends after two years” means little without knowing which contract. So each passage keeps *metadata*, such as the file name, page and date. With it you can [search only some files](/learn/search#filters), say where an answer came from, and hide passages from people who should not see them.",
        },
        {
          type: "ways",
          ways: [
            { name: "From the file", term: "document metadata", text: "The title, the author and the date that many files carry, what kind of file it is, and when it was added. Look at them before you rely on them: many titles are only the name of an old draft." },
            { name: "Found in the text", term: "metadata extraction", text: "Years, names or numbers that stand in a passage, found by patterns or by a model. A question about one year can then look at the passages that name it.", costs: "Nothing with patterns. With a model, a call for every file at least." },
            { name: "Your own labels", term: "tags", text: "Someone adds what no program can know, such as “signed” or “out of date”.", costs: "The work of whoever adds the file." },
          ],
        },
        {
          type: "sum",
          costs: "Metadata is cheap to keep. A wrong fact is worse than a missing one, because a filter trusts it.",
          without: "With one file, or files all from one source, there is nothing to tell apart, so skip it.",
          here: either("A passage keeps the name of its file, its page or sheet, and when the file was added. The title and the author that a PDF or a Word file carries are not searched.", "A passage keeps the name of its file, its page or sheet, and when the file was added. In Build, the stage [Facts about a file](build:facts) says what else is known, and the stage [Searching](build:searching) can keep a pipeline to passages with a certain fact, such as “Only these kinds of file” or “Only passages that name a certain year”. The title and the author that a PDF or a Word file carries are not searched there either."),
        },
      ],
    },
    {
      id: "twice",
      title: "The same text twice: de-duplication",
      blocks: [
        {
          type: "p",
          text: "Three versions of a contract share most paragraphs. Ask about one and the top three results are the same text, which crowds out everything else.",
        },
        {
          type: "ways",
          ways: [
            { name: "Exact copies", term: "exact de-duplication", text: "Identical texts are found by comparing a short number worked out from each (a *hash*). An answer can then cite only one of the two places." },
            { name: "Near copies", term: "near-duplicate detection", text: "Compares the groups of words two passages share, so a changed word or two leaves most groups the same. For very large sets, [MinHash](https://ekzhu.com/datasketch/lsh.html) avoids comparing every pair.", costs: "Comparing the passages in pairs." },
          ],
        },
        {
          type: "p",
          text: "How alike should count as a copy? Two passages can share eighteen of their twenty word groups and still differ in what matters, as with “the rent is 900 euros” and “the rent is 950 euros”. Those are near copies, and only one of them is true today.",
        },
        {
          type: "sum",
          costs: "Finding copies takes little time. The risk is hiding the one passage that differs where it counts.",
          here: either("On this site, a whole file that is added again is recognised by its text and stored once. A paragraph that stands in two files is kept twice, on purpose, so that an answer can cite either.", "On this site, a whole file that is added again is recognised by its text and stored once. A paragraph that stands in two files is kept and searched twice, on purpose, so that an answer can cite either. In Build, the stage [The same text twice](build:copies) has “Exact copies” and “Near copies”, with which a pipeline searches only one of them. Passages with different numbers in them are never taken for copies there."),
        },
      ],
    },
    {
      id: "checks",
      title: "Checking what came in",
      blocks: [
        {
          type: "p",
          text: "A search never says something is missing. It returns the best of what there is. Check each new kind of file once, before you rely on it:",
        },
        {
          type: "list",
          items: [
            "How many pages had text? If some had none, they are blank or scanned.",
            "How many passages came out? Very few from a long file means that much was not read.",
            "Are there characters that nobody typed, such as empty boxes or question marks?",
            "Are there passages that are only numbers, or a dotted contents page? They get found, and they answer nothing.",
            "Is there hidden text, such as white on white? The chat model reads it too, and [OWASP](https://genai.owasp.org/llmrisk/llm082025-vector-and-embedding-weaknesses/) counts it among the risks of RAG.",
          ],
        },
        {
          type: "sum",
          costs: "Checking takes a few minutes for each new kind of file.",
          without: "Always check the first file of a kind.",
          here: "When you add a file, the site tells you what it could not read and why. It says so only once. The file’s page shows all its passages.",
        },
      ],
    },
    {
      id: "changes",
      title: "When a file changes: re-indexing",
      blocks: [
        {
          type: "p",
          text: "Edit a file and it has to be read again, or answers keep quoting the old text. The simple way is to redo all its passages. But most of it has not changed, and making vectors is the slow part.",
        },
        {
          type: "ways",
          ways: [
            { name: "Replace the old one", term: "incremental re-indexing", text: "The new file replaces the earlier one of the same name. Hashes show which passages changed, and only those get new vectors.", costs: "Vectors for the changed passages." },
            { name: "Keep both", text: "The changed file is added beside the earlier one, and both are searched. This is right where the old version still holds, as with contracts. An answer then has to say which of the two it is from." },
            { name: "Follow the source", term: "change data capture", text: "A database can log every changed row, and a tool such as [Debezium](https://debezium.io/documentation/reference/stable/index.html) reads that log and passes changes on, so nobody has to upload anything.", costs: "A service that runs all the time." },
          ],
        },
        {
          type: "p",
          text: "Deleting matters too. A deleted file has to disappear from the passages, the vectors and the word list.",
        },
        {
          type: "sum",
          without: "For a few files, adding them again is simpler and quick enough.",
          here: either("On this site, an edited file is added beside the old one, and both are searched until you delete one in Files. A file added again unchanged is recognised.", "On this site, an edited file is added beside the old one, and both are searched until you delete one in Files. A file added again unchanged is recognised. Pipelines work the same way, and [When a file changes](build:changed_file) in Build has nothing to set."),
        },
      ],
    },
  ],
  leavesOut: [
    "How the text is then divided: [Cutting into passages](learn:step-cut).",
    "How a passage becomes a vector and where it is kept: [Turn into vectors](learn:step-embed) and [Store for searching](learn:step-store).",
    "Sound, video and pictures without text in them. This site reads none of these.",
  ],
  tryIt: either(
    {
      text: "Add a PDF with a table or two columns. Open it, find a passage from it and check the word order. Then ask something that only the table answers.",
      href: "/files",
      label: "Go to Files",
    },
    {
      text: "Add a PDF with a table or two columns in [Files](/files). Find a passage from it and check the word order. Then in Build, under “Cleaning the text”, turn on “Tidy the text” or “Drop repeated lines”, pick the file and press “Show the cuts”. Did anything that mattered disappear?",
      href: stageHref("cleaning"),
      label: "Go to Build",
    },
  ),
  build: "What is put right in the text, which copies are left out, and which files are searched can be chosen there.",
  measured: {
    by: [],
    not: "Nothing in this chapter has been measured here, including how many more questions a better PDF reader would answer.",
  },
};
