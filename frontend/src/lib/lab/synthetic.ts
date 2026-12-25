/**
 * Made-up vectors for stress tests, for when a person's own files are too few to show how an index behaves at scale.
 * No text stands behind them, and a result on them is not a result on anyone's files.
 */

import type { Vectors } from "./types";
import { normalizeRows, rng } from "./vectors";

/**
 * The vectors of a group differ along this many directions, the same ones in every group. Embeddings of text too vary
 * along far fewer directions than they have numbers. Vectors scattered every way at once would make an index look
 * much better (clusters) or much worse (compression) than it is on text.
 */
const DIRECTIONS = 24;

/**
 * Vectors in groups around random centres: vector i belongs to group i % clusters. `spread` is how far a vector lies
 * from its centre, where the centre has length 1. At 1.5 the groups run into each other, as subjects do in text, and
 * indexes find about as much as they do on real passages. Below 0.5 the groups stand clear of each other.
 */
export function clusteredVectors(count: number, dim: number, clusters: number, seed: number, spread = 1.5): Vectors {
  const random = rng(seed);
  const centres = randomDirections(clusters, dim, random);
  const directions = randomDirections(DIRECTIONS, dim, random);
  const step = spread / Math.sqrt(DIRECTIONS);
  const data = new Float32Array(count * dim);
  const vector = new Float64Array(dim);
  for (let i = 0; i < count; i++) {
    const centre = (i % clusters) * dim;
    for (let j = 0; j < dim; j++) vector[j] = centres[centre + j];
    for (let d = 0; d < DIRECTIONS; d++) {
      const far = step * bell(random);
      const direction = d * dim;
      for (let j = 0; j < dim; j++) vector[j] += far * directions[direction + j];
    }
    data.set(vector, i * dim);
  }
  normalizeRows(data, dim);
  return { data, dim, count };
}

/** n query vectors, each near a stored vector picked at random. `noise` is how far from it, where the vector has length 1. */
export function queriesNear(vectors: Vectors, n: number, seed: number, noise = 0.5): Vectors {
  const { dim, count } = vectors;
  // Not the sequence `clusteredVectors` draws from the same seed: with that one, queries would lean towards its first centres.
  const random = rng(seed ^ 0x5bd1e995);
  const queries = count > 0 ? n : 0;
  const data = new Float32Array(queries * dim);
  const step = noise / Math.sqrt(dim);
  for (let q = 0; q < queries; q++) {
    const near = Math.floor(random() * count) * dim;
    for (let j = 0; j < dim; j++) data[q * dim + j] = vectors.data[near + j] + step * bell(random);
  }
  normalizeRows(data, dim);
  return { data, dim, count: queries };
}

function randomDirections(howMany: number, dim: number, random: () => number): Float32Array {
  const directions = new Float32Array(howMany * dim).map(() => bell(random));
  normalizeRows(directions, dim);
  return directions;
}

/** A random number around 0 that strays by 1: the sum of three even ones, which is close to a bell curve. */
function bell(random: () => number): number {
  return 2 * (random() + random() + random()) - 3;
}
