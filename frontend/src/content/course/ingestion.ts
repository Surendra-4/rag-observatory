import type { WrittenChapter } from "@/lib/learn/course";
import { NOT_YET, either, more, stageHref } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "ingestion",
  term: "ingestion",
  line: "A search can only find what was read out of a file. This chapter follows a file from what is stored on a disk to clean text with facts beside it, and shows what gets lost on the way.",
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
          text: "What looks like a page to you may be stored as letters with their places, as a bundle of small files, or as a picture. Something has to turn that into plain text (a *loader* or *parser*), and everything after it works on this text alone. A line that was lost here is in no passage, and no better search brings it back.",
        },
        { type: "p", text: "Four things can go wrong, and mostly nobody is told:" },
        {
          type: "ways",
          ways: [
            { name: "Words are missing", text: "A scanned page holds a picture of its text and gives nothing. The file is there, and a part of it cannot be found." },
            { name: "Words are in the wrong order", text: "Two columns are read straight across, or the cells of a table run into each other. Every word is there, and no sentence is." },
            { name: "The structure is gone", text: "A heading has become a line like any other, and a row of numbers has lost the names of its columns." },
            { name: "Too much is there", text: "The same header stands on every page, or a menu around the text of a web page." },
          ],
        },
        { type: "step", id: "read" },
        {
          type: "sum",
          costs: "Hardly anything where a file holds its text as text. Scans and difficult layouts need a model of their own.",
          without: "Text that you paste needs no reader.",
          here: "Each kind of file has a reader of its own. A file that could not be read, or only in part, is named when it is added.",
        },
      ],
    },
    {
      id: "pdf",
      title: "PDF: lines, columns, tables",
      blocks: [
        {
          type: "p",
          text: "A PDF says where each letter goes on the paper. It does not say which letters make a word, which lines a paragraph, or in what order to read two columns: [a program has to work that out](https://pypdf.readthedocs.io/en/stable/user/extract-text.html) from the places alone.",
        },
        { type: "figure", of: "reading-order", caption: "One made-up page in two columns, and the text that comes out of it in two ways. A search for the hours of the garden finds the second." },
        {
          type: "ways",
          ways: [
            { name: "By the letters", term: "text layer", text: "Takes the letters out and puts them together by their places. This is quick, needs no model, and suits a page in one column.", costs: "Now and then the order of columns, and most of what a table says." },
            { name: "By the layout", term: "layout analysis", text: "A model looks at the page and finds its blocks, the order to read them in, and the cells of its tables. [Docling](https://docling-project.github.io/docling/) and [Unstructured](https://docs.unstructured.io/open-source/core-functionality/partitioning) are programs that do this.", costs: "Models of its own, and their time for every page." },
          ],
        },
        {
          type: "p",
          text: "You need not guess which one you need. Add a file with a table and a page in two columns, and read the passages that come out. If a sentence jumps to another subject halfway, the order is wrong.",
        },
        { type: "note", title: "What a table loses", text: "Even in the right order, the cells of a table are only numbers in a row. Which column each stood in was told by its place, and a passage has no places." },
        {
          type: "sum",
          costs: "The first way next to nothing, the second a model that reads every page.",
          without: "If your PDFs are plain text in one column, the layout has nothing to add.",
          here: "This site goes by the letters, with a library called pypdf, one page at a time. It does not analyze the layout, and has not measured how much that would bring.",
        },
      ],
    },
    {
      id: "scans",
      title: "Scans: text recognition (OCR)",
      blocks: [
        {
          type: "p",
          text: "A scanned page is a picture. It can look like any other page and hold not one letter. Optical character recognition (OCR) reads the letters in a picture and writes them down.",
        },
        {
          type: "p",
          text: "It does this better the sharper the picture is: [Tesseract](https://tesseract-ocr.github.io/tessdoc/ImproveQuality.html), a program for it, works best from 300 dots an inch. Its mistakes look like words, such as an l in place of a 1. In running text that does little harm. In names and numbers it means that word search misses them.",
        },
        { type: "note", title: "Is it a scan?", text: "Try to mark a line of it with the mouse. If you can copy the words, the file has its text in it, and nothing has to be recognized." },
        {
          type: "sum",
          costs: "A program for it, time for every page, and mistakes that nobody marks.",
          without: "Leave it out for files that were written on a computer. Their text is there already, without mistakes.",
          here: "Scanned pages inside a PDF are not read: the file’s page says how many pages had text. Pictures of text can be read on a server that has Tesseract, and the hosted site does not have it.",
        },
      ],
    },
    {
      id: "kinds",
      title: "Office files, web pages, code, tables",
      blocks: [
        { type: "p", text: "Most other files say more about themselves than a PDF. The question is how much of that the reader keeps." },
        {
          type: "ways",
          ways: [
            { name: "Word, slides, spreadsheets", term: "office files", text: "They hold what is a heading, a list or a cell, so nothing has to be guessed. A reader that keeps the headings lets you [cut by them](learn:step-cut) later." },
            { name: "Markdown and plain text", text: "Markdown marks a heading with `#`. Plain text has empty lines and nothing more, and those are worth keeping." },
            { name: "Web pages", term: "HTML", text: "The text stands among menus, notices and scripts. The marks around it say what is a heading and what is a list, and the rest has to go." },
            { name: "Program code", text: "Code has no sentences. It is best cut between functions, or at least between blocks of lines." },
            { name: "Tables and databases", term: "table linearization", text: "Each row becomes a line of text. It says more with the name of the column before each value: “Room: attic, rent: due monthly” can be understood alone, and “attic, monthly” cannot." },
          ],
        },
        {
          type: "sum",
          costs: "A reader for every kind of file. Names of columns in every row make a table longer, so it comes to more passages.",
          without: "Do not add a kind of file for completeness. Each reader is one more thing that can lose text.",
          here: either(
            "PDF, Word, Excel, CSV and TSV, JSON, SQLite, Markdown and plain text are read. The headings of a Word file become plain lines, and its tables come after all of its other text. Of a database, up to {site/rows_of_a_table:count} rows of each table are read. There is no reader for web pages, slides or e-mail.",
            "PDF, Word, Excel, CSV and TSV, JSON, SQLite, Markdown and plain text are read. As the site does it, the headings of a Word file become plain lines. A pipeline from Build can cut at them, with “By headings” in the stage [Cutting into passages](build:cutting), and it can name the column before each value of a table, with “Repeat the column names” in the stage [Cleaning the text](build:cleaning). The tables of a Word file come after all of its other text. Of a database, up to {site/rows_of_a_table:count} rows of each table are read. There is no reader for web pages, slides or e-mail.",
          ),
        },
      ],
    },
    {
      id: "cleaning",
      title: "Cleaning the text: normalization",
      blocks: [
        {
          type: "p",
          text: "Two texts can look the same and be stored in different characters. An é may be one character, or an e with an accent after it. To a word search those are two words. So the text is put right before it is cut and searched:",
        },
        {
          type: "ways",
          ways: [
            { name: "Tidy the text", term: "normalization", text: "Brings each character to one form, makes single spaces, and joins words that a line end broke." },
            { name: "Drop repeated lines", term: "boilerplate removal", text: "Leaves out lines that stand on most pages of a file, such as a header or a page number. They would otherwise be in many passages and make them look alike." },
            { name: "Repeat the column names", term: "table linearization", text: "Writes the name of the column before each value of a table, as above.", costs: "Longer rows." },
            { name: "Hide personal details", term: "PII redaction", text: "Replaces e-mail addresses, phone numbers and card numbers. Rules find common forms only, and [the makers of one such program](https://presidio.dataprivacystack.org/) warn that it does not find everything." },
          ],
        },
        {
          type: "p",
          text: "Clean what is searched, and keep what is shown. An answer should quote a file in its own words, and a rule that was too eager should not have changed them.",
        },
        { type: "note", title: "Not every form is harmless", text: "Unicode has several ways to bring characters to one form. The strongest (NFKC) also makes a plain 5 out of a small raised one, and [its rules](https://unicode.org/reports/tr15/) warn against using it blindly." },
        {
          type: "sum",
          costs: "No model and hardly any time. A rule that fits one file badly can delete text that mattered.",
          without: "Leave out every rule that your files do not need. Look at the passages first, and clean what you see.",
          here: either(
            "The text of a passage stays as it was read. Characters and spaces are brought to one form only where texts are compared: to recognize a file that is added again, and for word search.",
            "As the site does it, the text of a passage stays as it was read. Characters and spaces are brought to one form only where texts are compared: to recognize a file that is added again, and for word search. In Build, the stage [Cleaning the text](build:cleaning) has all four of these, for the passages of a pipeline of your own. The text of your file is kept as it was read.",
          ),
        },
      ],
    },
    {
      id: "metadata",
      title: "Facts about a file: metadata",
      blocks: [
        {
          type: "p",
          text: "“It ends after two years” is of little use without the contract it is from. So a passage takes along what is known about it: the name of the file, the page, the date. This is called *metadata*, and it serves three ends. A search can be [kept to some files](/learn/search#filters), an answer can say where it is from, and a passage can be kept from people who may not read it.",
        },
        {
          type: "ways",
          ways: [
            { name: "From the file", term: "document metadata", text: "The title, the author and the date that many files carry, what kind of file it is, and when it was added. Look at them before you rely on them: many titles are only the name of an old draft." },
            { name: "Found in the text", term: "metadata extraction", text: "Years, names or numbers that stand in a passage, found by patterns or by a model. A question about one year can then look at the passages that name it.", costs: "Nothing with patterns. With a model, a call for every file at least." },
            { name: "Your own labels", term: "tags", text: "Somebody writes down what no program can know, such as “signed” or “out of date”.", costs: "The work of whoever adds the file." },
          ],
        },
        {
          type: "sum",
          costs: "Next to nothing to keep. A fact that is wrong is worse than one that is missing, because a filter believes it.",
          without: "With one file, or with files that all come from one place, there is nothing to tell apart.",
          here: either(
            "A passage keeps the name of its file, its page or sheet, and when the file was added. The title and the author that a PDF or a Word file carries are not searched.",
            "A passage keeps the name of its file, its page or sheet, and when the file was added. In Build, the stage [Facts about a file](build:facts) says what else is known, and the stage [Searching](build:searching) can keep a pipeline to passages with a certain fact, such as “Only these kinds of file” or “Only passages that name a certain year”. The title and the author that a PDF or a Word file carries are not searched there either.",
          ),
        },
      ],
    },
    {
      id: "twice",
      title: "The same text twice: de-duplication",
      blocks: [
        {
          type: "p",
          text: "Three versions of a contract share most of their paragraphs. Ask about one of these, and the first passages found are the same text three times. They fill the prompt, and what else there was to say is left out.",
        },
        {
          type: "ways",
          ways: [
            { name: "Exact copies", term: "exact de-duplication", text: "Two texts that are the same to the letter are found by a short number worked out from each (a *hash*). An answer can then cite only one of the two places." },
            { name: "Near copies", term: "near-duplicate detection", text: "Two passages are compared by the groups of words that both have. If one or two words of a long passage differ, most groups are shared. For very many passages there is [a shortcut called MinHash](https://ekzhu.com/datasketch/lsh.html), which spares comparing every pair.", costs: "Comparing the passages in pairs." },
          ],
        },
        {
          type: "p",
          text: "How alike is alike enough? Of two passages with twenty different groups of words between them, eighteen may stand in both. That makes them nine tenths alike. But the two groups that differ can be the ones that matter: “the rent is 900 euros” and “the rent is 950 euros” are near copies, and only one of them is true today.",
        },
        {
          type: "sum",
          costs: "Little time. The risk is to hide the one passage that differs where it counts.",
          without: "If each of your texts exists once, there is nothing to find.",
          here: either(
            "A whole file that is added again is recognized by its text and stored once. A paragraph that stands in two files is kept twice, on purpose: an answer can cite either.",
            "A whole file that is added again is recognized by its text and stored once. A paragraph that stands in two files is kept twice, on purpose: an answer can cite either. As the site does it, both are searched. In Build, the stage [The same text twice](build:copies) has “Exact copies” and “Near copies”, with which a pipeline searches only one of them. Passages with different numbers in them are never taken for copies there.",
          ),
        },
      ],
    },
    {
      id: "checks",
      title: "Checking what came in",
      blocks: [
        {
          type: "p",
          text: "A search gives no sign that something is missing. It finds the best of what is there. So look at every new kind of file once, before you ask it anything:",
        },
        {
          type: "list",
          items: [
            "How many pages had text? If some had none, they are blank or scanned.",
            "How many passages came out? Very few from a long file means that much was not read.",
            "Are there characters that nobody typed, such as empty boxes or question marks?",
            "Do some passages hold only numbers, or only a list of dots and page numbers? Those can be found, and they answer nothing.",
            "Is there text that a person would not see, such as white letters on white paper? [OWASP](https://genai.owasp.org/llmrisk/llm082025-vector-and-embedding-weaknesses/), which writes about the security of software, counts hidden text among the risks of RAG, because the chat model reads it too.",
          ],
        },
        {
          type: "sum",
          costs: "A few minutes for each kind of file, and most of the surprises later.",
          without: "Never leave it out for the first file of a kind.",
          here: "When a file is added, the site says what could not be read and why. It says so once and keeps no record of it. Afterward the page of the file shows its passages, all of them.",
        },
      ],
    },
    {
      id: "changes",
      title: "When a file changes: re-indexing",
      blocks: [
        {
          type: "p",
          text: "A file that was edited has to be read again, or answers go on quoting the old one. The simple way is to delete all of its passages and make them anew. But most of an edited file is as it was, and making vectors is the slow part.",
        },
        {
          type: "ways",
          ways: [
            { name: "Replace the old one", term: "incremental re-indexing", text: "The new file takes the place of the earlier one of the same name. Its passages are compared with the old ones by their hashes, and only those that changed are made anew.", costs: "Vectors for the changed passages." },
            { name: "Keep both", text: "The changed file is added beside the earlier one, and both are searched. This is right where the old version still holds, as with contracts. An answer then has to say which of the two it is from." },
            { name: "Follow the source", term: "change data capture", text: "A database can keep a log of every row that changed. A program such as [Debezium](https://debezium.io/documentation/reference/stable/index.html) reads that log and passes each change on, so nobody has to add anything.", costs: "A service that runs all the time." },
          ],
        },
        {
          type: "p",
          text: "Deleting is the other half. A file that is gone has to be gone from everything that was made of it: from the passages, the vectors and the list of words.",
        },
        {
          type: "sum",
          costs: "Vectors for what changed, instead of vectors for everything.",
          without: "For a few files, adding them again is simpler and quick enough.",
          here: more(
            "A file that is added again unchanged is recognized. One that was edited is added beside the earlier version, and both are searched until you delete one of them in Files.",
            "That is so for every pipeline as well: the stage [When a file changes](build:changed_file) in Build tells it, and has nothing to set.",
          ),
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
      text: "Add a PDF that has a table, or a page in two columns. Open the file, find a passage from there, and check the order of its words. Then ask something that only this table answers.",
      href: "/files",
      label: "Go to Files",
    },
    {
      text: "Add a PDF that has a table, or a page in two columns, in [Files](/files). Open the file, find a passage from there, and check the order of its words. Then open the stage “Cleaning the text” in Build, turn on “Tidy the text” or “Drop repeated lines”, choose the file and press “Show the cuts”. What is different now, and is anything gone that mattered?",
      href: stageHref("cleaning"),
      label: "Go to Build",
    },
  ),
  build: "What is put right in the text, which copies are left out, and which files are searched can be chosen there.",
  measured: {
    by: [],
    not: more(
      "Nothing in this chapter has been measured here. It says what is commonly done, what the pages it links to say, and what this site does. How many more questions a better reader of PDFs would answer is an open question.",
      NOT_YET,
    ),
  },
};
