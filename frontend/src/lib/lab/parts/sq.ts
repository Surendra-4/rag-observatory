/**
 * Rounded (SQ, scalar quantisation): every number of a vector is kept in 8, 6 or 4 bits instead of 32. At each of the
 * vector's positions, the range from the smallest to the largest number found there is cut into equal pieces, 256 of
 * them with 8 bits. A number is kept as the piece it lies in, and counts as the middle of that piece from then on: it
 * is off by half a piece at most.
 *
 * A question is not rounded, and no vector is turned back into numbers to be compared with it. The middle of a piece is
 * `lowest + piece * width`, so
 *
 *   question · vector = sum(question * lowest) + sum(question * width * piece)
 *
 * where the first sum is the same for every vector, and the second needs one weight for each position.
 */

import type { KeepMaker, Progress } from "../parts";
import type { ParamSpec, Vectors } from "../types";
import { numberFor } from "../vectors";

const BITS: ParamSpec = { key: "sq_bits", label: "Bits per number", when: "build", min: 4, max: 8, step: 2, default: 8 };

/** A setting as given, moved to the nearest of its steps. If none is given, its default. */
export function onStep(spec: ParamSpec, given: number | undefined): number {
  const { min, max, step, default: usual } = spec;
  if (given === undefined) return usual;
  return Math.min(Math.max(min + Math.round((numberFor(spec, given) - min) / step) * step, min), max);
}

type Rounded = {
  bits: number;
  /** For each position, the middle of its lowest piece and the width of all its pieces. */
  lowest: Float32Array;
  width: Float32Array;
  /** The pieces, four to a group of bits / 2 bytes, lowest bits first. The last group of a vector may be part empty. */
  packed: Uint8Array;
  /** How many bytes one vector takes. */
  stride: number;
};

function round({ data, dim, count }: Vectors, bits: number, onProgress?: Progress): Rounded {
  const smallest = new Float32Array(dim).fill(Infinity);
  const largest = new Float32Array(dim).fill(-Infinity);
  for (let i = 0; i < count; i++) {
    for (let d = 0; d < dim; d++) {
      const number = data[i * dim + d];
      if (number < smallest[d]) smallest[d] = number;
      if (number > largest[d]) largest[d] = number;
    }
  }
  const pieces = 2 ** bits;
  const width = largest.map((end, d) => (end - smallest[d]) / pieces);
  // Where all vectors have the same number there is no range to cut: they are all in piece 0, which has no width.
  const perWidth = Float64Array.from(width, (one) => (one > 0 ? 1 / one : 0));

  const stride = Math.ceil(dim / 4) * (bits / 2);
  const packed = new Uint8Array(count * stride);
  for (let i = 0; i < count; i++) {
    for (let d = 0; d < dim; d++) {
      const piece = Math.min(Math.floor((data[i * dim + d] - smallest[d]) * perWidth[d]), pieces - 1);
      const byte = i * stride + ((d * bits) >> 3);
      const shift = (d * bits) & 7;
      packed[byte] |= piece << shift;
      if (shift + bits > 8) packed[byte + 1] |= piece >> (8 - shift);
    }
    if (i % 1024 === 0) onProgress?.(i / count);
  }
  onProgress?.(1);
  return { bits, lowest: smallest.map((start, d) => start + width[d] / 2), width, packed, stride };
}

/** Scores vectors against one question. Each number of bits has a loop of its own: one for all took two to three times as long. */
function scorerOf({ bits, lowest, width, packed, stride }: Rounded, query: Float32Array): (id: number) => number {
  let start = 0;
  for (let d = 0; d < query.length; d++) start += query[d] * lowest[d];
  // Weights of 0 fill up the last group of four.
  const weights = new Float64Array(Math.ceil(query.length / 4) * 4);
  for (let d = 0; d < query.length; d++) weights[d] = query[d] * width[d];

  if (bits === 8) {
    return (id) => {
      let score = start;
      for (let d = 0, at = id * stride; d < weights.length; d++, at++) score += weights[d] * packed[at];
      return score;
    };
  }
  if (bits === 6) {
    return (id) => {
      let score = start;
      for (let d = 0, at = id * stride; d < weights.length; d += 4, at += 3) {
        const four = packed[at] | (packed[at + 1] << 8) | (packed[at + 2] << 16);
        score +=
          weights[d] * (four & 63) + weights[d + 1] * ((four >> 6) & 63) + weights[d + 2] * ((four >> 12) & 63) + weights[d + 3] * (four >> 18);
      }
      return score;
    };
  }
  return (id) => {
    let score = start;
    for (let d = 0, at = id * stride; d < weights.length; d += 2, at++) {
      const two = packed[at];
      score += weights[d] * (two & 15) + weights[d + 1] * (two >> 4);
    }
    return score;
  };
}

export const sq: KeepMaker = {
  id: "sq",
  name: "Rounded",
  term: "SQ",
  params: [BITS],
  factory: (settings) => `SQ${onStep(BITS, settings.sq_bits)}`,
  /** Nothing here is left to chance, so the seed is not needed. Vectors in cells are rounded as they are, like all others. */
  train(vectors, settings, _seed, _sorted, onProgress) {
    const rounded = round(vectors, onStep(BITS, settings.sq_bits), onProgress);
    return {
      bytes: rounded.lowest.byteLength + rounded.width.byteLength + rounded.packed.byteLength,
      scorer: (query) => scorerOf(rounded, query),
    };
  },
};
