import { describe, expect, it } from "vitest";
import { added, replaced } from "@/components/ingest/outcome";
import type { IngestionResponse } from "@/lib/api";

const answer = (files: number, chunks: number, chunks_replaced?: number): IngestionResponse => ({
  successes: Array.from({ length: files }, (_, i) => `${i}.txt`), failures: [], chunks, chunks_replaced, documents_ingested: 9, request_id: "r",
});

describe("what adding files came to", () => {
  it("is how many files and passages there are more", () => {
    expect(added(answer(1, 119))).toBe("Added 1 file, 119 passages.");
    expect(added(answer(3, 1))).toBe("Added 3 files, 1 passage.");
  });

  it("is nothing when no file was added, or when an older server found all of it there", () => {
    expect(added(answer(0, 0))).toBe("Nothing was added.");
    expect(added(answer(1, 0))).toBe("No new text was found, so nothing changed.");
  });

  it("does not count a copy of what was there, and says nothing where there is nothing else", () => {
    const already_here = [{ path: "1.txt", doc_id: "doc_1", document_name: "Tides.txt" }];
    expect(added({ ...answer(3, 5), already_here })).toBe("Added 2 files, 5 passages.");
    expect(added({ ...answer(1, 0), already_here })).toBeNull();
  });
});

describe("what the new passages take the place of", () => {
  it("is those of the same file, when it is cut differently now", () => {
    expect(replaced(answer(1, 119, 59))).toBe("They take the place of 59 older ones, because the file is now cut differently.");
    expect(replaced(answer(1, 1, 2))).toBe("It takes the place of 2 older ones, because the file is now cut differently.");
    expect(replaced(answer(1, 2, 1))).toBe("They take the place of 1 older one, because the file is now cut differently.");
  });

  it("does not say of several files that all of them were there", () => {
    expect(replaced(answer(3, 119, 59))).toBe("They take the place of 59 older ones, because files that were here already are now cut differently.");
  });

  it("is not mentioned when it is nothing, or when an older server does not say", () => {
    expect(replaced(answer(1, 119, 0))).toBeNull();
    expect(replaced(answer(1, 119))).toBeNull();
  });
});
