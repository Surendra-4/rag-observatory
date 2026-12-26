import { act, render, screen } from "@testing-library/react";
import { vi } from "vitest";
import { EvaluateRoom } from "@/components/evaluate/EvaluateRoom";
import { ToastProvider } from "@/components/ui/Toast";
import type { DocumentSummary, RetrievalResult } from "@/lib/api";
import type { Conversation } from "@/lib/ask/conversations";
import { room } from "@/lib/evaluate/room";
import { EvaluateServer, type FileOf } from "../../setup/evaluateServer";
import { json, standInForFetch } from "../../unit/studyServer";

/** What Ask knows, for the room to read. */
const known = vi.hoisted(() => ({ library: [] as unknown[] | null, conversations: [] as unknown[] }));
vi.mock("@/lib/ask/AskContext", () => ({ useAsk: () => known }));
export const ask = known;

export const SLEEP = "Sleep notes.md";
export const LEASE = "Lease.pdf";
export const FILES: FileOf[] = [
  { doc_id: "doc-sleep", name: SLEEP, passages: [
    { text: "Sleep keeps memories. A night without it costs a day of learning." },
    { text: "a day of learning. Naps help too. They should be short." },
    { text: "Coffee late in the day delays sleep by an hour. A dark room helps." },
  ] },
  { doc_id: "doc-lease", name: LEASE, passages: [
    { text: "The rent is 900 euros a month. It is due on the first day.", page: 1 },
    { text: "Two months of notice are needed. The rent is 900 euros a month.", page: 2 },
  ] },
];

export const summaries = (files: readonly FileOf[]): DocumentSummary[] => files.map(({ doc_id, name, passages }) => ({ doc_id, document_name: name, source_path: name, chunk_count: passages.length }));

/** One question that was asked in Ask and answered from the passages given. */
export function askedBefore(question: string, answer: string, passages: ReadonlyArray<[file: FileOf, n: number]>): Conversation {
  const sources = passages.map(([{ doc_id, name, passages }, n]) => ({ doc_id, document_name: name, chunk_index: n, text: passages[n].text, hybrid_score: 0, rrf_score: 0, metadata: {} }) as RetrievalResult);
  return { id: `c-${question}`, at: 1_798_100_000_000, lookIn: null, turns: [{ id: `t-${question}`, question, mode: "answer", answer, sources, searchQuery: null, state: "done" }] };
}

/** A server over these files, in the place of `fetch`. */
export function serve(files: FileOf[] = FILES): EvaluateServer {
  room.forget();
  ask.library = summaries(files);
  ask.conversations = [];
  const server = new EvaluateServer(files);
  standInForFetch(async ({ method, path, query, body }) => {
    const passages = path.match(/^\/api\/v1\/documents\/([^/]+)\/passages$/);
    if (passages) {
      const file = files.find(({ doc_id }) => doc_id === decodeURIComponent(passages[1]))!;
      const all = file.passages.map(({ text, page = null }, i) => ({ chunk_id: `${file.doc_id}:${i}`, chunk_index: i, page_number: page, text, chars: text.length }));
      const offset = Number(query.get("offset"));
      return json({ doc_id: file.doc_id, document_name: file.name, total: all.length, offset, passages: all.slice(offset) });
    }
    const told = server.answer({ method, path, query, body });
    if (told === null) return new Promise<Response>(() => {});
    return told ? json(told.body, told.status) : json({});
  });
  return server;
}

/** Opens the room and waits until what it begins with is there. */
export async function openRoom() {
  await act(async () => { render(<ToastProvider><EvaluateRoom /></ToastProvider>); });
  await screen.findByRole("heading", { level: 1, name: "Evaluate" });
}

/** What was sent, as "POST /evaluate/runs". */
export const requests = (server: EvaluateServer): string[] => server.sent.map(({ method, path }) => `${method} ${path}`);
