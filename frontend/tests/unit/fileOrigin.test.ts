import { describe, expect, it } from "vitest";
import { fileOrigin, readingOf } from "@/components/files/origin";

describe("fileOrigin", () => {
  it("says where a file came from, and never names the server's upload folder", () => {
    expect(fileOrigin("/tmp/rag_upload_ab12cd34/Lease.pdf")).toBe("Uploaded");
    expect(fileOrigin("/tmp/old_upload_ab12cd34/Lease.pdf")).toBe("Uploaded"); // stored when the folder had another name
    expect(fileOrigin("/data/handbook/Lease.pdf")).toBe("/data/handbook/Lease.pdf");
    expect(fileOrigin(null)).toBe("Pasted text");
  });
});

describe("readingOf", () => {
  it("calls the pages of a file what they are, and says which of them are not counted", () => {
    expect(readingOf("pdf").page).toEqual({ name: "Page", notCounted: "Blank and scanned pages are not counted." });
    expect(readingOf("xlsx").page).toEqual({ name: "Sheet", notCounted: "Empty sheets are not counted." });
    expect(readingOf("sqlite").page).toEqual({ name: "Table" });
    expect(readingOf("docx").page).toBeUndefined();
  });

  it("says that pasted text was not read from a file", () => {
    expect(readingOf(null).how).toBe("This was typed or pasted in, so there was no file to read.");
  });

  it("names a format it has no words for", () => {
    expect(readingOf("epub")).toEqual({ how: "It was read as epub." });
  });
});
