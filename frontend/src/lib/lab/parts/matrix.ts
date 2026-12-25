/**
 * The linear algebra behind the two ways to change vectors before they are indexed: turning them (opq.ts) and keeping
 * fewer numbers of each (reduce.ts). A matrix here is n * n numbers, row after row.
 *
 * Everything rests on `strongestFirst`, which finds the directions of a symmetric matrix in the two classic steps: mirrors
 * (Householder) clear it down to its diagonal and the numbers beside that, and then small turns (the QR method, with
 * Wilkinson's shift) clear those as well. That is about 9 n³ operations, whatever the matrix: 0.2 s for 384 numbers per
 * vector, 0.01 s for 128. Power iteration, which finds the two directions of the map (pca.ts), needs more rounds the less
 * two directions differ in strength, and here every direction is wanted. Jacobi's method is shorter to write, but took
 * 11 times as long for 384.
 */

import type { Vectors } from "../types";
import { rng } from "../vectors";

/** What is this much smaller than the largest number of a matrix is rounding. */
const ROUNDING = 2 ** -52;

/** At most `most` of the vectors, picked at random: one from each of that many equal stretches of the list, so that every file gets its share. */
export function sampleOf(vectors: Vectors, most: number, seed: number): Vectors {
  const { data, dim, count } = vectors;
  if (count <= most) return vectors;
  const random = rng(seed);
  const picked = new Float32Array(most * dim);
  for (let i = 0; i < most; i++) {
    const from = Math.floor(((i + random()) * count) / most) * dim;
    picked.set(data.subarray(from, from + dim), i * dim);
  }
  return { data: picked, dim, count: most };
}

/** The vectors without their average, row after row: what is left is what sets them apart. */
export function centred({ data, dim, count }: Vectors): Float32Array {
  const average = new Float64Array(dim);
  for (let i = 0; i < count; i++) for (let d = 0; d < dim; d++) average[d] += data[i * dim + d] / count;
  const moved = new Float32Array(count * dim);
  for (let i = 0; i < count; i++) for (let d = 0; d < dim; d++) moved[i * dim + d] = data[i * dim + d] - average[d];
  return moved;
}

/**
 * For every two numbers of a row, the sum of their products over all rows, once `average` is taken off each. Of vectors
 * without their average this is the covariance matrix, not divided by the count. Four rows at a time take less than half
 * as long as one by one, and rows of zeros fill up the last four.
 */
export function products(rows: Float32Array | Float64Array, n: number, average: Float32Array = new Float32Array(n)): Float64Array {
  const matrix = new Float64Array(n * n);
  const four = [0, 1, 2, 3].map(() => new Float64Array(n));
  const [a, b, c, d] = four;
  for (let from = 0; from < rows.length; from += 4 * n) {
    for (let r = 0; r < 4; r++) {
      const at = from + r * n;
      for (let i = 0; i < n; i++) four[r][i] = at < rows.length ? rows[at + i] - average[i] : 0;
    }
    for (let i = 0; i < n; i++) {
      const at = i * n;
      const ai = a[i];
      const bi = b[i];
      const ci = c[i];
      const di = d[i];
      for (let j = 0; j <= i; j++) matrix[at + j] += ai * a[j] + bi * b[j] + ci * c[j] + di * d[j];
    }
  }
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) matrix[j * n + i] = matrix[i * n + j];
  return matrix;
}

type Directions = {
  /** The directions, row after row, the strongest first: each of length 1, and at right angles to all others. */
  rows: Float64Array;
  /** How strong each one is. For a covariance matrix: how much the vectors differ along it. */
  strengths: Float64Array;
};

/** The directions along which a symmetric matrix only stretches, and by how much: its eigenvectors and eigenvalues. */
export function strongestFirst(matrix: Float64Array, n: number): Directions {
  const { diagonal, beside, rows } = clearToThree(matrix.slice(), n);
  clearToOne(diagonal, beside, rows, n);
  const order = Array.from(diagonal.keys()).sort((i, j) => diagonal[j] - diagonal[i] || i - j);
  const sorted = new Float64Array(n * n);
  order.forEach((from, to) => sorted.set(rows.subarray(from * n, (from + 1) * n), to * n));
  return { rows: sorted, strengths: Float64Array.from(order, (i) => diagonal[i]) };
}

