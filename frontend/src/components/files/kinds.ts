import type { DocumentSummary } from "@/lib/api";

/** The kinds of files that are read here, by what their names end in. */
const KINDS: Readonly<Record<string, string>> = {
  pdf: "PDF", docx: "Word", xlsx: "Excel", xlsm: "Excel", csv: "CSV", tsv: "TSV", json: "JSON", md: "Notes", markdown: "Notes", mdown: "Notes",
  txt: "Text", text: "Text", log: "Text", db: "SQLite", sqlite: "SQLite", sqlite3: "SQLite",
  png: "Image", jpg: "Image", jpeg: "Image", tiff: "Image", tif: "Image", bmp: "Image", webp: "Image",
};
const ENDING = new RegExp(`\\.(${Object.keys(KINDS).join("|")})$`, "i");

/** The titles of the pasted texts in the library that end like the name of a file, as "Notes on report.pdf" does. */
let pasted: ReadonlySet<string> = new Set();

/**
 * Takes note of the pasted texts among `files`, whenever the library was read: text that was never a file has no path.
 * From a name alone nobody can tell, and most places that show one have nothing else.
 */
export function notePasted(files: DocumentSummary[]) {
  pasted = new Set(files.flatMap(({ source_path, document_name }) => (source_path === null && document_name && ENDING.test(document_name) ? [document_name] : [])));
}

const endingOf = (name: string) => (pasted.has(name) ? undefined : ENDING.exec(name)?.[1].toLowerCase());

/** What kind of file it is, by its name: "Tenancy agreement.pdf" is a PDF. Pasted text is text, whatever it is called. */
export function fileKind(name: string | null | undefined): string {
  return KINDS[endingOf(name ?? "") ?? "txt"];
}

/** The name people would say: "Tenancy agreement". Only the ending of a kind that is read here goes: "Release 2.10" has none. */
export function fileTitle(name: string | null | undefined): string {
  if (!name) return "Untitled file";
  const ending = endingOf(name);
  return (ending ? name.slice(0, -ending.length - 1) : name) || "Untitled file";
}
