/**
 * Rotated (OPQ, optimised product quantisation): the vectors are turned before they are compressed, so that their codes
 * lose less.
 *
 * Compression (pq.ts) cuts a vector into m parts and describes each with the same number of bits, whether the vectors
 * differ much in that part or hardly at all. A turn changes no length and no similarity, so the rest of an index works
 * on turned vectors just as well. It only changes the numbers they are written in, and with them what each part has to
 * describe. The turn is found in two steps:
 *
 *   1. Share out: the directions along which the vectors differ are dealt to the parts, the strongest first, so that
 *      every part gets about as much to describe as any other.
 *   2. Learn, in rounds: compress the turned vectors, then turn the vectors again, as close as they get to what their
 *      codes say.
 *
 * Both are from Ge, He, Ke and Sun, "Optimized Product Quantization for Approximate Nearest Neighbor Search" (2013).
 * The first does most of the work. FAISS has only the second, from a random turn: on real passages, 25 rounds of that
 * got less far than the first step alone.
 */

import { dotEach, nearestCentres } from "../kmeans";
import type { ChangeMaker, Progress, Settings } from "../parts";
import { BITS, PARTS, compress } from "../pq";
import type { ParamSpec, Vectors } from "../types";
import { setting } from "../vectors";
import { centred, closestRotation, products, sampleOf, strongestFirst } from "./matrix";

const ROUNDS: ParamSpec = {
  key: "opq_iters",
  label: "Rounds of learning",
  when: "build",
  min: 0,
  max: 20,
  step: 1,
  default: 4,
  // 4 for up to 1,000 vectors, then fewer, and none from 3,000 on. On real passages in 16 parts, 4 rounds found 5 more of the
  // 100 nearest among 300, 2 more among 1,000, and hardly any among 3,000. There, each takes a second.
  suggest: (count) => Math.min(Math.max(Math.round(6 - count / 500), 0), 4),
};

/** How many vectors the turn is learned from at most. Learned from all of 50,000, codes lost only 0.4% less than from 10,000. */
const SAMPLE = 10_000;

/** Codebooks of 64 entries at most while learning: larger ones take longer, and no more is found with the turn they lead to. */
const MOST_BITS = 6;

/** A direction with less than this share of the strength of the strongest is there by rounding only: nothing varies along it. */
const ROUNDING = 1e-9;

export const opq: ChangeMaker = {
  id: "opq",
  name: "Rotated",
  term: "OPQ",
  params: [PARTS, ROUNDS],
  factory: ({ m }) => `OPQ${m}`,
  train(vectors, settings, seed, onProgress) {
    const { dim } = vectors;
    const rotation = findRotation(vectors, settings, seed, onProgress);
    return {
      dim,
      bytes: rotation.byteLength,
      apply: (from, fromAt, to, toAt) => dotEach(from, fromAt, rotation, dim, to, toAt),
    };
  },
};

/** The rotation, row by row: number r of a turned vector is the dot product of the vector with row r. */
function findRotation(vectors: Vectors, settings: Settings, seed: number, onProgress?: Progress): Float32Array {
  const { dim } = vectors;
  const m = setting(PARTS, settings.m, vectors);
  // As many entries as the codes will have, where that is fewer: a turn learned with larger codebooks suits the codes less.
  const nbits = Math.min(setting(BITS, settings.nbits, vectors), MOST_BITS);
  const rounds = setting(ROUNDS, settings.opq_iters, vectors);
  const sample = centred(sampleOf(vectors, SAMPLE, seed));
  const sizes = partSizes(dim, m);
  let rotation = shareOut(sample, dim, sizes);
  let books: Float32Array[] | undefined;
  for (let round = 1; round <= rounds; round++) {
    onProgress?.(round / (rounds + 1));
    const turned = new Float32Array(sample.length);
    for (let at = 0; at < sample.length; at += dim) dotEach(sample, at, rotation, dim, turned, at);
    books ??= compress({ data: turned, dim, count: turned.length / dim }, { parts: m, nbits, seed }).books;
    rotation = learn(sample, turned, dim, sizes, books);
  }
  onProgress?.(1);
  return rotation;
}

/** How many numbers each part gets. Compression itself is asked: for a single vector, every codebook has one entry. */
function partSizes(dim: number, m: number): number[] {
  const { books } = compress({ data: new Float32Array(dim), dim, count: 1 }, { parts: m, nbits: BITS.min, seed: 0 });
  return books.map((book) => book.length);
}

/**
 * Step 1. How much a part has to describe is the product of the strengths of its directions, or here the sum of their
 * logarithms: doubling the strength of any one of them costs the same half a bit. They are counted from the level of
 * rounding, so that a direction counts for something as soon as anything varies along it. Every direction goes to the
 * part that has least so far and still has room.
 *
 * Those along which nothing varies fill up what is left. With 300 vectors of 384 numbers these are 85 at least. All the
 * vectors hold the same number there, which costs the codes nothing and moves no vector ahead of another.
 */
function shareOut(sample: Float32Array, dim: number, sizes: number[]): Float32Array {
  const { rows, strengths } = strongestFirst(products(sample, dim), dim);
  const nothing = strengths[0] * ROUNDING || 1;
  const dealt: number[][] = sizes.map(() => []);
  const load = new Float64Array(sizes.length);
  strengths.forEach((strength, direction) => {
    let to = -1;
    for (let p = 0; p < sizes.length; p++) if (dealt[p].length < sizes[p] && (to < 0 || load[p] < load[to])) to = p;
    dealt[to].push(direction);
    load[to] += Math.log2(Math.max(strength / nothing, 1));
  });
  const rotation = new Float32Array(dim * dim);
  dealt.flat().forEach((direction, r) => rotation.set(rows.subarray(direction * dim, (direction + 1) * dim), r * dim));
  return rotation;
}

/**
 * Step 2, one round. In every part, each entry of the codebook moves to the average of the vectors it stands for (in
 * `books` itself), and then pulls them towards itself. The rotation that follows all these pulls best is the new one.
 * What the codes lose over the sample can only go down, since neither step makes it larger.
 */
function learn(sample: Float32Array, turned: Float32Array, dim: number, sizes: number[], books: Float32Array[]): Float32Array {
  const count = sample.length / dim;
  const pulls = new Float64Array(dim * dim);
  let from = 0;
  for (const [p, size] of sizes.entries()) {
    const part = new Float32Array(count * size);
    for (let i = 0; i < count; i++) for (let d = 0; d < size; d++) part[i * size + d] = turned[i * dim + from + d];
    const entryOf = nearestCentres(part, size, books[p]);

    const members = new Int32Array(books[p].length / size);
    const partSums = new Float64Array(members.length * size);
    const wholeSums = new Float64Array(members.length * dim);
    for (let i = 0; i < count; i++) {
      const entry = entryOf[i];
      members[entry]++;
      for (let d = 0; d < size; d++) partSums[entry * size + d] += part[i * size + d];
      for (let d = 0; d < dim; d++) wholeSums[entry * dim + d] += sample[i * dim + d];
    }
    for (let entry = 0; entry < members.length; entry++) {
      if (members[entry] === 0) continue;
      for (let d = 0; d < size; d++) {
        const average = partSums[entry * size + d] / members[entry];
        books[p][entry * size + d] = average;
        const row = (from + d) * dim;
        for (let i = 0; i < dim; i++) pulls[row + i] += average * wholeSums[entry * dim + i];
      }
    }
    from += size;
  }
  return Float32Array.from(closestRotation(pulls, dim));
}
