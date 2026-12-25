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
    how: "The text of each page was taken out. Pictures are not read, and neither is text inside them.",
    page: { name: "Page", notCounted: "Blank and scanned pages are not counted." },
  },
  docx: { how: "All its paragraphs were taken first, then its tables, with a line for each row." },
  xlsx: { how: "Each sheet became a page of text, with a line for each row.", page: { name: "Sheet", notCounted: "Empty sheets are not counted." } },
  csv: { how: "Each row became a line of text, with “|” between its cells." },
  json: { how: "Its names and values were written out as text, a line for each, with the names in alphabetical order." },
  sqlite: { how: "Each table became a page of text: the names of its columns, then a line for each row, up to 10,000 rows.", page: { name: "Table" } },
  text: { how: "It is plain text, so it was taken as it is." },
  markdown: { how: "It was taken as plain text, so the signs that mark headings and lists are in it too." },
  image_ocr: { how: "The letters in the picture were turned into text.", page: { name: "Page", notCounted: "Pages without letters are not counted." } },
};

/** How the text was taken out of a file. `format` is null for text that never was a file. */
export function readingOf(format: string | null): Reading {
  return format === null ? PASTED : READINGS[format] ?? { how: `It was read as ${format}.` };
}
