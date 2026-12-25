/**
 * Signatures (LSH, locality-sensitive hashing): of every vector only a row of bits is kept, one for each of a number of
 * random planes through the origin. The bit says on which side of the plane the vector lies. The wider the angle between
 * two vectors, the more of the planes run between them, so the share of their bits that differ tells the angle, and the
 * angle tells the similarity. It is a rough guess, and a quick one: the bits are compared 32 at a time.
 */

import type { KeepMaker } from "../parts";
import type { ParamSpec } from "../types";
import { rng } from "../vectors";
import { onStep } from "./sq";

const BITS: ParamSpec = { key: "lsh_bits", label: "Bits per passage", when: "build", min: 32, max: 1024, step: 32, default: 512 };

/** How often a vector is turned. With two turns, 256 planes found up to 2% fewer of the true neighbours of real passages. */
const TURNS = 3;

/**
 * Random planes that are never written down: 512 of them, of 384 numbers each, would take more room than the signatures
 * of 3,000 passages. Instead, a vector is turned at random. Each of its numbers then says how far it reaches towards the
 * side that one plane faces, and the sign of the number tells the side it is on. The turn is a quick one, the same that
 * FAISS has as HadamardRotation: some of the numbers change their sign, picked at random, and then all are mixed.
 *
 * Planes made this way stand square on each other, or nearly so, and no two of them ask almost the same question. On
 * 3,000 real passages, 512 of them found 68% of the true nearest 10, where 512 planes picked one by one found 62%.
 */
type Planes = {
  bits: number;
  /** How many numbers are mixed at a time, a power of two. The vector is filled up with zeros. As many planes come out. */
  size: number;
  /** 1 or -1 for every number that is mixed: `TURNS * size` of them for each `size` planes. */
  flips: Int8Array;
};

function randomPlanes(bits: number, dim: number, random: () => number): Planes {
  // Very short vectors are filled up too: a handful of numbers can be mixed in a handful of ways only.
  let size = 64;
  while (size < dim) size *= 2;
  const flips = new Int8Array(Math.ceil(bits / size) * TURNS * size).map(() => (random() < 0.5 ? -1 : 1));
  return { bits, size, flips };
}

/** Makes every number a sum of all of them, in which each is added or taken away: the Hadamard transform. */
function mix(numbers: Float64Array): void {
  for (let half = 1; half < numbers.length; half *= 2) {
    for (let from = 0; from < numbers.length; from += 2 * half) {
      for (let i = from; i < from + half; i++) {
        const a = numbers[i];
        const b = numbers[i + half];
        numbers[i] = a + b;
        numbers[i + half] = a - b;
      }
    }
  }
}

/** Writes the signature of the vector `from[at .. at + dim)` to `to`, from `toAt` on: one bit for each plane, 32 to a word. */
function sign({ bits, size, flips }: Planes, from: Float32Array, at: number, dim: number, to: Int32Array, toAt: number): void {
  const numbers = new Float64Array(size);
  let flip = 0;
  for (let first = 0; first < bits; first += size) {
    numbers.fill(0);
    for (let d = 0; d < dim; d++) numbers[d] = from[at + d];
    for (let turn = 0; turn < TURNS; turn++) {
      for (let i = 0; i < size; i++) numbers[i] *= flips[flip++];
      mix(numbers);
    }
    const end = Math.min(first + size, bits);
    // A shift by p is one by p % 32: bit p of the signature is bit p % 32 of its word.
    for (let p = first; p < end; p++) if (numbers[p - first] > 0) to[toAt + (p >> 5)] |= 1 << p;
  }
}

/** How many bits of a 32-bit word are set. Neighbours are added up in all of the word at once: by twos, by fours, by eights. */
export function bitsSet(word: number): number {
  const twos = word - ((word >>> 1) & 0x55555555);
  const fours = (twos & 0x33333333) + ((twos >>> 2) & 0x33333333);
  const eights = (fours + (fours >>> 4)) & 0x0f0f0f0f;
  return Math.imul(eights, 0x01010101) >>> 24;
}

export const lsh: KeepMaker = {
  id: "lsh",
  name: "Signatures",
  term: "LSH",
  params: [BITS],
  // The r is for the random turn. Without it, FAISS takes the signs of the vector's own numbers.
  factory: (settings) => `LSH${onStep(BITS, settings.lsh_bits)}r`,
  /** Vectors in cells get the same signatures as all others: the planes run through the origin, not through the centres. */
  train({ data, dim, count }, settings, seed, _sorted, onProgress) {
    const bits = onStep(BITS, settings.lsh_bits);
    const words = bits / 32;
    const planes = randomPlanes(bits, dim, rng(seed));
    const signatures = new Int32Array(count * words);
    for (let i = 0; i < count; i++) {
      sign(planes, data, i * dim, dim, signatures, i * words);
      if (i % 256 === 0) onProgress?.(i / count);
    }
    onProgress?.(1);
    // The similarity that each number of differing bits stands for: all of them differ at half a turn.
    const similarity = new Float64Array(bits + 1).map((_, differing) => Math.cos((Math.PI * differing) / bits));
    return {
      bytes: planes.flips.byteLength + similarity.byteLength + signatures.byteLength,
      scorer(query) {
        const asked = new Int32Array(words);
        sign(planes, query, 0, dim, asked, 0);
        return (id) => {
          let differing = 0;
          for (let w = 0, at = id * words; w < words; w++, at++) differing += bitsSet(asked[w] ^ signatures[at]);
          return similarity[differing];
        };
      },
    };
  },
};
