/** What is said of where a file came from and of how its text was taken out. */

/** Where a file came from, without the server's temporary upload folder. */
export function fileOrigin(path: string | null | undefined): string {
  return !path ? "Pasted text" : /[\\/][a-z]+_upload_\w{8}[\\/]/.test(path) ? "Uploaded" : path;
}

interface Reading {
  how: string;
  /** For a file with pages: what they are called, and which ones are not counted. */
  page?: { name: "Page" | "Sheet" | "Table"; notCounted?: string };
}

const PASTED: Reading = { how: "This was typed or pasted in, so there was no file to read." };

/** By the name of what read the file on the server (src/loaders). */
const READINGS: Record<string, Reading> = {
  pdf: {
    how: "Only the text on each page was read. Pictures, and any text in them, were skipped.",
    page: { name: "Page", notCounted: "Blank and scanned pages are not counted." },
  },
  docx: { how: "Paragraphs first, then tables, one line per row." },
  xlsx: { how: "Each sheet became a page of text, with a line for each row.", page: { name: "Sheet", notCounted: "Empty sheets are not counted." } },
  csv: { how: "Each row became a line of text, with “|” between its cells." },
  json: { how: "One line per name and value, sorted by name." },
  sqlite: { how: "Each table became its own page, with column names and up to 10,000 rows.", page: { name: "Table" } },
  text: { how: "Plain text, used as is." },
  markdown: { how: "It was read as plain text, Markdown symbols included." },
  image_ocr: { how: "Text read from the picture (OCR).", page: { name: "Page", notCounted: "Pages without letters are not counted." } },
};

/** How the text was taken out of a file. `format` is null for text that never was a file. */
export function readingOf(format: string | null): Reading {
  return format === null ? PASTED : READINGS[format] ?? { how: `It was read as ${format}.` };
}
