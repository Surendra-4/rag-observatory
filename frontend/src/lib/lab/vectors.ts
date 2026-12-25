/** Small numeric helpers every index in the lab is built from. */

import type { Hit, ParamSpec, Vectors } from "./types";

/**
 * Dot product of a[aAt .. aAt + dim) and b[bAt .. bAt + dim). For normalised vectors: the cosine similarity.
 * The plain loop is meant. In V8, two or more numbers per turn gain a sixth at best on long vectors, and on the short
 * ones of compressed indexes they lose a third or more.
 */
export function dot(a: Float32Array, aAt: number, b: Float32Array, bAt: number, dim: number): number {
  let sum = 0;
  for (let i = 0; i < dim; i++) sum += a[aAt + i] * b[bAt + i];
  return sum;
}

/** Vector i as a view into the shared data (no copy). */
export function row(vectors: Vectors, i: number): Float32Array {
  return vectors.data.subarray(i * vectors.dim, (i + 1) * vectors.dim);
}

/** Refuses a question that is longer or shorter than the vectors, as one from another embedding model is: its scores would mean nothing. */
export function checkQuery(query: Float32Array, dim: number): void {
  if (query.length !== dim) throw new RangeError(`a query of ${query.length} numbers cannot be compared with vectors of ${dim}`);
}

/** A setting as given, rounded and kept within its range. If none is given: the suggestion for these vectors, or else the default. */
export function setting(spec: ParamSpec, given: number | boolean | undefined, { count, dim }: Vectors): number {
  if (given === undefined) return spec.suggest?.(count, dim) ?? spec.default;
  return Math.min(Math.max(Math.round(numberFor(spec, given)), spec.min), spec.max);
}

/** The most candidates to suggest among few vectors: a third of them. With more, a search looks at nearly all there are, and nothing is left for it to miss. */
export const aThirdOf = (count: number): number => Math.max(Math.round(count / 3), 10);

/** What was given for a setting, if it is a number. Anything else is a mistake, and the suggested value in its place would hide it. */
export function numberFor({ label }: ParamSpec, given: unknown): number {
  if (typeof given !== "number" || !Number.isFinite(given)) throw new TypeError(`${label} must be a number, not “${String(given)}”.`);
  return given;
}

/** How many vectors of dim numbers `length` numbers make. Throws when they do not make whole ones. */
function countRows(length: number, dim: number): number {
  const rows = length === 0 ? 0 : length / dim;
  if (!Number.isInteger(rows)) throw new RangeError(`${length} numbers do not make whole vectors of ${dim}`);
  return rows;
}

/** Scale every row to length 1, in place. A row of zeros stays as it is. */
export function normalizeRows(data: Float32Array, dim: number): void {
  const rows = countRows(data.length, dim);
  for (let r = 0; r < rows; r++) {
    const at = r * dim;
    const length = Math.sqrt(dot(data, at, data, at, dim));
    if (length > 0) for (let i = 0; i < dim; i++) data[at + i] /= length;
  }
}

/**
 * Vectors as the server sends them: base64 of count * dim little-endian float32 values, row by row.
 * Throws when they do not make whole vectors, as when a download was cut off.
 */
export function fromBase64(encoded: string, dim: number): Vectors {
  const text = atob(encoded);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  const count = countRows(bytes.length / 4, dim);
  return { data: new Float32Array(bytes.buffer), dim, count };
}

/** A repeatable source of numbers from 0 (included) to 1 (excluded): the same seed gives the same sequence. */
export function rng(seed: number): () => number {
  // In an array, because a plain variable of this size would be stored anew in memory at every draw.
  const state = Int32Array.of(seed);
  return () => {
    state[0] += 0x6d2b79f5;
    let t = state[0];
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Keeps the k best of everything offered: the highest scores, and among equal scores the lower ids,
 * so that results do not depend on the order of offering. A score that is not a number is never kept.
 */
export class TopK {
  private readonly k: number;
  private readonly ids: Int32Array;
  private readonly scores: Float64Array;
  private size = 0;

  constructor(k: number) {
    this.k = k > 0 ? Math.floor(k) : 0;
    this.ids = new Int32Array(this.k);
    this.scores = new Float64Array(this.k);
  }

  offer(id: number, score: number): void {
    if (this.k === 0) return;
    if (this.size < this.k) {
      if (Number.isNaN(score)) return;
      let i = this.size++;
      this.ids[i] = id;
      this.scores[i] = score;
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (!this.worse(i, parent)) break;
        this.swap(i, parent);
        i = parent;
      }
      return;
    }
    // Full: the worst kept hit is at the top. Replace it only with something better.
    if (!(score > this.scores[0] || (score === this.scores[0] && id < this.ids[0]))) return;
    this.ids[0] = id;
    this.scores[0] = score;
    let i = 0;
    for (;;) {
      const left = 2 * i + 1;
      const right = left + 1;
      let worst = i;
      if (left < this.size && this.worse(left, worst)) worst = left;
      if (right < this.size && this.worse(right, worst)) worst = right;
      if (worst === i) break;
      this.swap(i, worst);
      i = worst;
    }
  }

  /** Best first. */
  sorted(): Hit[] {
    const hits: Hit[] = [];
    for (let i = 0; i < this.size; i++) hits.push({ id: this.ids[i], score: this.scores[i] });
    return hits.sort((a, b) => b.score - a.score || a.id - b.id);
  }

  /** Whether the hit at i is worse than the one at j: a lower score, or the same score and a higher id. */
  private worse(i: number, j: number): boolean {
    return this.scores[i] < this.scores[j] || (this.scores[i] === this.scores[j] && this.ids[i] > this.ids[j]);
  }

  private swap(i: number, j: number): void {
    const id = this.ids[i];
    const score = this.scores[i];
    this.ids[i] = this.ids[j];
    this.scores[i] = this.scores[j];
    this.ids[j] = id;
    this.scores[j] = score;
  }
}
