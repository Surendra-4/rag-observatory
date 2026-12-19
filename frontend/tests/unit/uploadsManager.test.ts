import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, ingestApi, type IngestionResponse } from "@/lib/api";
import type { IngestJob } from "@/lib/api/ingest";
import { CLEAR_MS, heldBack, POLL_MS, seenKey, UploadsManager } from "@/lib/uploads/manager";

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
});

describe("emptying the library first", () => {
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
});

describe("what each account has seen", () => {
  it("is kept apart, and another account's look at its jobs leaves the first one's alone", async () => {
    window.localStorage.setItem(seenKey("ann"), JSON.stringify(["job_ann"]));
    vi.spyOn(ingestApi, "listIngestJobs").mockResolvedValue({ jobs: [], request_id: "r" });
    await new UploadsManager("bob").restore();

    expect(JSON.parse(window.localStorage.getItem(seenKey("ann"))!)).toEqual(["job_ann"]);
    expect(JSON.parse(window.localStorage.getItem(seenKey("bob"))!)).toEqual([]);
  });
});
