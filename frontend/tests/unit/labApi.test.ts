import { afterEach, describe, expect, it, vi } from "vitest";
import { labApi } from "@/lib/api";
import { getToken, setToken } from "@/lib/auth/token";
import { expectedRows, held, json, packed, refusedForNow, signedOut, standInForFetch, vectorOf, vectorsPage, type Sent } from "./studyServer";

afterEach(() => {
  vi.unstubAllGlobals();
  setToken(null);
});

const rowsOf = (data: Float32Array) => Array.from(data);
const offsets = (sent: Sent[]) => sent.map((s) => Number(s.query.get("offset")));

describe("GET /lab/vectors", () => {
  it("asks for one page as the person who is signed in, and gives back what came", async () => {
    setToken("a-token");
    const sent = standInForFetch((s) => vectorsPage({ lease: 3 }, s.query));
    const page = await labApi.getVectors({ offset: 1, limit: 2, documentIds: ["lease", "bins"] });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: "GET", path: "/api/v1/lab/vectors", authorization: "Bearer a-token" });
    expect(Object.fromEntries(sent[0].query)).toEqual({ offset: "1", limit: "2", document_ids: "lease,bins" });
    expect(page).toMatchObject({ model: "sentence-transformers/all-MiniLM-L6-v2", total: 3, offset: 1, count: 2 });
    expect(page.passages.map((p) => p.chunk_index)).toEqual([1, 2]);
  });

  it("asks for every file when none is named", async () => {
    const sent = standInForFetch((s) => vectorsPage({ lease: 1 }, s.query));
    await labApi.getVectors();
    await labApi.getVectors({ documentIds: [] });
    for (const one of sent) expect(Object.fromEntries(one.query)).toEqual({ offset: "0", limit: "1000" });
  });
});

