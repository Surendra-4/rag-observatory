/** Questions as vectors, which is how they are compared with the passages. The server makes them, up to 16 at a time. */

import { labApi } from "@/lib/api";
import { EMBED_LIMITS, type InStepsOptions, type PassageVectors } from "@/lib/api/lab";
import type { Vectors } from "@/lib/lab/types";
import { row } from "@/lib/lab/vectors";

/**
 * Kept for as long as the passages they are compared with are here. Both sections take from it, so a question costs its
 * search once, however often it is measured or tried.
 */
const known = new WeakMap<PassageVectors, Map<string, Float32Array>>();

/** The vector of a question that has been turned into one already. */
export const vectorOf = (data: PassageVectors, text: string): Float32Array | null => known.get(data)?.get(text) ?? null;

const unknown = (data: PassageVectors, texts: readonly string[]): string[] => [...new Set(texts)].filter((text) => !vectorOf(data, text));

/** The texts as the server is asked for them, a request at a time. */
const requests = (texts: readonly string[]): string[][] => Array.from({ length: Math.ceil(texts.length / EMBED_LIMITS.texts) }, (_, i) => texts.slice(i * EMBED_LIMITS.texts, (i + 1) * EMBED_LIMITS.texts));

/** Characters as the server counts them. An emoji is one of them, and two in a string. */
const lengthOf = (text: string): number => [...text].length;

/** How many searches it takes to have the vectors of all of these: the texts of a request count together, as one search for every 2,000 characters begun. */
export const searchesFor = (data: PassageVectors, texts: readonly string[]): number =>
  requests(unknown(data, texts)).reduce((sum, some) => sum + Math.ceil(some.reduce((all, text) => all + lengthOf(text), 0) / EMBED_LIMITS.chars), 0);

/** The server's model is not the one the passages went through, so their vectors cannot be compared. Reading the passages again helps. */
export class OtherModelError extends Error {
  constructor() {
    super("The server turns text into vectors with another model now than when your passages were read. They have to be read again first.");
  }
}

/** The vectors of `texts`, in their order. `onProgress` hears how many of the unknown ones are in. */
export async function vectorsOf(data: PassageVectors, texts: readonly string[], { signal, onProgress }: InStepsOptions = {}): Promise<Vectors> {
  const missing = unknown(data, texts);
  const kept = known.get(data) ?? new Map<string, Float32Array>();
  known.set(data, kept);
  // A request at a time, each kept as it comes in: when a later one is refused, the ones before it are not paid for again.
  let done = 0;
  for (const some of requests(missing)) {
    onProgress?.(done, missing.length);
    done += some.length;
    const { model, vectors } = await labApi.embedAll(some, { signal });
    if (model !== data.model) throw new OtherModelError();
    some.forEach((text, i) => kept.set(text, row(vectors, i)));
  }
  const { dim } = data.vectors;
  const all = new Float32Array(texts.length * dim);
  texts.forEach((text, i) => {
    const vector = kept.get(text);
    // With zeros in its place the question would be equally far from everything, and what is found for it would be made up.
    if (vector?.length !== dim) {
      kept.delete(text);
      throw new Error(`No whole vector came for the question “${text.length > 60 ? `${text.slice(0, 60)}…` : text}”, so nothing can be measured with it. Try again.`);
    }
    all.set(vector, i * dim);
  });
  return { data: all, dim, count: texts.length };
}
