import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FINISH_TRIES, FINISH_WAIT_MS, uploadInParts } from "@/lib/api/ingest";

const fetchMock = vi.fn();

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const added = { successes: ["notes.txt"], failures: [], chunks: 2, documents_ingested: 1, request_id: "r-finish" };

/** A server that takes a 7-byte file in parts of 3; `override` can answer a request differently. */
function server(override?: (url: string, method: string) => Response | Promise<Response> | undefined) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
    const method = init.method ?? "GET";
    const custom = override?.(url, method);
    if (custom) return custom;
    if (method === "POST" && url.endsWith("/api/v1/ingest/uploads")) return json(201, { upload_id: "up1", part_size: 3, parts: 3, request_id: "r" });
    if (method === "PUT") return json(200, { received: 3, request_id: "r" });
    if (method === "POST" && url.endsWith("/finish")) return json(200, added);
    if (method === "DELETE") return json(200, { cancelled: true, request_id: "r" });
    return json(404, { code: "not_found", message: "No such route." });
  });
}

const calls = () => fetchMock.mock.calls.map(([url, init]) => `${init.method} ${url.replace(/^.*\/api\/v1\/ingest\/uploads/, "")}`);

beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

describe("uploadInParts", () => {
  it("announces the file, sends each byte range as raw bytes, then finishes", async () => {
    server();
    const progress: Array<[number, number]> = [];
    const result = await uploadInParts(new File(["abcdefg"], "notes.txt"), {
      reset: true, share: true, onProgress: (sent, total) => progress.push([sent, total]),
    });

    expect(result).toEqual(added);
    expect(calls()).toEqual(["POST ", "PUT /up1/parts/0", "PUT /up1/parts/1", "PUT /up1/parts/2", "POST /up1/finish"]);
    const [, create] = fetchMock.mock.calls[0];
    expect(JSON.parse(create.body)).toEqual({ filename: "notes.txt", size: 7 });

    const puts = fetchMock.mock.calls.slice(1, 4).map(([, init]) => init);
    expect(await Promise.all(puts.map((init) => (init.body as Blob).text()))).toEqual(["abc", "def", "g"]);
    for (const init of puts) expect(init.headers["Content-Type"]).toBe("application/octet-stream");

    const [, finish] = fetchMock.mock.calls[4];
    expect(JSON.parse(finish.body)).toEqual({ reset: true, share: true });
    expect(progress).toEqual([[0, 3], [1, 3], [2, 3], [3, 3]]);
  });

  it("asks the server to add the file in the background when told to, and answers with its job", async () => {
    const started = { job: { job_id: "job_1", status: "pending", message: "", files: ["notes.txt"], result: null, error: null, created_at: 1, finished_at: null }, request_id: "r" };
    server((url, method) => (method === "POST" && url.endsWith("/finish") ? json(202, started) : undefined));
    expect(await uploadInParts(new File(["abcdefg"], "notes.txt"), { background: true })).toEqual(started);
    const [, finish] = fetchMock.mock.calls[4];
    expect(JSON.parse(finish.body)).toEqual({ reset: false, share: false, background: true });
    expect(calls().at(-1)).toBe("POST /up1/finish"); // taken over by the server, so nothing to cancel
  });

  it("cancels the upload when a part fails, and rethrows that failure", async () => {
    server((url, method) =>
      method === "PUT" && url.endsWith("/parts/1") ? json(500, { code: "internal_error", message: "The part could not be saved.", request_id: "r-bad" }) : undefined,
    );
    await expect(uploadInParts(new File(["abcdefg"], "notes.txt"))).rejects.toMatchObject({
      name: "ApiError", status: 500, message: "The part could not be saved.",
    });
    expect(calls()).toEqual(["POST ", "PUT /up1/parts/0", "PUT /up1/parts/1", "DELETE /up1"]);
  });

  it("rethrows the first failure even when cancelling fails too", async () => {
    server((url, method) => {
      if (method === "POST" && url.endsWith("/finish")) return json(400, { code: "bad_request", message: "The upload is incomplete." });
      if (method === "DELETE") return Promise.reject(new TypeError("Failed to fetch"));
      return undefined;
    });
    await expect(uploadInParts(new File(["abcdefg"], "notes.txt"))).rejects.toMatchObject({ message: "The upload is incomplete." });
    expect(calls().at(-1)).toBe("DELETE /up1");
  });

  describe("when the server is busy adding other files", () => {
    const busy = () => json(503, { code: "service_unavailable", message: "The server is busy adding other files. Try again in a few minutes." });

    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it("asks to finish again instead of sending the file a second time", async () => {
      let asked = 0;
      server((url, method) => (method === "POST" && url.endsWith("/finish") && ++asked < FINISH_TRIES ? busy() : undefined));
      const done = uploadInParts(new File(["abcdefg"], "notes.txt"));
      await vi.advanceTimersByTimeAsync(FINISH_WAIT_MS * FINISH_TRIES);
      expect(await done).toEqual(added);
      // The parts went up once, and the upload the server kept was never cancelled.
      expect(calls()).toEqual([
        "POST ", "PUT /up1/parts/0", "PUT /up1/parts/1", "PUT /up1/parts/2",
        ...Array.from({ length: FINISH_TRIES }, () => "POST /up1/finish"),
      ]);
    });

    it("gives up after a few tries, says why, and cancels", async () => {
      server((url, method) => (method === "POST" && url.endsWith("/finish") ? busy() : undefined));
      const done = uploadInParts(new File(["abcdefg"], "notes.txt"));
      const failed = expect(done).rejects.toMatchObject({ status: 503, message: "The server is busy adding other files. Try again in a few minutes." });
      await vi.advanceTimersByTimeAsync(FINISH_WAIT_MS * FINISH_TRIES);
      await failed;
      expect(calls().filter((c) => c === "POST /up1/finish")).toHaveLength(FINISH_TRIES);
      expect(calls().at(-1)).toBe("DELETE /up1");
    });

    it("does not ask again after any other failure", async () => {
      server((url, method) => (method === "POST" && url.endsWith("/finish") ? json(400, { code: "bad_request", message: "The upload is incomplete." }) : undefined));
      await expect(uploadInParts(new File(["abcdefg"], "notes.txt"))).rejects.toMatchObject({ status: 400 });
      expect(calls().filter((c) => c === "POST /up1/finish")).toHaveLength(1);
    });
  });

  it("has nothing to cancel when the server refuses the file outright", async () => {
    server((_url, method) =>
      method === "POST" ? json(400, { code: "bad_request", message: "notes.txt is 41 MB. This server takes files up to 32 MB." }) : undefined,
    );
    await expect(uploadInParts(new File(["abcdefg"], "notes.txt"))).rejects.toMatchObject({ status: 400 });
    expect(calls()).toEqual(["POST "]);
  });
});
