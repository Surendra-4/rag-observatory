/**
 * k-means: finds a few centres that stand for many points. Every point belongs to its nearest
 * centre, every centre moves to the middle of its points, and this repeats until no point changes
 * centre. Clusters (IVF) finds its cells this way, Compressed (PQ) the typical values of a part of a vector.
 */

import { rng } from "./vectors";

/** How many points to learn from, for each centre. With twice as many, Clusters over 50,000 vectors found 1% more and took almost twice as long to build. */
const POINTS_PER_CENTRE = 64;

type KMeansOptions = {
  /**
   * For points of length 1, compared by cosine similarity: the centres get length 1 as well.
   * Otherwise points are compared by squared distance, and a centre is the mean of its points.
   */
  cosine?: boolean;
  /** The most rounds to make. */
  rounds?: number;
  /** Called with a number from 0 to 1. */
  onProgress?: (done: number) => void;
};

/**
 * Finds k centres and returns them row by row. If the points have fewer than k different values,
 * each of those is a centre and there are no others. The same input and seed give the same centres.
 */
export function kmeans(
  points: Float32Array,
  dim: number,
  k: number,
  seed: number,
  { cosine = false, rounds = 10, onProgress }: KMeansOptions = {},
): Float32Array {
  const random = rng(seed);
  const learned = pick(points, dim, k * POINTS_PER_CENTRE, random);
  const centres = spreadOut(learned, dim, k, random);
  let centreOf: Int32Array = new Int32Array(0);
  for (let round = 0; round < rounds; round++) {
    const nearest = nearestCentres(learned, dim, centres, { cosine });
    if (nearest.every((centre, i) => centre === centreOf[i])) break;
    centreOf = nearest;
    moveCentres(learned, dim, centres, centreOf, cosine, random);
    onProgress?.((round + 1) / rounds);
  }
  onProgress?.(1);
  return centres;
}

/** For every point the number of its nearest centre, the lowest number among equals. */
export function nearestCentres(
  points: Float32Array,
  dim: number,
  centres: Float32Array,
  { cosine = false, onProgress }: Pick<KMeansOptions, "cosine" | "onProgress"> = {},
): Int32Array {
  const k = centres.length / dim;
  // |p - c|² = |p|² - 2 (p·c - |c|² / 2), so the nearest centre has the highest p·c - |c|² / 2.
  // Between centres of length 1 the highest p·c decides alone.
  const half = cosine ? new Float32Array(k) : squaredLengths(centres, dim).map((square) => square / 2);
  const products = new Float32Array(k);
  const nearest = new Int32Array(points.length / dim);
  for (let i = 0; i < nearest.length; i++) {
    dotEach(points, i * dim, centres, dim, products);
    let best = 0;
    for (let c = 1; c < k; c++) if (products[c] - half[c] > products[best] - half[best]) best = c;
    nearest[i] = best;
    if (i % 1024 === 0) onProgress?.(i / nearest.length);
  }
  return nearest;
}

/**
 * The dot product of one point with every row, written to `out` from `outAt` on. Four rows at a time
 * is twice as fast as one by one, and nearly all the time of a build is spent here.
 */
export function dotEach(point: Float32Array, at: number, rows: Float32Array, dim: number, out: Float32Array, outAt = 0): void {
  const count = rows.length / dim;
  let r = 0;
  for (; r + 3 < count; r += 4) {
    const at0 = r * dim;
    const at1 = at0 + dim;
    const at2 = at1 + dim;
    const at3 = at2 + dim;
    let sum0 = 0;
    let sum1 = 0;
    let sum2 = 0;
    let sum3 = 0;
    for (let i = 0; i < dim; i++) {
      const x = point[at + i];
      sum0 += x * rows[at0 + i];
      sum1 += x * rows[at1 + i];
      sum2 += x * rows[at2 + i];
      sum3 += x * rows[at3 + i];
    }
    out[outAt + r] = sum0;
    out[outAt + r + 1] = sum1;
    out[outAt + r + 2] = sum2;
    out[outAt + r + 3] = sum3;
  }
  for (; r < count; r++) {
    let sum = 0;
    for (let i = 0; i < dim; i++) sum += point[at + i] * rows[r * dim + i];
    out[outAt + r] = sum;
  }
}

/** The squared length of every row, added up in the same order as in dotEach, so that a row is exactly 0 away from itself. */
function squaredLengths(rows: Float32Array, dim: number): Float32Array {
  const squares = new Float32Array(rows.length / dim);
  for (let r = 0; r < squares.length; r++) {
    let sum = 0;
    for (let i = r * dim; i < (r + 1) * dim; i++) sum += rows[i] * rows[i];
    squares[r] = sum;
  }
  return squares;
}

/** At most `most` of the points, each as likely as the others, in their order. */
function pick(points: Float32Array, dim: number, most: number, random: () => number): Float32Array {
  const count = Math.floor(points.length / dim);
  if (count <= most) return points.subarray(0, count * dim);
  const picked = new Float32Array(most * dim);
  let wanted = most;
  for (let i = 0; wanted > 0; i++) {
    if (random() * (count - i) >= wanted) continue;
    picked.set(points.subarray(i * dim, (i + 1) * dim), (most - wanted) * dim);
    wanted--;
  }
  return picked;
}

/**
 * Starting centres that lie far apart (k-means++). Each is one of the points, picked at random, and
 * the farther a point lies from the centres so far (squared), the likelier it is to be the next.
 */
function spreadOut(points: Float32Array, dim: number, k: number, random: () => number): Float32Array {
  const count = points.length / dim;
  const centres = new Float32Array(Math.min(k, count) * dim);
  const squares = squaredLengths(points, dim);
  const products = new Float32Array(count);
  const distance = new Float64Array(count).fill(Infinity);
  let next = Math.floor(random() * count);
  for (let at = 0; at < centres.length; at += dim) {
    centres.set(points.subarray(next * dim, (next + 1) * dim), at);
    dotEach(centres, at, points, dim, products);
    let total = 0;
    for (let i = 0; i < count; i++) {
      const fromNew = squares[i] + squares[next] - 2 * products[i]; // |p - c|²
      distance[i] = Math.max(Math.min(distance[i], fromNew), 0);
      total += distance[i];
    }
    if (total === 0) return centres.slice(0, at + dim); // Every point lies on a centre already.
    const target = random() * total;
    next = -1;
    for (let sum = 0; sum <= target; ) sum += distance[++next];
  }
  return centres;
}

/** Moves every centre to the middle of its points. */
function moveCentres(
  points: Float32Array,
  dim: number,
  centres: Float32Array,
  centreOf: Int32Array,
  cosine: boolean,
  random: () => number,
): void {
  const size = new Int32Array(centres.length / dim);
  const sum = new Float64Array(centres.length);
  for (let i = 0; i < centreOf.length; i++) {
    const from = i * dim;
    const to = centreOf[i] * dim;
    for (let d = 0; d < dim; d++) sum[to + d] += points[from + d];
    size[centreOf[i]]++;
  }
  for (let c = 0; c < size.length; c++) {
    const at = c * dim;
    if (size[c] === 0) {
      // It has lost all its points: it starts again from one of the points.
      const i = Math.floor(random() * centreOf.length);
      centres.set(points.subarray(i * dim, (i + 1) * dim), at);
      continue;
    }
    const by = cosine ? Math.hypot(...sum.subarray(at, at + dim)) : size[c];
    // Points that cancel each other out have no direction: the centre stays where it is.
    if (by > 0) for (let d = 0; d < dim; d++) centres[at + d] = sum[at + d] / by;
  }
}
