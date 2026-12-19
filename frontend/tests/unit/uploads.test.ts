import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/errors";
import { combineResults, explainFailure, planUpload, REQUEST_BYTES, type PlannedRequest } from "@/lib/utils/uploads";

const MB = 1024 * 1024;

/** A file that says it is `size` bytes without holding them. */
function file(name: string, size: number): File {
  const f = new File(["x"], name);
  Object.defineProperty(f, "size", { value: size });
  return f;
}

const names = (requests: PlannedRequest[]) =>
  requests.map((r) => (r.kind === "parts" ? `parts:${r.file.name}` : r.files.map((f) => f.name).join("+")));

describe("planUpload", () => {
  it("sends everything in one request when the server is not hosted", () => {
    const files = [file("a", 1 * MB), file("big", 20 * MB), file("b", 3 * MB)];
    const plan = planUpload(files, { hosted: false, maxUploadBytes: null });
    expect(plan.tooBig).toEqual([]);
    expect(plan.requests).toEqual([{ kind: "files", files }]);
  });

  it("groups small files in the order chosen and sends big ones in parts", () => {
    const files = [
      file("a", 1 * MB), file("b", 2 * MB), file("big", 6 * MB), file("c", 1.5 * MB), file("d", 3 * MB), file("e", 0.5 * MB),
    ];
    const plan = planUpload(files, { hosted: true, maxUploadBytes: 32 * MB });
    expect(names(plan.requests)).toEqual(["a+b", "parts:big", "c", "d+e"]);
  });

  it("never puts more than the limit in one request, and keeps the small files in order", () => {
    // Sizes from 0 to 2.5 MB, spread so groups end at many different points.
    const files = Array.from({ length: 40 }, (_, i) => file(`f${i}`, ((i * 7919) % 2600) * 1024));
    const plan = planUpload(files, { hosted: true, maxUploadBytes: 32 * MB });
    for (const r of plan.requests) {
      expect(r.kind).toBe("files");
      if (r.kind === "files") expect(r.files.reduce((n, f) => n + f.size, 0)).toBeLessThanOrEqual(REQUEST_BYTES);
    }
    expect(plan.requests.flatMap((r) => (r.kind === "files" ? r.files : []))).toEqual(files);
    expect(plan.requests.length).toBeGreaterThan(1);
  });

  it("sends a file of exactly the request limit on its own, and one byte more in parts", () => {
    const exact = file("exact", REQUEST_BYTES);
    const over = file("over", REQUEST_BYTES + 1);
    const tiny = file("tiny", 1);
    const plan = planUpload([tiny, exact, over], { hosted: true, maxUploadBytes: 32 * MB });
    expect(names(plan.requests)).toEqual(["tiny", "exact", "parts:over"]);
  });

  it("refuses files over the server's limit, in either mode, and sends the rest", () => {
    const limit = 32 * MB;
    const files = [file("huge", 41 * MB), file("a", 1 * MB), file("atLimit", limit), file("justOver", limit + 1)];
    for (const hosted of [true, false]) {
      const plan = planUpload(files, { hosted, maxUploadBytes: limit });
      expect(plan.tooBig.map((f) => f.name)).toEqual(["huge", "justOver"]);
      expect(names(plan.requests)).toEqual(hosted ? ["a", "parts:atLimit"] : ["a+atLimit"]);
    }
  });

  it("refuses nothing while the server's limit is unknown", () => {
    const plan = planUpload([file("huge", 100 * MB)], { hosted: true });
    expect(plan.tooBig).toEqual([]);
    expect(names(plan.requests)).toEqual(["parts:huge"]);
  });

  it("plans nothing for no files", () => {
    for (const hosted of [true, false]) {
      expect(planUpload([], { hosted, maxUploadBytes: 32 * MB })).toEqual({ tooBig: [], requests: [] });
    }
  });
});

describe("combineResults", () => {
  const result = (successes: string[], chunks: number, documents_ingested: number) => ({
    successes, failures: successes.length ? [] : [{ path: "bad.pdf", reason: "No text" }], chunks, documents_ingested, request_id: `r${chunks}`,
  });

  it("adds up the passages and lists every file, keeping the library totals from the last", () => {
    expect(combineResults([result(["a.txt", "b.txt"], 4, 2), result([], 0, 2), result(["c.pdf"], 9, 3)])).toEqual({
      successes: ["a.txt", "b.txt", "c.pdf"],
      failures: [{ path: "bad.pdf", reason: "No text" }],
      chunks: 13,
      documents_ingested: 3,
      request_id: "r9",
    });
  });

  it("is nothing when nothing was added", () => {
    expect(combineResults([])).toBeNull();
  });
});

describe("explainFailure", () => {
  const offline = new ApiError({ status: 0, code: "network_error", message: "Network error: Failed to fetch" });
  const RETRY = "Add to the library";

  it("says which file did not finish, and what to do, when the connection drops", () => {
    const e = explainFailure(offline, [file("Boiler manual.pdf", 20 * MB)], RETRY);
    expect(e.message).toBe("Boiler manual.pdf did not finish uploading. Check your connection, then press “Add to the library” to try again.");
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 0, code: "network_error" });
  });

  it("names the first of several files and counts the rest", () => {
    expect(explainFailure(offline, [file("a.txt", 1), file("b.txt", 1), file("c.txt", 1)], RETRY).message)
      .toBe("a.txt and 2 other files did not finish uploading. Check your connection, then press “Add to the library” to try again.");
  });

  it("keeps the server's message and its reference, with the file's name in front", () => {
    const busy = new ApiError({ status: 429, code: "too_many_requests", message: "Earlier uploads are still waiting to finish.", requestId: "req-7", details: { n: 1 } });
    const e = explainFailure(busy, [file("Boiler manual.pdf", 20 * MB)], RETRY);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({
      message: "Boiler manual.pdf: Earlier uploads are still waiting to finish.", status: 429, code: "too_many_requests", requestId: "req-7", details: { n: 1 },
    });
  });

  it("does not name the file twice, or name one of several", () => {
    const tooBig = new ApiError({ status: 400, code: "bad_request", message: "Boiler manual.pdf is 41 MB. This server takes files up to 32 MB." });
    expect(explainFailure(tooBig, [file("Boiler manual.pdf", 41 * MB)], RETRY).message).toBe(tooBig.message);
    const full = new ApiError({ status: 507, code: "insufficient_storage", message: "The library is full." });
    expect(explainFailure(full, [file("a.txt", 1), file("b.txt", 1)], RETRY).message).toBe("The library is full.");
  });

  it("handles errors that are not from the server", () => {
    expect(explainFailure(new Error("Out of memory"), [file("a.txt", 1)], RETRY).message).toBe("a.txt: Out of memory");
    expect(explainFailure("odd", [file("a.txt", 1)], RETRY).message).toBe("a.txt: odd");
  });
});