describe("reading every page", () => {
  const files = { lease: 1300, bins: 1, pets: 1100 };

  it("puts the pages together so that every number is where its passage is", async () => {
    const sent = standInForFetch((s) => vectorsPage(files, s.query));
    const progress: Array<[number, number]> = [];
    const all = await labApi.getAllVectors({ onProgress: (done, total) => progress.push([done, total]) });

    expect(offsets(sent)).toEqual([0, 1000, 2000]);
    expect(all.vectors).toMatchObject({ dim: 4, count: 2401 });
    expect(rowsOf(all.vectors.data)).toEqual(expectedRows(files));
    expect(all.passages).toHaveLength(2401);
    // On both sides of each page's edge, the passage and its numbers belong together.
    for (const i of [0, 999, 1000, 1999, 2000, 2400]) {
      const { doc_id, chunk_index } = all.passages[i];
      expect(rowsOf(all.vectors.data.subarray(i * 4, i * 4 + 4))).toEqual(rowsOf(Float32Array.from(vectorOf(doc_id, chunk_index))));
    }
    expect(all.passages[1300].doc_id).toBe("bins");
    expect(progress).toEqual([[1000, 2401], [2000, 2401], [2401, 2401]]);
  });

  it("goes on from what came, not from what it asked for", async () => {
    const sent = standInForFetch((s) => vectorsPage(files, s.query, 700));
    const all = await labApi.getAllVectors();
    expect(offsets(sent)).toEqual([0, 700, 1400, 2100]);
    expect(rowsOf(all.vectors.data)).toEqual(expectedRows(files));
  });

  it("takes one request to find that there is nothing", async () => {
    const sent = standInForFetch((s) => vectorsPage({}, s.query));
    const all = await labApi.getAllVectors();
    expect(all).toMatchObject({ vectors: { dim: 4, count: 0 }, passages: [] });
    expect(sent).toHaveLength(1);
  });

  it("says how many were left out because another model made their vectors", async () => {
    standInForFetch((s) => ({ ...vectorsPage({ lease: 2 }, s.query), left_out: 7 }));
    expect(await labApi.getAllVectors()).toMatchObject({ vectors: { count: 2 }, leftOut: 7 });
  });

  it("makes rows of length 1 when the server's model does not", async () => {
    standInForFetch((s) => ({ ...vectorsPage({ lease: 2 }, s.query), normalized: false, vectors_b64: packed([[3, 4, 0, 0], [0, 0, 0, 5]]) }));
    const { data } = (await labApi.getAllVectors()).vectors;
    expect(rowsOf(data)).toEqual(rowsOf(Float32Array.from([0.6, 0.8, 0, 0, 0, 0, 0, 1])));
  });

  it("refuses a page with fewer vectors than passages instead of mixing them up", async () => {
    standInForFetch((s) => ({ ...vectorsPage({ lease: 2 }, s.query), vectors_b64: packed([[1, 0, 0, 0]]) }));
    await expect(labApi.getAllVectors()).rejects.toThrow("The server sent a different number of vectors");
  });

  it("starts again when a file comes or goes between two pages, so no passage is missing or there twice", async () => {
    const later = { lease: 1300, bins: 1, pets: 1100, keys: 40 };
    let asked = 0;
    const sent = standInForFetch((s) => vectorsPage(++asked === 1 ? files : later, s.query));
    const all = await labApi.getAllVectors();
    expect(offsets(sent)).toEqual([0, 1000, 0, 1000, 2000]);
    expect(rowsOf(all.vectors.data)).toEqual(expectedRows(later));
    expect(new Set(all.passages.map((p) => p.chunk_id)).size).toBe(2441);
  });

  it.each([
    ["for one with as many passages", { ants: 2, lease: 1300, pets: 1100 }, { lease: 1300, pets: 1100, keys: 2 }],
    ["and the next page begins with another file", { ants: 1100, lease: 1300 }, { lease: 1300, keys: 1100 }],
    ["for one that comes before the others", { lease: 1300, keys: 1 }, { ants: 1, lease: 1300 }],
  ])("starts again when a file is swapped between two pages %s", async (_how, before, later) => {
    let asked = 0;
    const sent = standInForFetch((s) => vectorsPage(++asked === 1 ? before : later, s.query));
    const all = await labApi.getAllVectors();
    expect(offsets(sent).slice(0, 3)).toEqual([0, 1000, 0]);
    expect(rowsOf(all.vectors.data)).toEqual(expectedRows(later));
  });

  it("does not take a file that was added in two sizes, whose passages share their numbers, for a change", async () => {
    // As the server puts them: 0, 0, 1, 1, 2, 2. The last page begins between two of the same number.
    const twice = (query: URLSearchParams) => {
      const page = vectorsPage({ lease: 6 }, query, 3);
      return { ...page, passages: page.passages.map((p) => ({ ...p, chunk_index: Math.floor(p.chunk_index / 2) })) };
    };
    const sent = standInForFetch((s) => twice(s.query));
    expect((await labApi.getAllVectors()).passages.map((p) => p.chunk_index)).toEqual([0, 0, 1, 1, 2, 2]);
    expect(offsets(sent)).toEqual([0, 3]);
  });

  it("gives up in plain words when they never stop changing", async () => {
    let total = 1500;
    const sent = standInForFetch((s) => vectorsPage({ lease: total++ }, s.query));
    await expect(labApi.getAllVectors()).rejects.toThrow("Your files kept changing");
    expect(sent.length).toBeLessThanOrEqual(6);
  });

  it("does not ask for ever when the server says there is more and sends nothing", async () => {
    const sent = standInForFetch((s) => ({ ...vectorsPage({}, s.query), total: 5 }));
    await expect(labApi.getAllVectors()).rejects.toThrow("Your files kept changing");
    expect(sent.length).toBeLessThanOrEqual(6);
  });

  it("stops when cancelled: the page on its way is dropped and no other is asked for", async () => {
    const second = held<object>();
    const sent = standInForFetch((s) => (s.query.get("offset") === "0" ? vectorsPage(files, s.query) : second.promise));
    const controller = new AbortController();
    const progress = vi.fn();
    const all = labApi.getAllVectors({ signal: controller.signal, onProgress: progress });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].signal).toBe(controller.signal);
    controller.abort();
    second.give(vectorsPage(files, sent[1].query)); // it was on its way already
    await expect(all).rejects.toBeDefined();
    expect(sent).toHaveLength(2);
    expect(progress).toHaveBeenCalledTimes(1);
  });

  it("says so when a page breaks off on its way", async () => {
    const broken = () => new Response(new ReadableStream({
      start(c) { c.enqueue(new TextEncoder().encode('{"total": 3, "vec')); c.error(new TypeError("network connection was lost")); },
    }), { status: 200 });
    standInForFetch(broken);
    await expect(labApi.getAllVectors()).rejects.toMatchObject({ name: "ApiError", code: "network_error", message: expect.stringContaining("The connection broke") });
  });
});

