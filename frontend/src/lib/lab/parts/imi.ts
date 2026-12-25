/**
 * Two-part clusters (inverted multi-index, IMI): every vector is cut in two halves, and each half has centres of its
 * own. A cell is a pair of them, so 32 centres for each half make 1,024 cells, and a search puts all of these in order
 * after comparing the question with 64 half centres.
 *
 * Which pairs occur is up to the vectors. Many never do, so a good part of the cells is empty. A search passes over
 * those and does not count them: `nprobe` is how many cells it looks into, and each of them holds something.
 */

import { cellAfterCell } from "../ivf";
import { dotEach, kmeans, nearestCentres } from "../kmeans";
import type { SortMaker } from "../parts";
import type { ParamSpec, Vectors } from "../types";
import { dot, setting } from "../vectors";

const BITS: ParamSpec = {
  key: "imi_bits",
  label: "Bits per half",
  when: "build",
  min: 1,
  max: 8,
  step: 1,
  default: 6,
  // About as many cells as vectors.
  suggest: (count) => Math.min(Math.max(Math.round(Math.log2(count) / 2), 1), 8),
};
const PROBES: ParamSpec = {
  key: "nprobe",
  label: "Cells searched",
  when: "search",
  min: 1,
  max: 4 ** 8,
  step: 1,
  default: 110,
  // Twice the square root of the count: among 300 to 3,000 real passages that finds 93 to 95% of the true nearest. Among a few dozen that is every cell with something in it.
  suggest: (count) => Math.min(Math.max(Math.min(Math.ceil(2 * Math.sqrt(count)), Math.ceil(count / 4)), 1), 4 ** 8),
};

/** One half of a vector, and the centres it is sorted by. */
type Half = {
  /** Its first number in a vector, and how many it has. */
  from: number;
  size: number;
  k: number;
  /** k * size. A centre is the mean of the halves that belong to it, so it is not of length 1. */
  centres: Float32Array;
  /** For each centre, half of its squared length. */
  halfSquares: Float32Array;
};

/** Finds the centres of one half, and for each vector the one its half is nearest to. */
function learnHalf(
  { data, dim, count }: Vectors,
  { from, size, wanted, seed }: { from: number; size: number; wanted: number; seed: number },
  onProgress: (done: number) => void,
): { half: Half; nearest: Int32Array } {
  const part = new Float32Array(count * size);
  for (let i = 0; i < count; i++) part.set(data.subarray(i * dim + from, i * dim + from + size), i * size);
  const centres = kmeans(part, size, wanted, seed, { onProgress: (done) => onProgress(done * 0.8) });
  const nearest = nearestCentres(part, size, centres, { onProgress: (done) => onProgress(0.8 + done * 0.2) });
  const k = centres.length / size;
  const halfSquares = Float32Array.from({ length: k }, (_, c) => dot(centres, c * size, centres, c * size, size) / 2);
  return { half: { from, size, k, centres, halfSquares }, nearest };
}

/**
 * The centres of one half in order, the nearest to the question first, and how close each is.
 * |q - c|² = |q|² - 2 (q·c - |c|² / 2), so the nearest centre has the highest q·c - |c|² / 2, and adding this up over
 * both halves tells how close a pair is.
 */
function rank({ from, size, k, centres, halfSquares }: Half, query: Float32Array): { order: Int32Array; closeness: Float64Array } {
  const products = new Float32Array(k);
  dotEach(query, from, centres, size, products);
  const each = new Float64Array(k);
  for (let c = 0; c < k; c++) each[c] = products[c] - halfSquares[c];
  const order = new Int32Array(k).map((_, c) => c).sort((a, b) => each[b] - each[a] || a - b);
  return { order, closeness: each.map((_, place) => each[order[place]]) };
}

/** Puts the first of a heap of rows, whose closeness has gone down, where it now belongs. The closest is always first. */
function sink(rows: Int32Array, closeness: Float64Array): void {
  const row = rows[0];
  let at = 0;
  for (;;) {
    let below = 2 * at + 1;
    if (below + 1 < rows.length && closeness[rows[below + 1]] > closeness[rows[below]]) below++;
    if (below >= rows.length || closeness[rows[below]] <= closeness[row]) break;
    rows[at] = rows[below];
    at = below;
  }
  rows[at] = row;
}

export const imi: SortMaker = {
  id: "imi",
  name: "Two-part clusters",
  term: "IMI",
  params: [BITS, PROBES],
  factory: ({ imi_bits }) => `IMI2x${imi_bits}`,
  train(vectors, settings, seed, onProgress) {
    const { count, dim } = vectors;
    const wanted = 2 ** setting(BITS, settings.imi_bits, vectors);
    const cut = dim >> 1;
    const { half: first, nearest: inFirst } = learnHalf(vectors, { from: 0, size: cut, wanted, seed }, (done) => onProgress?.(done / 2));
    const { half: second, nearest: inSecond } = learnHalf(vectors, { from: cut, size: dim - cut, wanted, seed: seed + 1 }, (done) => onProgress?.((1 + done) / 2));

    const cells = first.k * second.k;
    const cellOf = new Int32Array(count);
    for (let i = 0; i < count; i++) cellOf[i] = inFirst[i] * second.k + inSecond[i];
    const { members, starts } = cellAfterCell(cellOf, cells);
    const filled = new Set(cellOf).size;
    const usualProbes = setting(PROBES, settings.nprobe, vectors);
    onProgress?.(1);

    return {
      cells,
      cellOf,
      members: (cell) => members.subarray(starts[cell], starts[cell + 1]),
      centre(cell) {
        const pair = new Float32Array(dim);
        const a = Math.floor(cell / second.k) * first.size;
        const b = (cell % second.k) * second.size;
        pair.set(first.centres.subarray(a, a + first.size));
        pair.set(second.centres.subarray(b, b + second.size), first.size);
        return pair;
      },
      /**
       * The pairs with one centre of the first half make a row, which goes from near to far along the centres of the
       * second half. So the nearest pair that is left is always the next one of some row (the multi-sequence algorithm).
       */
      nearest(query, { nprobe = usualProbes }, work) {
        const a = rank(first, query);
        const b = rank(second, query);
        work.compared += first.k + second.k;
        // The rows by how close their next pair is, as a heap. At the start they are in order, and that is one.
        const rows = a.order.map((_, row) => row);
        const next = new Int32Array(first.k);
        const closeness = a.closeness.map((one) => one + b.closeness[0]);
        const found: number[] = [];
        const most = Math.min(nprobe, filled);
        for (let passed = 0; passed < cells && found.length < most; passed++) {
          const row = rows[0];
          const cell = a.order[row] * second.k + b.order[next[row]];
          if (starts[cell] < starts[cell + 1]) found.push(cell);
          next[row]++;
          closeness[row] = next[row] < second.k ? a.closeness[row] + b.closeness[next[row]] : -Infinity;
          sink(rows, closeness);
        }
        return found;
      },
      bytes: [first, second].reduce((sum, half) => sum + half.centres.byteLength + half.halfSquares.byteLength, members.byteLength + starts.byteLength),
    };
  },
};
