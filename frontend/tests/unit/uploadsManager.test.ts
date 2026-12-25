import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, ingestApi, type IngestionResponse } from "@/lib/api";
import type { IngestJob } from "@/lib/api/ingest";
import { AGAIN_MS, CLEAR_MS, heldBack, POLL_MS, seenKey, UploadsManager } from "@/lib/uploads/manager";

const file = (name: string) => new File(["x"], name);
const added = (successes: string[], failures: IngestionResponse["failures"] = []): IngestionResponse => ({
  successes, failures, chunks: 3 * successes.length, documents_ingested: successes.length, request_id: "r",
});
const job = (over: Partial<IngestJob> = {}): IngestJob => ({
  job_id: "job_1", status: "running", message: "Reading 1 file", files: ["a.txt"], result: null, error: null, created_at: 1, finished_at: null, ...over,
});

let manager: UploadsManager;
const only = () => manager.getSnapshot()[0];

beforeEach(() => {
  vi.useFakeTimers();
  manager = new UploadsManager("u");
});

afterEach(() => {
  manager.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("following a job on the server", () => {
  it("says so when the server lost the job, and keeps the file for another try", async () => {
    vi.spyOn(ingestApi, "ingestFiles").mockResolvedValue({ job: job(), request_id: "r" });
    vi.spyOn(ingestApi, "getIngestJob").mockRejectedValue(new ApiError({ status: 404, code: "not_found", message: "No such job." }));
    manager.add([{ kind: "files", files: [file("a.txt")] }], { reset: false, share: false });
    await vi.advanceTimersByTimeAsync(POLL_MS);

    expect(only()).toMatchObject({ status: "failed", left: ["a.txt"], retryable: true });
    expect(only().error?.message).toBe("a.txt: The server restarted before these files were added.");
  });

  it("keeps asking while the server cannot be reached, and says so", async () => {
    vi.spyOn(ingestApi, "ingestFiles").mockResolvedValue({ job: job(), request_id: "r" });
    vi.spyOn(ingestApi, "getIngestJob")
      .mockRejectedValueOnce(new ApiError({ status: 0, code: "network_error", message: "Network error: Failed to fetch" }))
      .mockResolvedValue({ job: job({ status: "succeeded", result: added(["a.txt"]) }), request_id: "r" });
    manager.add([{ kind: "files", files: [file("a.txt")] }], { reset: false, share: false });
    await vi.advanceTimersByTimeAsync(POLL_MS);

    expect(only()).toMatchObject({ status: "reading", jobMessage: "The server can’t be reached. Still trying." });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(only()).toMatchObject({ status: "done", result: added(["a.txt"]) });
  });

  it("does not blame the connection when the server answers with an error", async () => {
    vi.spyOn(ingestApi, "ingestFiles").mockResolvedValue({ job: job(), request_id: "r" });
    vi.spyOn(ingestApi, "getIngestJob").mockRejectedValue(new ApiError({ status: 500, message: "Something went wrong." }));
    manager.add([{ kind: "files", files: [file("a.txt")] }], { reset: false, share: false });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(only()).toMatchObject({ status: "reading", jobMessage: "The server has a problem. Still trying." });
  });
});

describe("finding the jobs again after a reload", () => {
  const failed = (status: number) => new ApiError({ status, message: "No answer." });

  it("asks again until the server answers, and shows them then", async () => {
    const list = vi.spyOn(ingestApi, "listIngestJobs")
      .mockRejectedValueOnce(failed(0)).mockRejectedValueOnce(failed(503)).mockResolvedValue({ jobs: [job()], request_id: "r" });
    void manager.restore();
    await vi.advanceTimersByTimeAsync(AGAIN_MS[0]);
    expect(list).toHaveBeenCalledTimes(2);
    expect(manager.getSnapshot()).toEqual([]);
    await vi.advanceTimersByTimeAsync(AGAIN_MS[1]);
    expect(only()).toMatchObject({ job: "job_1", names: ["a.txt"], status: "reading" });
  });

  it("does not ask again when it was refused, or after it was stopped", async () => {
    const list = vi.spyOn(ingestApi, "listIngestJobs").mockRejectedValue(failed(403));
    await manager.restore();
    await vi.advanceTimersByTimeAsync(AGAIN_MS[0]);
    expect(list).toHaveBeenCalledTimes(1);

    list.mockRejectedValue(failed(500));
    void manager.stop();
    manager.start();
    void manager.restore();
    await vi.advanceTimersByTimeAsync(0);
    void manager.stop();
    await vi.advanceTimersByTimeAsync(AGAIN_MS[0]);
    expect(list).toHaveBeenCalledTimes(2);
  });
});

describe("once a batch has ended", () => {
  it("clears it after a while when everything went in", async () => {
    vi.spyOn(ingestApi, "ingestFiles").mockResolvedValue(added(["a.txt"]));
    manager.add([{ kind: "files", files: [file("a.txt")] }], { reset: false, share: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(only().status).toBe("done");

    await vi.advanceTimersByTimeAsync(CLEAR_MS);
    expect(manager.getSnapshot()).toEqual([]);
  });

  it("keeps it in sight while there is a problem to read", async () => {
    vi.spyOn(ingestApi, "ingestFiles").mockResolvedValueOnce(added([], [{ path: "a.xyz", reason: "No loader registered for a.xyz" }]));
    vi.spyOn(ingestApi, "uploadInParts").mockRejectedValue(new ApiError({ status: 500, message: "Something went wrong." }));
    manager.add([{ kind: "files", files: [file("a.xyz")] }], { reset: false, share: false });
    manager.add([{ kind: "parts", file: file("big.pdf") }], { reset: false, share: false });
    await vi.advanceTimersByTimeAsync(CLEAR_MS * 2);

    expect(manager.getSnapshot().map((b) => b.status)).toEqual(["done", "failed"]);
  });

  it("keeps a file that was added but not whole in sight, too", async () => {
    vi.spyOn(ingestApi, "ingestFiles").mockResolvedValue({ ...added(["a.pdf"]), incomplete: [{ path: "a.pdf", reason: "Page 2 of 3 could not be read, so it is missing." }] });
    manager.add([{ kind: "files", files: [file("a.pdf")] }], { reset: false, share: false });
    await vi.advanceTimersByTimeAsync(CLEAR_MS * 2);
    expect(only().status).toBe("done");
  });
});

describe("emptying the library first", () => {
  it("keeps the batch in sight when stored indexes could not be cleaned of the old one", async () => {
    vi.spyOn(ingestApi, "ingestFiles").mockResolvedValueOnce({ ...added(["a.txt"]), not_cleaned: 1 }).mockResolvedValueOnce({ ...added(["b.txt"]), not_cleaned: 0 });
    manager.add([{ kind: "files", files: [file("a.txt")] }, { kind: "files", files: [file("b.txt")] }], { reset: true, share: false });
    await vi.advanceTimersByTimeAsync(CLEAR_MS * 2);
    expect(only()).toMatchObject({ status: "done", result: { not_cleaned: 1 } });
  });

  const offline = () => new ApiError({ status: 0, code: "network_error", message: "Network error: Failed to fetch" });
  const files = (name: string) => [{ kind: "files" as const, files: [file(name)] }];
  /** The batches by their first file, with where each stands. */
  const shown = () => manager.getSnapshot().map((b) => `${b.names[0]}: ${b.status}`);
  const batch = (name: string) => manager.getSnapshot().find((b) => b.names[0] === name)!;
  let sent: Array<[string, boolean]>;

  beforeEach(() => {
    sent = [];
  });

  /** Requests answer in turn: an Error fails that one, anything else adds its files. */
  function answers(...outcomes: Array<Error | "ok">) {
    vi.spyOn(ingestApi, "ingestFiles").mockImplementation(async (chosen, reset) => {
      sent.push([chosen[0].name, reset]);
      const outcome = outcomes.shift() ?? "ok";
      if (outcome instanceof Error) throw outcome;
      return added(chosen.map((f) => f.name));
    });
  }

  it("holds back the batches after it until it has gone through, so it never deletes what they added", async () => {
    answers(offline());
    manager.add(files("Rules.txt"), { reset: true, share: false });
    manager.add(files("Parking.txt"), { reset: false, share: false });
    await vi.advanceTimersByTimeAsync(0);

    expect(shown()).toEqual(["Rules.txt: failed", "Parking.txt: waiting"]);
    expect(heldBack(manager.getSnapshot(), batch("Parking.txt"))).toBe(true);
    expect(sent).toEqual([["Rules.txt", true]]);

    manager.retry(batch("Rules.txt").id);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([["Rules.txt", true], ["Rules.txt", true], ["Parking.txt", false]]);
    expect(shown()).toEqual(["Rules.txt: done", "Parking.txt: done"]);
  });

  it("lets them go once it is dismissed instead", async () => {
    answers(offline());
    manager.add(files("Rules.txt"), { reset: true, share: false });
    manager.add(files("Parking.txt"), { reset: false, share: false });
    await vi.advanceTimersByTimeAsync(0);

    manager.dismiss(batch("Rules.txt").id);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([["Rules.txt", true], ["Parking.txt", false]]);
    expect(shown()).toEqual(["Parking.txt: done"]);
  });

  it("waits for the batches before it, and then takes what they said they added out of sight", async () => {
    answers(offline());
    manager.add(files("Old notes.txt"), { reset: false, share: false });
    manager.add(files("Rules.txt"), { reset: true, share: false });
    await vi.advanceTimersByTimeAsync(0);

    expect(shown()).toEqual(["Old notes.txt: failed", "Rules.txt: waiting"]);
    expect(sent).toEqual([["Old notes.txt", false]]);

    manager.retry(batch("Old notes.txt").id);
    await vi.advanceTimersByTimeAsync(0);
    // Old notes went in, then everything was deleted: the dock no longer says it was added.
    expect(sent).toEqual([["Old notes.txt", false], ["Old notes.txt", false], ["Rules.txt", true]]);
    expect(shown()).toEqual(["Rules.txt: done"]);
  });

  it("empties only once, and lets later batches go once it has", async () => {
    answers("ok", offline());
    manager.add([...files("Rules.txt"), ...files("Bins.txt")], { reset: true, share: false });
    manager.add(files("Parking.txt"), { reset: false, share: false });
    await vi.advanceTimersByTimeAsync(0);

    expect(shown()).toEqual(["Rules.txt: failed", "Parking.txt: done"]);
    manager.retry(batch("Rules.txt").id);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([["Rules.txt", true], ["Bins.txt", false], ["Parking.txt", false], ["Bins.txt", false]]);
    expect(shown()).toEqual(["Rules.txt: done", "Parking.txt: done"]);
  });

  it("does not count what it emptied as replaced, only what the files after that took the place of", async () => {
    vi.spyOn(ingestApi, "ingestFiles")
      .mockResolvedValueOnce({ ...added(["Rules.txt"]), chunks_replaced: 40 })
      .mockResolvedValueOnce({ ...added(["Bins.txt"]), chunks_replaced: 2 });
    manager.add([...files("Rules.txt"), ...files("Bins.txt")], { reset: true, share: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(only().result).toMatchObject({ successes: ["Rules.txt", "Bins.txt"], chunks: 6, chunks_replaced: 2 });
  });
});

describe("what each account has seen", () => {
  it("is kept apart, and another account's look at its jobs leaves the first one's alone", async () => {
    window.localStorage.setItem(seenKey("ann"), JSON.stringify(["job_ann"]));
    vi.spyOn(ingestApi, "listIngestJobs").mockResolvedValue({ jobs: [], request_id: "r" });
    await new UploadsManager("bob").restore();

    expect(JSON.parse(window.localStorage.getItem(seenKey("ann"))!)).toEqual(["job_ann"]);
    expect(JSON.parse(window.localStorage.getItem(seenKey("bob"))!)).toEqual([]);
  });

  it("is known until a reload where the browser stores nothing: an outcome that was dismissed does not come up again", async () => {
    const refused = [vi.spyOn(window.localStorage, "getItem"), vi.spyOn(window.localStorage, "setItem")];
    for (const storage of refused) storage.mockImplementation(() => { throw new DOMException("Denied", "SecurityError"); });
    vi.spyOn(ingestApi, "listIngestJobs").mockResolvedValue({ jobs: [job({ status: "failed", error: "The library is full.", finished_at: 2 })], request_id: "r" });
    const first = new UploadsManager("cat");
    await first.restore();
    await vi.advanceTimersByTimeAsync(0);
    expect(first.getSnapshot()).toMatchObject([{ job: "job_1", status: "failed" }]);
    expect(first.forgetful).toBe(true);

    // Signed out and in again: another queue, on the same page.
    const next = new UploadsManager("cat");
    await next.restore();
    expect(next.getSnapshot()).toEqual([]);

    for (const storage of refused) storage.mockRestore();
    await new UploadsManager("cat").restore();
    expect(JSON.parse(window.localStorage.getItem(seenKey("cat"))!)).toEqual(["job_1"]);
    expect(first.forgetful).toBe(false);
  });
});
