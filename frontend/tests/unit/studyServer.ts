import { vi } from "vitest";
import type { LabPassage, LabVectorsPage } from "@/lib/api/lab";
import type { AnswerStep, PromptStep, SearchSteps } from "@/lib/api/steps";

/** One request as it left the browser. */
export interface Sent {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
  authorization: string | undefined;
  /** What the admin's page looks for among the accounts: it travels in a header, never in the address. */
  find: string | undefined;
  signal: AbortSignal | undefined;
}

type Answer = Response | object;

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "X-Request-ID": "req-1" } });

/** Too many requests, in the words of src/api/ratelimit.py. */
export const refusedForNow = (what = "searches"): Response =>
  json({ code: "too_many_requests", message: `Too many ${what}. Try again in 20 seconds.`, details: { retry_after_s: 20 }, request_id: "req-1" }, 429);

export const signedOut = (): Response => json({ code: "unauthorized", message: "Authentication required", request_id: "req-1" }, 401);

/** Takes the place of `fetch`: `answer` says what each request gets. Returns every request, in the order they left. */
export function standInForFetch(answer: (sent: Sent) => Answer | Promise<Answer>): Sent[] {
  const all: Sent[] = [];
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const url = new URL(address);
    const headers = init.headers as Record<string, string>;
    const sent: Sent = {
      method: init.method ?? "GET",
      path: url.pathname,
      query: url.searchParams,
      body: typeof init.body === "string" ? JSON.parse(init.body) : init.body,
      authorization: headers.Authorization,
      find: headers["X-Find"] === undefined ? undefined : decodeURIComponent(headers["X-Find"]),
      signal: init.signal ?? undefined,
    };
    all.push(sent);
    const got = await answer(sent);
    return got instanceof Response ? got : json(got);
  });
  return all;
}

/** An answer that comes when the test says so, however long ago its request was given up. */
export function held<T>(): { promise: Promise<T>; give: (value: T) => void } {
  let give!: (value: T) => void;
  const promise = new Promise<T>((resolve) => { give = resolve; });
  return { promise, give };
}

/** Rows of numbers as the server packs them: little-endian float32, row by row, in base64. */
export function packed(rows: number[][]): string {
  const view = new DataView(new ArrayBuffer(rows.flat().length * 4));
  rows.flat().forEach((n, i) => view.setFloat32(i * 4, n, true));
  return btoa(String.fromCharCode(...new Uint8Array(view.buffer)));
}

export const DIM = 4;

/** A direction of its own for passage `i` of file `file`, of length 1. */
export function vectorOf(file: string, i: number): number[] {
  const raw = [i + 1, file.length, (i % 7) - 3, 0.5];
  const length = Math.hypot(...raw);
  return raw.map((n) => n / length);
}

/** The person's files as the lab endpoints see them: how many passages each has. */
export type Files = Record<string, number>;

/** GET /lab/vectors by the contract, over `files`. `most` is what the server puts on a page, whatever it is asked for. */
export function vectorsPage(files: Files, query: URLSearchParams, most = 1000): LabVectorsPage {
  const wanted = query.get("document_ids")?.split(",");
  const all = Object.entries(files)
    .filter(([id]) => !wanted || wanted.includes(id))
    .flatMap(([id, count]) => Array.from({ length: count }, (_, i) => ({ id, i })));
  const offset = Number(query.get("offset"));
  const page = all.slice(offset, offset + Math.min(most, Number(query.get("limit"))));
  const passages = page.map(({ id, i }): LabPassage => ({
    chunk_id: `${id}:${i}:0000`, doc_id: id, document_name: `${id}.pdf`, chunk_index: i, page_number: 1, chars: 487, preview: `Passage ${i} of ${id}`,
  }));
  return {
    model: "sentence-transformers/all-MiniLM-L6-v2", dimension: DIM, normalized: true, total: all.length, left_out: 0, offset, count: page.length,
    passages, vectors_b64: packed(page.map(({ id, i }) => vectorOf(id, i))),
  };
}

/** The same rows as the browser should hold them. */
export function expectedRows(files: Files): number[] {
  return Array.from(Float32Array.from(Object.entries(files).flatMap(([id, count]) => Array.from({ length: count }, (_, i) => vectorOf(id, i)).flat())));
}

// ---- The steps of an answer ------------------------------------------- //

/** The search of "What do penguins eat?" as a member gets it: no timings anywhere. */
export const searchSteps: SearchSteps = {
  timings: "withheld",
  question: {
    asked: "What do penguins eat?", searched: "What do penguins eat?",
    restated: { ran: false, reason: "first_question", method: null, problem: null, model: null, messages: [], reply: null },
    reworded: { ran: false, reason: "switched_off", methods: [], model: null, phrasings: [], imagined_answers: [], errors: [] },
  },
  word_search: { ran: true, reason: null, candidates: 10, lists: [{ label: "bm25:original", query: "What do penguins eat?", passages: [{ chunk_id: "p:0", rank: 1, score: 0.79 }] }] },
  meaning_search: {
    ran: true, reason: null, candidates: 10, model: "sentence-transformers/all-MiniLM-L6-v2", method: "scan", index_name: null,
    question_vector: { text: "What do penguins eat?", model: "sentence-transformers/all-MiniLM-L6-v2", dimension: DIM, normalized: true, vectors_b64: packed([[0.5, 0.5, 0.5, 0.5]]) },
    lists: [{ label: "vector:original", query: "What do penguins eat?", passages: [{ chunk_id: "p:0", rank: 1, score: 0.73 }] }],
  },
  merge: { ran: true, reason: null, rrf_k: 60, kept: 1, passages: [{ chunk_id: "p:0", rank: 1, score: 2 / 61, ranks: { "vector:original": 1, "bm25:original": 1 } }] },
  second_reading: { ran: false, reason: "switched_off", model: "cross-encoder/ms-marco-MiniLM-L-6-v2", query: null, passages: [], kept: 0 },
  sent_on: { ran: true, reason: null, k: 2, passages: [{ chunk_id: "p:0", rank: 1 }] },
  passages: { "p:0": { doc_id: "p", document_name: "Penguins.txt", chunk_index: 0, page_number: null, text: "Penguins eat fish.", chars: 18 } },
};

export const promptStep: PromptStep = {
  ran: true, reason: null, provider: "groq", provider_label: "Groq", model: "openai/gpt-oss-120b",
  messages: [{ role: "system", content: "Answer from the passages." }, { role: "user", content: "=== 5d1f0c9ab372 passages begin ===\n[1] Penguins eat fish.\n=== 5d1f0c9ab372 passages end ===\n\nQuestion: What do penguins eat?" }], settings: { temperature: 0.7 },
};

export const answerStep: AnswerStep = {
  ran: true, reason: null, ended: "complete", message: null, stop_reason: "stop", model: "openai/gpt-oss-120b", tokens: { prompt: 187, answer: 64, thinking: null },
};
