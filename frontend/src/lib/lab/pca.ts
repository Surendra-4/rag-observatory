/**
 * The map: every vector as a point on a plane, so that a person can see which passages lie near each other.
 *
 * It is the plane that keeps most of what sets the vectors apart: its two directions are the first two principal
 * components (PCA). Two numbers cannot say all that hundreds do, so points that look close need not be close;
 * `explained` tells how much the map shows.
 */

import { products } from "./parts/matrix";
import type { Vectors } from "./types";
import { dot, rng } from "./vectors";

/** Plain data, so that it can cross a worker boundary. `placeOnMap` finds the place of a new vector on it. */
export type Projection = {
  /** count * 2: x and y of vector i are points[2 * i] and points[2 * i + 1], both from -1 to 1. */
  points: Float32Array;
  /** The directions of x and y among the vectors: each of length 1, at right angles to the other. */
  axes: [Float32Array, Float32Array];
  /** The average vector, which lies at (0, 0). */
  mean: Float32Array;
  /** What distances are divided by to fit the map: the same for x and y, so that nothing is stretched. */
  scale: number;
  /** The share of all variation between the vectors that lies along x, and along y: from 0 to 1. */
  explained: [number, number];
};

/** Variation below this share of the whole is rounding. */
const ROUNDING = 1e-12;
/** A direction has settled when one more round turns it by less than about a millionth of a right angle. */
const SETTLED = 1e-12;
/** Reached only when two directions are almost equally strong, and then either is as good. */
const MAX_ROUNDS = 1000;

/**
 * Draws the map. The seed only chooses where the search for the two directions starts.
 * The work grows with count * dim * dim: 800 vectors of 384 numbers take about 60 ms, 3,000 about 250 ms.
 */
export function project2d(vectors: Vectors, seed: number): Projection {
  const { data, dim, count } = vectors;
  const mean = average(vectors);
  const matrix = products(data.subarray(0, count * dim), dim, mean);
  // The diagonal says how much each number varies by itself. Together that is all the variation there is.
  let variation = 0;
  for (let i = 0; i < dim; i++) variation += matrix[i * dim + i];

  const random = rng(seed);
  const first = strongestDirection(matrix, dim, variation, random);
  const second = strongestDirection(matrix, dim, variation, random, first);
  const axes: [Float32Array, Float32Array] = [Float32Array.from(first), Float32Array.from(second)];

  const along = new Float64Array(count * 2);
  const squares: [number, number] = [0, 0];
  let farthest = 0;
  for (const side of [0, 1]) {
    const middle = dot(mean, 0, axes[side], 0, dim);
    for (let i = 0; i < count; i++) {
      const distance = dot(data, i * dim, axes[side], 0, dim) - middle;
      along[2 * i + side] = distance;
      squares[side] += distance * distance;
      farthest = Math.max(farthest, Math.abs(distance));
    }
  }

  // Copies of one vector differ by rounding at most: they stay together at (0, 0) and are not blown up to fill the map.
  const differ = variation > ROUNDING * count * dot(mean, 0, mean, 0, dim);
  const scale = differ ? farthest : 1;
  const points = new Float32Array(count * 2);
  for (let i = 0; i < points.length; i++) points[i] = along[i] / scale;
  return { points, axes, mean, scale, explained: differ ? [squares[0] / variation, squares[1] / variation] : [0, 0] };
}

/** Where a vector, such as a question, lies on the map of others. It can lie outside -1 to 1. */
export function placeOnMap({ axes, mean, scale }: Projection, vector: Float32Array): { x: number; y: number } {
  const dim = mean.length;
  if (vector.length !== dim) throw new RangeError(`a vector of ${vector.length} numbers has no place on a map of vectors of ${dim}`);
  const [x, y] = axes.map((axis) => (dot(vector, 0, axis, 0, dim) - dot(mean, 0, axis, 0, dim)) / scale);
  return { x, y };
}

function average({ data, dim, count }: Vectors): Float32Array {
  const sums = new Float64Array(dim);
  for (let n = 0; n < count; n++) for (let i = 0; i < dim; i++) sums[i] += data[n * dim + i];
  return Float32Array.from(sums, (sum) => sum / Math.max(count, 1));
}

/**
 * The direction along which the vectors differ most, by power iteration: a random direction, sent through the
 * covariance matrix again and again, turns towards it. With `other`, the strongest one at right angles to that.
 */
function strongestDirection(matrix: Float64Array, dim: number, variation: number, random: () => number, other?: Float64Array): Float64Array {
  let direction = new Float64Array(dim).map(() => random() - 0.5);
  makeUnit(direction, other);
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const next = new Float64Array(dim);
    for (let i = 0; i < dim; i++) next[i] = product(matrix.subarray(i * dim, (i + 1) * dim), direction);
    // No variation left at right angles to `other`: any direction there will do.
    if (makeUnit(next, other) <= ROUNDING * variation) break;
    const turned = 1 - product(next, direction);
    direction = next;
    if (turned < SETTLED) break;
  }
  // A direction and its opposite are equally strong. Always taking the same one keeps the map from being mirrored.
  const largest = direction.reduce((most, value) => (Math.abs(value) > Math.abs(most) ? value : most), 0);
  return largest < 0 ? direction.map((value) => -value) : direction;
}

/** Take out of `direction` what lies along `other`, scale the rest to length 1, and return the length it had. */
function makeUnit(direction: Float64Array, other?: Float64Array): number {
  if (other) {
    const shared = product(direction, other);
    for (let i = 0; i < direction.length; i++) direction[i] -= shared * other[i];
  }
  const length = Math.sqrt(product(direction, direction));
  if (length > 0) for (let i = 0; i < direction.length; i++) direction[i] /= length;
  return length;
}

function product(a: Float64Array, b: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}