describe("POST /lab/embed", () => {
  /** Each text's vector starts with the number written in it. */
  const embedded = (s: Sent) => {
    const { texts } = s.body as { texts: string[] };
    return { model: "m", dimension: 2, normalized: true, vectors_b64: packed(texts.map((t) => [Number(t.slice(1)), 0.5])) };
  };

  it("sends the texts and gives back what came", async () => {
    const sent = standInForFetch(embedded);
    const answer = await labApi.embed(["q1", "q2"]);
    expect(sent[0]).toMatchObject({ method: "POST", path: "/api/v1/lab/embed", body: { texts: ["q1", "q2"] } });
    expect(answer).toEqual({ model: "m", dimension: 2, normalized: true, vectors_b64: packed([[1, 0.5], [2, 0.5]]) });
  });

  it("sends more than 16 in batches, and keeps every vector with its text", async () => {
    const sent = standInForFetch(embedded);
    const texts = Array.from({ length: 40 }, (_, i) => `q${i}`);
    const progress: Array<[number, number]> = [];
    const all = await labApi.embedAll(texts, { onProgress: (done, total) => progress.push([done, total]) });
    expect(sent.map((s) => (s.body as { texts: string[] }).texts.length)).toEqual([16, 16, 8]);
    expect(sent.flatMap((s) => (s.body as { texts: string[] }).texts)).toEqual(texts);
    expect(all).toMatchObject({ model: "m", vectors: { dim: 2, count: 40 } });
    expect(rowsOf(all.vectors.data)).toEqual(texts.flatMap((_, i) => [i, 0.5]));
    expect(progress).toEqual([[16, 40], [32, 40], [40, 40]]);
  });

  it("asks nothing for no texts", async () => {
    const sent = standInForFetch(embedded);
    expect((await labApi.embedAll([])).vectors.count).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("stops between batches when cancelled", async () => {
    const first = held<object>();
    const sent = standInForFetch(() => first.promise);
    const controller = new AbortController();
    const all = labApi.embedAll(Array.from({ length: 40 }, (_, i) => `q${i}`), { signal: controller.signal });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    controller.abort();
    first.give(embedded(sent[0]));
    await expect(all).rejects.toBeDefined();
    expect(sent).toHaveLength(1);
  });
});

describe("a refusal while reading page after page", () => {
  it("ends the reading with the server's own words when it comes too often", async () => {
    const sent = standInForFetch((s) => (s.query.get("offset") === "0" ? vectorsPage({ lease: 1500 }, s.query) : refusedForNow()));
    await expect(labApi.getAllVectors()).rejects.toMatchObject({
      name: "ApiError", status: 429, code: "too_many_requests", message: "Too many searches. Try again in 20 seconds.", requestId: "req-1", details: { retry_after_s: 20 },
    });
    expect(sent).toHaveLength(2);
  });

  it("drops the sign-in that was refused", async () => {
    setToken("ran-out");
    standInForFetch((s) => (s.query.get("offset") === "0" ? vectorsPage({ lease: 1500 }, s.query) : signedOut()));
    await expect(labApi.getAllVectors()).rejects.toMatchObject({ status: 401 });
    expect(getToken()).toBeNull();
  });
});

it("keeps the server's reason when it cannot read the files", async () => {
  standInForFetch(() => json({ code: "service_unavailable", message: "Your files changed while they were being read. Try again.", request_id: "req-1" }, 503));
  await expect(labApi.getAllVectors()).rejects.toMatchObject({ status: 503, message: "Your files changed while they were being read. Try again." });
});
