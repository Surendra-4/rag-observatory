import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "@/lib/auth/token";
import { forgetUploads, SIGNED_OUT, uploadsFor, UploadsManager } from "@/lib/uploads/manager";
import type { PlannedRequest } from "@/lib/utils/uploads";

// What leaves the browser, through the real API client: every request a queue
// sends must carry a sign-in of the account that queued it, or not go at all.

/** A sign-in token for `account`, shaped like the server's (only its payload is read here). */
const piece = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const tokenOf = (account: string, issued = 1) => [piece({ alg: "HS256", typ: "JWT" }), piece({ sub: account, iat: issued }), "sig"].join(".");

const ANN = tokenOf("ann");
const BOB = tokenOf("bob");

type Call = { method: string; path: string; auth: string | null; signal?: AbortSignal };
let calls: Call[];
/** Runs after the server has answered a request: what happens elsewhere while it was out. */
let meanwhile: (call: Call) => void;
let answer: (call: Call) => Response | Promise<Response> | undefined;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const added = (names: string[]) => ({ successes: names, failures: [], chunks: 2 * names.length, documents_ingested: names.length, request_id: "r" });
const job = (status: string) => ({ job_id: "job_1", status, message: "", files: ["notes.txt"], result: status === "succeeded" ? added(["notes.txt"]) : null, error: null, created_at: 1, finished_at: null });

/** A server that takes a 7-byte file in 3 parts. */
function standardAnswer({ method, path }: Call): Response {
  if (method === "POST" && path.endsWith("/ingest/uploads")) return json(201, { upload_id: "up1", part_size: 3, parts: 3, request_id: "r" });
  if (method === "PUT") return json(200, { received: 3, request_id: "r" });
  if (method === "POST" && path.endsWith("/finish")) return json(200, added(["notes.txt"]));
  if (method === "DELETE") return json(200, { cancelled: true, request_id: "r" });
  if (method === "POST" && path.endsWith("/ingest/files")) return json(200, added(["notes.txt"]));
  if (method === "GET" && path.endsWith("/ingest/jobs")) return json(200, { jobs: [], request_id: "r" });
  if (method === "GET" && path.includes("/ingest/jobs/")) return json(200, { job: job("succeeded"), request_id: "r" });
  return json(404, { code: "not_found", message: "No such route." });
}

beforeEach(() => {
  calls = [];
  meanwhile = () => {};
  answer = () => undefined;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    const call = { method: init.method ?? "GET", path: new URL(url).pathname, auth: headers.Authorization ?? null, signal: init.signal ?? undefined };
    calls.push(call);
    const response = (await answer(call)) ?? standardAnswer(call);
    meanwhile(call);
    return response;
  }));
  setToken(ANN);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setToken(null);
});

const file = () => new File(["abcdefg"], "notes.txt");
const inParts = (): PlannedRequest[] => [{ kind: "parts", file: file() }];
const plain = (): PlannedRequest[] => [{ kind: "files", files: [file()] }];
const said = (call: Call) => `${call.method} ${call.path.replace(/^\/api\/v1\/ingest/, "")}`;
const sentAs = (token: string | null) => calls.filter((c) => c.auth === `Bearer ${token}`);
const ended = (manager: UploadsManager) => vi.waitFor(() => expect(manager.getSnapshot()[0]?.status).toMatch(/^(done|failed)$/));

