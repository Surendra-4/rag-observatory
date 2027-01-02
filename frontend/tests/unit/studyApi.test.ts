import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, labApi, studyApi } from "@/lib/api";
import type { ChunkPreview, DocumentInNumbers, DocumentPassagesPage, StudySetup } from "@/lib/api/study";
import { getToken, setToken } from "@/lib/auth/token";
import { held, json, refusedForNow, signedOut, standInForFetch } from "./studyServer";

afterEach(() => {
  vi.unstubAllGlobals();
  setToken(null);
});

describe("one file", () => {
  it("reads its numbers", async () => {
    const lease: DocumentInNumbers = {
      doc_id: "doc_1", document_name: "Lease.pdf", visibility: "private", added_at: 1766500000, format: "pdf", pages: 4, passages: 31,
      characters: 14210, shortest_passage: 88, longest_passage: 499, cut: { chunk_size: 500, overlap: 50, note: "These are the sizes this server uses now." },
    };
    const sent = standInForFetch(() => lease);
    expect(await studyApi.getDocument("doc_1")).toEqual(lease);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: "GET", path: "/api/v1/documents/doc_1" });
  });

  it("reads a page of its passages, 50 from the start unless told otherwise", async () => {
    const page: DocumentPassagesPage = {
      doc_id: "doc_1", document_name: "Lease.pdf", total: 31, offset: 0,
      passages: [{ chunk_id: "doc_1:0:0000", chunk_index: 0, page_number: 1, text: "The rent is due on the first.", chars: 29 }],
    };
    const sent = standInForFetch(() => page);
    expect(await studyApi.getDocumentPassages("doc_1")).toEqual(page);
    await studyApi.getDocumentPassages("a/b?c", { offset: 100, limit: 200 });
    expect(sent.map((s) => [s.method, s.path, Object.fromEntries(s.query)])).toEqual([
      ["GET", "/api/v1/documents/doc_1/passages", { offset: "0", limit: "50" }],
      ["GET", "/api/v1/documents/a%2Fb%3Fc/passages", { offset: "100", limit: "200" }],
    ]);
  });
});

describe("the cut preview", () => {
  it("sends the text with its sizes and reads the passages", async () => {
    const cut: ChunkPreview = { chunk_size: 60, overlap: 20, count: 2, passages: [{ index: 0, text: "Guests may stay", chars: 15 }, { index: 1, text: "may stay long", chars: 13 }] };
    const sent = standInForFetch(() => cut);
    const body = { text: "Guests may stay long", chunk_size: 60, overlap: 20 };
    expect(await studyApi.previewChunks(body)).toEqual(cut);
    expect(sent[0]).toMatchObject({ method: "POST", path: "/api/v1/study/chunk-preview", body });
  });

  it("gives the reason when the server will not take the text", async () => {
    const message = "This text has 200,001 characters. A preview takes up to 200,000, so try a part of it.";
    standInForFetch(() => json({ code: "validation_error", message, request_id: "req-1" }, 422));
    await expect(studyApi.previewChunks({ text: "…", chunk_size: 500, overlap: 50 })).rejects.toMatchObject({ status: 422, message });
  });

  it("knows how much two passages may share", () => {
    expect([50, 101, 4000].map(studyApi.maxOverlap)).toEqual([25, 50, 2000]);
  });
});

it("reads how the server is set up", async () => {
  const setup: StudySetup = {
    hosted: true,
    cut: { chunk_size: 500, overlap: 50 },
    embedding: { model: "sentence-transformers/all-MiniLM-L6-v2", dimension: 384, normalized: true },
    search: {
      passages_fetched: 10, merge_constant: 60, question_rewriting: { on: false, methods: ["multi_query"], follow_ups: true },
      second_reading: { on: false, model: "cross-encoder/ms-marco-MiniLM-L-6-v2" }, passages_sent: 5,
    },
    chat_model: { provider: "groq", provider_label: "Groq", model: "openai/gpt-oss-120b" },
    limits: { largest_file_bytes: 26214400, passages_per_account: 2000, passages_in_all: null },
    left_out: [{ step: "second_reading", reason: "switched_off", why: "It is turned off. The admin can turn it on in Settings." }],
  };
  const sent = standInForFetch(() => setup);
  expect(await studyApi.getSetup()).toEqual(setup);
  expect(sent[0]).toMatchObject({ method: "GET", path: "/api/v1/study/setup" });
});

/** The rules of the app's other requests, for every function of the new endpoints. */
describe.each<[string, (signal?: AbortSignal) => Promise<unknown>]>([
  ["labApi.getVectors", (signal) => labApi.getVectors({}, signal)],
  ["labApi.embed", (signal) => labApi.embed(["Which night?"], signal)],
  ["studyApi.getDocument", (signal) => studyApi.getDocument("doc_1", signal)],
  ["studyApi.getDocumentPassages", (signal) => studyApi.getDocumentPassages("doc_1", {}, signal)],
  ["studyApi.previewChunks", (signal) => studyApi.previewChunks({ text: "a", chunk_size: 500, overlap: 50 }, signal)],
  ["studyApi.getSetup", (signal) => studyApi.getSetup(signal)],
])("%s", (_name, ask) => {
  it("goes out as the person who is signed in, and can be cancelled", async () => {
    setToken("a-token");
    const sent = standInForFetch(() => ({}));
    const controller = new AbortController();
    await ask(controller.signal);
    expect(sent).toHaveLength(1);
    expect(sent[0].authorization).toBe("Bearer a-token");
    expect(sent[0].signal).toBe(controller.signal);
  });

  it("drops a sign-in the server refuses, but not one that came meanwhile", async () => {
    const answer = held<Response>();
    standInForFetch(() => answer.promise);
    setToken("old-token");
    const asked = ask();
    setToken("new-token"); // the password was changed while it was on its way
    answer.give(signedOut());
    await expect(asked).rejects.toMatchObject({ name: "ApiError", status: 401, code: "unauthorized", message: "Authentication required" });
    expect(getToken()).toBe("new-token");

    standInForFetch(signedOut);
    await expect(ask()).rejects.toBeInstanceOf(ApiError);
    expect(getToken()).toBeNull();
  });

  it("passes on when to try again, and does not try by itself", async () => {
    const sent = standInForFetch(() => refusedForNow());
    await expect(ask()).rejects.toMatchObject({
      name: "ApiError", status: 429, code: "too_many_requests", message: "Too many searches. Try again in 20 seconds.", requestId: "req-1", details: { retry_after_s: 20 },
    });
    expect(sent).toHaveLength(1);
  });

  it("fails when the answer breaks off, instead of handing over nothing", async () => {
    standInForFetch(() => new Response('{"total": 3, "pas', { status: 200, headers: { "Content-Type": "application/json" } }));
    await expect(ask()).rejects.toMatchObject({ name: "ApiError", message: expect.stringContaining("The connection dropped") });
  });
});
