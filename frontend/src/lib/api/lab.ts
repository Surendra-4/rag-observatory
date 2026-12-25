import { apiFetch } from "./client";
import { QUESTION_CHARS } from "@/lib/ask/question";
import { fromBase64, normalizeRows } from "@/lib/lab/vectors";
import type { Vectors } from "@/lib/lab/types";

/** Rows of numbers as the server sends them: `unpack` reads them. */
export interface PackedRows {
  model: string;
  dimension: number;
  /** Every row has length 1 already. */
  normalized: boolean;
  /** Little-endian float32, row by row. */
  vectors_b64: string;
}

/** Which passage a vector stands for: enough to name it, not its whole text. */
export interface LabPassage {
  chunk_id: string;
  doc_id: string;
  document_name: string | null;
  /** Its place in the file, from 0. */
  chunk_index: number;
  page_number: number | null;
  /** How long the whole passage is. */
  chars: number;
  /** Its first 160 characters. */
  preview: string;
}

export interface LabVectorsPage extends PackedRows {
  /** Passages in all, over every page. */
  total: number;
  /** Passages on no page and not in `total`: another embedding model made their vectors. */
  left_out: number;
  offset: number;
  /** Passages on this page. Can be fewer than asked for, so the next page starts at `offset` plus this. */
  count: number;
  passages: LabPassage[];
}

/**
 * The most passages on one page, so that an answer stays well under what a hosted server may send. Where a vector has more
 * than 384 numbers, there are fewer on it.
 */
const VECTORS_PER_PAGE = 1000;
/** What one request to embed may hold: so many texts, each of so many characters. */
export const EMBED_LIMITS = { texts: 16, chars: QUESTION_CHARS } as const;

/** One page of the passages this person can read, by file and then by place in it, with their vectors. No `documentIds`, or none in it: every file. */
export function getVectors(
  { offset = 0, limit = VECTORS_PER_PAGE, documentIds }: { offset?: number; limit?: number; documentIds?: string[] } = {},
  signal?: AbortSignal
): Promise<LabVectorsPage> {
  const query = new URLSearchParams({ offset: String(offset), limit: String(limit) });
  if (documentIds?.length) query.set("document_ids", documentIds.join(","));
  return apiFetch(`/api/v1/lab/vectors?${query}`, { signal });
}

/** The vectors of up to 16 texts, made the way a question's is. It counts as one search for every 2,000 characters begun, all the texts together. */
export function embed(texts: string[], signal?: AbortSignal): Promise<PackedRows> {
  return apiFetch("/api/v1/lab/embed", { method: "POST", body: { texts }, signal });
}

/** `rows` rows as the lab needs them: numbers, each row of length 1. */
export function unpack(packed: PackedRows, rows: number): Vectors {
  const vectors = fromBase64(packed.vectors_b64, packed.dimension);
  // One row short, and every number after it would belong to the wrong text.
  if (vectors.count !== rows) throw new Error("The server sent a different number of vectors than it was asked for. Try again.");
  if (!packed.normalized) normalizeRows(vectors.data, vectors.dim);
  return vectors;
}

// ---- More than one request holds ------------------------------------- //

export interface InStepsOptions {
  signal?: AbortSignal;
  /** Called after each request with how many of how many are in. */
  onProgress?: (done: number, total: number) => void;
}

/** Texts or passages with their vectors: vector i belongs to number i. */
interface Embedded {
  model: string;
  vectors: Vectors;
}

export interface PassageVectors extends Embedded {
  passages: LabPassage[];
  /** How many more there are that another embedding model made the vectors of, which cannot be compared with these. */
  leftOut: number;
}

/** How often the pages are read again from the first when the files change while they are being read. */
const READS = 3;

/** Every passage this person can read with its vector, a page at a time. */
export async function getAllVectors({ signal, onProgress }: InStepsOptions = {}): Promise<PassageVectors> {
  for (let read = 1; read <= READS; read++) {
    const all = await readPages(signal, onProgress);
    if (all) return all;
  }
  throw new Error("Your files kept changing while their passages were being read. Try again in a moment.");
}

/**
 * Whether a page goes on where the one before it ended. The passages of a file are numbered from 0 without a gap, and
 * two can share a number. When a file is deleted, all that comes after it moves up, though a new one can keep the total.
 */
function goesOn(last: LabPassage, next: LabPassage): boolean {
  if (next.doc_id !== last.doc_id) return next.chunk_index === 0;
  const step = next.chunk_index - last.chunk_index;
  return step === 1 || (step === 0 && next.chunk_id !== last.chunk_id);
}

/** The pages from first to last, or null when they do not belong together: a file came or went between two of them. */
async function readPages(signal: AbortSignal | undefined, onProgress: InStepsOptions["onProgress"]): Promise<PassageVectors | null> {
  let page = await getVectors({}, signal);
  const { model, dimension: dim, total } = page;
  const data = new Float32Array(total * dim);
  const passages: LabPassage[] = [];
  for (;;) {
    signal?.throwIfAborted();
    const done = passages.length + page.passages.length;
    const [last, next] = [passages.at(-1), page.passages.at(0)];
    if (page.total !== total || page.model !== model || done > total || (!next && done < total) || (last && next && !goesOn(last, next))) return null;
    data.set(unpack(page, page.passages.length).data, passages.length * dim);
    passages.push(...page.passages);
    onProgress?.(done, total);
    if (done === total) return { model, vectors: { data, dim, count: total }, passages, leftOut: page.left_out };
    page = await getVectors({ offset: done }, signal);
  }
}

/** The vectors of any number of texts, 16 to a request, one request after another. */
export async function embedAll(texts: string[], { signal, onProgress }: InStepsOptions = {}): Promise<Embedded> {
  let all: Embedded | null = null;
  for (let at = 0; at < texts.length; at += EMBED_LIMITS.texts) {
    const some = texts.slice(at, at + EMBED_LIMITS.texts);
    const answer = await embed(some, signal);
    signal?.throwIfAborted();
    const { data, dim } = unpack(answer, some.length);
    all ??= { model: answer.model, vectors: { data: new Float32Array(texts.length * dim), dim, count: texts.length } };
    all.vectors.data.set(data, at * dim);
    onProgress?.(at + some.length, texts.length);
  }
  return all ?? { model: "", vectors: { data: new Float32Array(0), dim: 0, count: 0 } };
}