describe("a queue sends only as the account that filled it", () => {
  it("sends nothing at all while another account is signed in", async () => {
    setToken(BOB);
    const ann = new UploadsManager("ann");
    ann.add(plain(), { reset: false, share: false });
    await ended(ann);

    expect(calls).toEqual([]);
    expect(ann.getSnapshot()[0]).toMatchObject({ status: "failed", left: ["notes.txt"], retryable: true });
    expect(ann.getSnapshot()[0].error?.message).toBe(SIGNED_OUT);
  });

  it.each([
    ["between two parts", (c: Call) => c.method === "PUT" && c.path.endsWith("/parts/0")],
    ["before finishing", (c: Call) => c.method === "PUT" && c.path.endsWith("/parts/2")],
  ])("stops %s when another account signs in, and cancels the parts as their owner", async (_, when) => {
    meanwhile = (c) => { if (when(c)) setToken(BOB); };
    const ann = new UploadsManager("ann");
    ann.add(inParts(), { reset: false, share: false });
    await ended(ann);

    expect(sentAs(BOB)).toEqual([]);
    expect(calls.at(-1)).toMatchObject({ method: "DELETE", auth: `Bearer ${ANN}` });
    expect(calls.filter((c) => c.path.endsWith("/finish"))).toEqual([]);
    expect(ann.getSnapshot()[0]).toMatchObject({ status: "failed", left: ["notes.txt"] });
  });

  it("stops following a job when another account signs in, and leaves it to the server", async () => {
    answer = (c) => (c.method === "POST" && c.path.endsWith("/ingest/files") ? json(202, { job: job("running"), request_id: "r" }) : undefined);
    meanwhile = (c) => { if (c.path.endsWith("/ingest/files")) setToken(BOB); };
    const ann = new UploadsManager("ann");
    ann.add(plain(), { reset: false, share: false });
    await vi.waitFor(() => expect(ann.getSnapshot()).toEqual([]), { timeout: 3000 });

    expect(calls.map(said)).toEqual(["POST /files"]);
  });

  it("sends nothing more once nobody is signed in, not even the cancel no one could allow", async () => {
    meanwhile = (c) => { if (c.method === "PUT") setToken(null); };
    const ann = new UploadsManager("ann");
    ann.add(inParts(), { reset: false, share: false });
    await ended(ann);

    expect(calls.map(said)).toEqual(["POST /uploads", "PUT /uploads/up1/parts/0"]);
  });

  it("lists only the signed-in account's jobs, and none of another's", async () => {
    setToken(BOB);
    await new UploadsManager("ann").restore();
    expect(calls).toEqual([]);
  });

  it("never sends again by itself: only when asked, and only as its owner", async () => {
    setToken(BOB);
    const ann = new UploadsManager("ann");
    ann.add(plain(), { reset: false, share: false });
    await ended(ann);
    setToken(ANN);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toEqual([]);

    ann.start();
    ann.retry(ann.getSnapshot()[0].id);
    await vi.waitFor(() => expect(ann.getSnapshot()[0].status).toBe("done"));
    expect(calls.map((c) => [said(c), c.auth])).toEqual([["POST /files", `Bearer ${ANN}`]]);
  });
});

describe("a new password for the same account", () => {
  it("goes on with the new sign-in", async () => {
    const renewed = tokenOf("ann", 2);
    meanwhile = (c) => { if (c.path.endsWith("/parts/0")) setToken(renewed); };
    const ann = new UploadsManager("ann");
    ann.add(inParts(), { reset: false, share: false });
    await ended(ann);

    expect(ann.getSnapshot()[0].status).toBe("done");
    expect(calls.slice(2).map((c) => c.auth)).toEqual([`Bearer ${renewed}`, `Bearer ${renewed}`, `Bearer ${renewed}`]);
  });

  it("says what to do when a part sent with the old sign-in is refused, and then it goes", async () => {
    let refused = false;
    answer = (c) => {
      if (c.path.endsWith("/parts/1") && !refused) {
        refused = true;
        setToken(tokenOf("ann", 2));
        return json(401, { code: "unauthorized", message: "Authentication required" });
      }
      return undefined;
    };
    const ann = new UploadsManager("ann");
    ann.add(inParts(), { reset: false, share: false });
    await ended(ann);

    const [batch] = ann.getSnapshot();
    expect(batch.error?.message).toBe("notes.txt: Your sign-in changed while it was on its way. Try again.");
    ann.retry(batch.id);
    await vi.waitFor(() => expect(ann.getSnapshot()[0].status).toBe("done"));
  });
});

describe("stopping", () => {
  /** Part 1 is still on its way until the request is cut off. */
  const slowSecondPart = (c: Call) =>
    c.path.endsWith("/parts/1")
      ? new Promise<Response>((_, reject) => c.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))))
      : undefined;

  it("cuts off the part under way, sends no more, and cancels the upload as its owner", async () => {
    answer = slowSecondPart;
    const ann = new UploadsManager("ann");
    ann.add(inParts(), { reset: false, share: false });
    await vi.waitFor(() => expect(calls.map(said)).toContain("PUT /uploads/up1/parts/1"));

    await ann.stop();
    expect(calls.find((c) => c.path.endsWith("/parts/1"))?.signal?.aborted).toBe(true);
    expect(calls.map(said)).toEqual(["POST /uploads", "PUT /uploads/up1/parts/0", "PUT /uploads/up1/parts/1", "DELETE /uploads/up1"]);
    expect(calls.at(-1)?.auth).toBe(`Bearer ${ANN}`);
    expect(ann.getSnapshot()[0]).toMatchObject({ status: "failed", left: ["notes.txt"] });
    expect(ann.getSnapshot()[0].error?.message).toBe(SIGNED_OUT);
  });

  it("on signing out, has cancelled the upload before it lets the sign-out go ahead", async () => {
    answer = slowSecondPart;
    const queue = uploadsFor("ann-leaving");
    setToken(tokenOf("ann-leaving"));
    queue.add(inParts(), { reset: false, share: false });
    await vi.waitFor(() => expect(calls.map(said)).toContain("PUT /uploads/up1/parts/1"));

    await forgetUploads("ann-leaving");
    expect(calls.at(-1)).toMatchObject({ method: "DELETE", auth: `Bearer ${tokenOf("ann-leaving")}` });
    expect(uploadsFor("ann-leaving")).not.toBe(queue);
  });
});