/**
 * Of all matrices that change no length and no angle, the one closest to the matrix given. For the sum of
 * (what a vector should become) * vectorᵀ over many vectors, that is the turn which brings these vectors closest to what
 * they should become: the orthogonal Procrustes problem.
 *
 * Taken apart as U S Vᵀ, its singular value decomposition, a matrix is closest to U Vᵀ. V are the directions of
 * matrixᵀ * matrix, and U is where the matrix sends them. Those images are at right angles but for rounding, which weighs
 * more the weaker they are, so mirrors square them up, from the strongest on. The mirrors also find a place for directions
 * that are sent to nothing, as happens with fewer vectors than numbers in a vector. About 15 n³ operations: 0.4 s for 384.
 */
export function closestRotation(matrix: Float64Array, n: number): Float64Array {
  const { rows } = strongestFirst(products(matrix, n), n);
  const images = new Float64Array(n * n);
  for (let r = 0; r < n; r++) {
    for (let a = 0; a < n; a++) {
      let sum = 0;
      for (let i = 0; i < n; i++) sum += rows[r * n + i] * matrix[a * n + i];
      images[r * n + a] = sum;
    }
  }
  for (let r = 0; r < n; r++) {
    mirrorFor(images, r * n + r, n - r);
    mirror(images, r + 1, images, r * n + r, n);
  }
  // On its side, because the mirrors work along the rows.
  const side = transposed(rows, n);
  for (let r = n - 1; r >= 0; r--) mirror(side, 0, images, r * n + r, n);
  return transposed(side, n);
}

function transposed(matrix: Float64Array, n: number): Float64Array {
  const turned = new Float64Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) turned[j * n + i] = matrix[i * n + j];
  return turned;
}

/**
 * Finds the mirror that swings `size` numbers of a row, from `at` on, into the first of their places, and returns what
 * that place then holds: their length. Where they stood it leaves the normal of the mirror, with a length of √2, or
 * only zeros where no mirror is needed.
 */
function mirrorFor(rows: Float64Array, at: number, size: number): number {
  let rest = 0;
  for (let i = at + 1; i < at + size; i++) rest += rows[i] * rows[i];
  const first = rows[at];
  const length = Math.sqrt(first * first + rest);
  // This is first - length. For a positive first that would take away nearly all of its digits.
  rows[at] = first > 0 ? -rest / (first + length) : first - length;
  if (rows[at] !== 0) {
    const scale = Math.sqrt(2 / (rows[at] * rows[at] + rest));
    for (let i = at; i < at + size; i++) rows[i] *= scale;
  }
  return length;
}

/**
 * Mirrors all rows from number `first` on. The normal stands in `normals`, from `normal` to the end of its row, and only
 * the same columns of the rows change. Four rows at a time save more than a third of the time.
 */
function mirror(rows: Float64Array, first: number, normals: Float64Array, normal: number, n: number): void {
  if (normals[normal] === 0) return;
  const column = normal % n;
  const size = n - column;
  let r = first;
  for (; r + 3 < n; r += 4) {
    const a = r * n + column;
    const b = a + n;
    const c = b + n;
    const d = c + n;
    let alongA = 0;
    let alongB = 0;
    let alongC = 0;
    let alongD = 0;
    for (let i = 0; i < size; i++) {
      const x = normals[normal + i];
      alongA += rows[a + i] * x;
      alongB += rows[b + i] * x;
      alongC += rows[c + i] * x;
      alongD += rows[d + i] * x;
    }
    for (let i = 0; i < size; i++) {
      const x = normals[normal + i];
      rows[a + i] -= alongA * x;
      rows[b + i] -= alongB * x;
      rows[c + i] -= alongC * x;
      rows[d + i] -= alongD * x;
    }
  }
  for (; r < n; r++) {
    const a = r * n + column;
    let along = 0;
    for (let i = 0; i < size; i++) along += rows[a + i] * normals[normal + i];
    for (let i = 0; i < size; i++) rows[a + i] -= along * normals[normal + i];
  }
}

type ThreeDiagonals = {
  diagonal: Float64Array;
  /** beside[i] stands between numbers i and i + 1 of the diagonal. */
  beside: Float64Array;
  /** All the mirrors in one matrix: rows * matrix * rowsᵀ has these three diagonals and nothing else. */
  rows: Float64Array;
};

