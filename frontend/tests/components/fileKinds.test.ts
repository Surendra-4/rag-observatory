import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { fileKind, fileTitle, notePasted } from "@/components/files/kinds";
import type { DocumentSummary } from "@/lib/api";

const stored = (document_name: string, source_path: string | null): DocumentSummary => ({ doc_id: document_name, document_name, source_path, chunk_count: 1 });
afterEach(() => notePasted([]));

it.each([
  ["Release 2.10", "Release 2.10"], ["Meeting with Dr.Smith", "Meeting with Dr.Smith"], ["v1.2.final", "v1.2.final"], ["Report.PDF", "Report"],
  ["Release 2.10.docx", "Release 2.10"], ["Notes.old", "Notes.old"], [".txt", "Untitled file"], [null, "Untitled file"],
])("takes only the ending of a kind that is read here off a title: %s", (name, title) => {
  expect(fileTitle(name)).toBe(title);
});

it("shows the title of a pasted text as it was typed, though it ends like a file", () => {
  notePasted([stored("Notes on report.pdf", null), stored("Lease.pdf", "/tmp/rag_upload_ab12cd34/Lease.pdf"), stored("Release 2.10", null)]);
  expect([fileTitle("Notes on report.pdf"), fileKind("Notes on report.pdf")]).toEqual(["Notes on report.pdf", "Text"]);
  expect([fileTitle("Lease.pdf"), fileKind("Lease.pdf")]).toEqual(["Lease", "PDF"]);
});

it("knows the kind of every file that can be added, so that none is called a text that is none", () => {
  const picker = readFileSync(path.resolve(process.cwd(), "src/components/ingest/DropZone.tsx"), "utf8");
  const accepted = [.../SUPPORTED_EXTENSIONS = \[([^\]]*)\]/.exec(picker)![1].matchAll(/"(\.\w+)"/g)].map(([, extension]) => extension);
  expect(accepted.length).toBeGreaterThan(10);
  expect(accepted.filter((extension) => fileKind(`a${extension}`) === "Text")).toEqual([".txt", ".log", ".text"].filter((text) => accepted.includes(text)));
});
