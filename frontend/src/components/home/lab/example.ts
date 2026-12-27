/** The worked example of the home page as the index lab takes it. */

import type { MapPassage } from "@/components/lab/PassageMap";
import libraryFile from "@/content/example/library.json";
import questionsFile from "@/content/example/questions.json";
import { versioned } from "@/lib/example/address";
import type { ExampleLibrary, ExampleQuestion } from "@/lib/example/types";
import { createLab, type Lab } from "@/lib/lab/client";
import type { Projection } from "@/lib/lab/pca";
import type { Hit, Vectors } from "@/lib/lab/types";
import { fromBase64, row } from "@/lib/lab/vectors";
import { readable } from "@/lib/utils/evidence";
import { titled } from "../answered";

const library = libraryFile as ExampleLibrary;
export const { count: COUNT, dimension: DIM } = library;

/** How many passages a search is to find. */
export const K = 5;
/** How many passages are used as questions too. Recall over five questions alone would go up and down in leaps. */
export const PASSAGES_ASKED = 25;

/** Every passage, under the title of its file. */
export const PASSAGES: readonly MapPassage[] = library.passages.map((passage) => {
  const { doc_id, chunk_index, page_number } = passage;
  const { text, before } = readable(passage);
  return titled({ doc_id, document_name: passage.document_name, chunk_index, page_number, preview: `${before ? "… " : ""}${text.slice(0, 160)}` }, library.documents);
});

/** Where a passage of the steps stands among `PASSAGES`. */
export const rowOf = (chunkId: string): number => library.passages.findIndex((passage) => passage.chunk_id === chunkId);

export type Question = { id: string; question: string; vector: Float32Array };

export const QUESTIONS: readonly Question[] = (questionsFile as unknown as ExampleQuestion[]).map(({ id, question, vector_b64 }) => ({
  id, question, vector: fromBase64(vector_b64, DIM).data,
}));

export type Example = {
  /** Holds the example's vectors. */
  lab: Lab;
  projection: Projection;
  /** What indexes are measured with: the example's questions, in their order, and then some of its passages. */
  asked: Vectors;
  /** For each of them its true nearest K, from the exact scan. */
  truth: Hit[][];
};

/**
 * Puts the vectors in a lab, which goes when `signal` says so, now or later. `sent` is the server's answer to the request
 * for them, and `onProgress` hears the share that has arrived. A failure is an Error whose message says what a visitor can
 * do about it; what happened is its `cause`.
 */
export async function openExample(sent: Promise<Response>, signal: AbortSignal, onProgress: (done: number) => void): Promise<Example> {
  const vectors = await receive(sent, onProgress);
  const lab = createLab();
  signal.addEventListener("abort", () => lab.close());
  await lab.load(vectors);
  const asked = askedOf(vectors);
  const [projection, truth] = await Promise.all([lab.project(), lab.trueHits(asked, K)]);
  return { lab, projection, asked, truth };
}

let placing: Promise<Projection> | null = null;

/** Where the passages lie on the map, for a page that needs no lab. Worked out once, and again only if that failed. */
export function placeExample(): Promise<Projection> {
  placing ??= place().catch((error: unknown) => {
    placing = null;
    throw error;
  });
  return placing;
}

async function place(): Promise<Projection> {
  const vectors = await receive(fetch(versioned(library.vectors)), () => {});
  const lab = createLab();
  try {
    await lab.load(vectors);
    return await lab.project();
  } finally {
    lab.close();
  }
}

const lost = (cause: unknown): never => { throw new Error("The example did not arrive. Check your connection and try again.", { cause }); };

async function receive(sent: Promise<Response>, onProgress: (done: number) => void): Promise<Vectors> {
  const answer = await sent.catch(lost);
  if (!answer.ok || !answer.body) {
    throw new Error("The server could not send the example. Try again in a moment, or load the page again.", { cause: `HTTP ${answer.status}` });
  }
  const reader = answer.body.getReader();
  const bytes = new Uint8Array(COUNT * DIM * Float32Array.BYTES_PER_ELEMENT);
  let here = 0;
  for (let part = await reader.read().catch(lost); !part.done; part = await reader.read().catch(lost)) {
    if (here + part.value.length <= bytes.length) bytes.set(part.value, here);
    here += part.value.length;
    onProgress(Math.min(here / bytes.length, 1));
  }
  if (here !== bytes.length) {
    throw new Error("The example on the server does not belong to this page any more. Load the page again.", { cause: `${here} bytes in place of ${bytes.length}` });
  }
  return { data: new Float32Array(bytes.buffer), dim: DIM, count: COUNT };
}

function askedOf(vectors: Vectors): Vectors {
  const passages = Array.from({ length: PASSAGES_ASKED }, (_, i) => row(vectors, Math.floor((i * COUNT) / PASSAGES_ASKED)));
  const all = [...QUESTIONS.map(({ vector }) => vector), ...passages];
  const data = new Float32Array(all.length * DIM);
  all.forEach((vector, i) => data.set(vector, i * DIM));
  return { data, dim: DIM, count: all.length };
}