/**
 * From the first row down, swings all that a row holds right of the diagonal into the place beside it. Works in
 * `matrix` itself, and only in its upper half: a symmetric matrix says everything there.
 */
function clearToThree(matrix: Float64Array, n: number): ThreeDiagonals {
  const beside = new Float64Array(n);
  const image = new Float64Array(n);
  for (let k = 0; k + 1 < n; k++) {
    const normal = k * n; // It stands in this row from place k + 1 on.
    beside[k] = mirrorFor(matrix, normal + k + 1, n - k - 1);

    // The rows below, mirrored from both sides: matrix - normal * imageᵀ - image * normalᵀ.
    image.fill(0);
    for (let r = k + 1; r < n; r++) {
      const at = r * n;
      const by = matrix[normal + r];
      let sum = matrix[at + r] * by;
      for (let c = r + 1; c < n; c++) {
        sum += matrix[at + c] * matrix[normal + c];
        image[c] += matrix[at + c] * by;
      }
      image[r] += sum;
    }
    let along = 0;
    for (let r = k + 1; r < n; r++) along += image[r] * matrix[normal + r];
    for (let r = k + 1; r < n; r++) image[r] -= (along / 2) * matrix[normal + r];
    for (let r = k + 1; r < n; r++) {
      const at = r * n;
      const by = matrix[normal + r];
      const back = image[r];
      for (let c = r; c < n; c++) matrix[at + c] -= by * image[c] + back * matrix[normal + c];
    }
  }

  const rows = new Float64Array(n * n);
  for (let r = 0; r < n; r++) rows[r * n + r] = 1;
  for (let k = n - 2; k >= 0; k--) mirror(rows, k + 1, matrix, k * n + k + 1, n);
  return { diagonal: Float64Array.from({ length: n }, (_, i) => matrix[i * n + i]), beside, rows };
}

/**
 * Clears what stands beside the diagonal, from the end back. Each sweep makes the last number of it much smaller, and
 * two or three make it nothing. Then the last number of the diagonal is final, and the one before it becomes the last.
 */
function clearToOne(diagonal: Float64Array, beside: Float64Array, rows: Float64Array, n: number): void {
  let largest = 0;
  for (let i = 0; i < n; i++) largest = Math.max(largest, Math.abs(diagonal[i]), Math.abs(beside[i]));
  const nothing = largest * ROUNDING;
  for (let to = n - 1; to > 0; ) {
    let from = to;
    while (from > 0 && Math.abs(beside[from - 1]) > nothing) from--;
    if (from < to) sweep(diagonal, beside, rows, n, from, to);
    else to--;
  }
}

/**
 * One sweep of the QR method over the stretch `from .. to`: turns every two neighbouring rows a little. The first turn
 * is chosen for a guess at the number the diagonal will end with, and each of the others clears what the one before it spilled.
 */
function sweep(diagonal: Float64Array, beside: Float64Array, rows: Float64Array, n: number, from: number, to: number): void {
  const gap = (diagonal[to - 1] - diagonal[to]) / 2;
  const last = beside[to - 1];
  const guess = diagonal[to] - (last * last) / (gap + (gap < 0 ? -1 : 1) * Math.hypot(gap, last));
  let keep = diagonal[from] - guess;
  let clear = beside[from];
  for (let i = from; i < to; i++) {
    const length = Math.hypot(keep, clear);
    const cos = keep / length;
    const sin = clear / length;
    const a = diagonal[i];
    const b = beside[i];
    const c = diagonal[i + 1];
    if (i > from) beside[i - 1] = length;
    diagonal[i] = cos * cos * a + 2 * cos * sin * b + sin * sin * c;
    diagonal[i + 1] = sin * sin * a - 2 * cos * sin * b + cos * cos * c;
    beside[i] = cos * sin * (c - a) + (cos * cos - sin * sin) * b;
    keep = beside[i];
    clear = sin * beside[i + 1];
    if (i + 1 < to) beside[i + 1] *= cos;
    turn(rows, i * n, n, cos, sin);
  }
}

/** Turns the row at `at` and the one below it. */
function turn(rows: Float64Array, at: number, n: number, cos: number, sin: number): void {
  for (let i = at; i < at + n; i++) {
    const upper = rows[i];
    const lower = rows[i + n];
    rows[i] = cos * upper + sin * lower;
    rows[i + n] = cos * lower - sin * upper;
  }
}
