/**
 * Compressed (PQ, product quantisation): every vector is cut into m parts, and each part is stored as
 * the number of the closest entry in a small codebook of typical parts. A search compares the parts of
 * the question with the codebooks once, and then scores a vector by adding up m numbers from those
 * tables. The scores are near the real ones, not equal to them: re-checking the best few repairs that.
 */

import { dotEach, kmeans, nearestCentres } from "./kmeans";
import type { BuiltIndex, ParamSpec, Recipe, SearchResult, Vectors } from "./types";
import { TopK, aThirdOf, checkQuery, dot, setting } from "./vectors";

export const PARTS: ParamSpec = {
  key: "m",
  label: "Parts per vector",
  when: "build",
  min: 1,
  max: 128,
  step: 1,
  default: 48,
  suggest: (_, dim) => Math.min(Math.max(Math.round(dim / 8), 1), 128),
};

export const BITS: ParamSpec = {
  key: "nbits",
  label: "Bits per part",
  when: "build",
  min: 4,
  max: 8,
  step: 1,
  default: 8,
  // A codebook has 2 ** nbits entries. One for every 8 vectors at most: then the codebooks stay small beside the vectors.
  suggest: (count) => Math.min(Math.max(Math.floor(Math.log2(count / 8)), 4), 8),
};

export const RERANK: ParamSpec = {
  key: "rerank",
  label: "Passages re-checked",
  when: "search",
  min: 0,
  max: 500,
  step: 1,
  default: 100,
  // Codes alone find two thirds of the true nearest. The best 100 of them hold nearly all, and among fewer than 1,000 passages a tenth does.
  suggest: (count) => Math.min(Math.max(Math.round(count / 100) * 10, 30), 100, aThirdOf(count)),
};

export type Codes = {
  dim: number;
  m: number;
  nbits: number;
  /** For each part its codebook: at most 2 ** nbits entries, row by row. */
  books: Float32Array[];
  /** nbits for each part, one after the other. The codes of vector i start at byte i * stride. */
  packed: Uint8Array;
  stride: number;
};

/** The first number of part p. Where m does not divide the dimension, some parts are one number longer than others. */
function partStart(dim: number, m: number, p: number): number {
  return Math.floor((p * dim) / m);
}

/**
 * Learns the codebooks and writes every vector as codes. If the vectors are in cells, the codes describe
 * what is left of a vector after subtracting the centroid of its cell.
 */
export function compress(
  { data, dim, count }: Vectors,
  { parts, nbits, seed }: { parts: number; nbits: number; seed: number },
  onProgress?: (done: number) => void,
  cells?: { centroids: Float32Array; cellOf: Int32Array },
): Codes {
  const m = Math.min(parts, dim);
  const stride = Math.ceil((m * nbits) / 8);
  const packed = new Uint8Array(count * stride);
  const books: Float32Array[] = [];
  for (let p = 0; p < m; p++) {
    const from = partStart(dim, m, p);
    const size = partStart(dim, m, p + 1) - from;
    const part = new Float32Array(count * size);
    for (let i = 0; i < count; i++) {
      for (let d = 0; d < size; d++) {
        const centre = cells ? cells.centroids[cells.cellOf[i] * dim + from + d] : 0;
        part[i * size + d] = data[i * dim + from + d] - centre;
      }
    }
    // Four rounds: on real passages, sixteen found hardly more of the true neighbours and took almost three times as long.
    const book = kmeans(part, size, 2 ** nbits, seed + p, { rounds: 4, onProgress: (done) => onProgress?.((p + done * 0.8) / m) });
    const entries = nearestCentres(part, size, book, { onProgress: (done) => onProgress?.((p + 0.8 + done * 0.2) / m) });
    const byte = (p * nbits) >> 3;
    const shift = (p * nbits) & 7;
    for (let i = 0; i < count; i++) {
      packed[i * stride + byte] |= entries[i] << shift;
      if (shift + nbits > 8) packed[i * stride + byte + 1] |= entries[i] >> (8 - shift);
    }
    books.push(book);
  }
  onProgress?.(1);
  return { dim, m, nbits, books, packed, stride };
}

/** The code of part p of vector i. It may lie across two bytes. */
function codeAt({ nbits, packed, stride }: Codes, i: number, p: number): number {
  const byte = i * stride + ((p * nbits) >> 3);
  const shift = (p * nbits) & 7;
  const bits = shift + nbits > 8 ? packed[byte] | (packed[byte + 1] << 8) : packed[byte];
  return (bits >> shift) & ((1 << nbits) - 1);
}

/** For one question, the dot product of each of its parts with every entry of that part's codebook: 2 ** nbits numbers per part. */
export function tablesFor({ dim, m, nbits, books }: Codes, query: Float32Array): Float32Array {
  const tables = new Float32Array(m * 2 ** nbits);
  books.forEach((book, p) => {
    const from = partStart(dim, m, p);
    dotEach(query, from, book, partStart(dim, m, p + 1) - from, tables, p * 2 ** nbits);
  });
  return tables;
}

/** The score of vector i as its codes tell it: one number from the table of each part, added up. */
export function codeScore(codes: Codes, tables: Float32Array, i: number): number {
  const { m, nbits, packed, stride } = codes;
  let score = 0;
  // With 8 bits a code is simply a byte, and reading it twice as fast.
  if (nbits === 8) for (let p = 0; p < m; p++) score += tables[p * 256 + packed[i * stride + p]];
  else for (let p = 0; p < m; p++) score += tables[(p << nbits) + codeAt(codes, i, p)];
  return score;
}

export function codeBytes({ books, packed }: Codes): number {
  return books.reduce((bytes, book) => bytes + book.byteLength, packed.byteLength);
}

/**
 * Ends a search over codes: `best` holds the best max(k, rerank) by their codes. If any are to be re-checked,
 * all of these are scored again with the real vectors, so that every score given back is an exact one.
 */
export function settle(
  { data, dim }: Vectors,
  query: Float32Array,
  k: number,
  best: TopK,
  scanned: number,
  { rerank, explain }: { rerank: number; explain?: boolean },
): SearchResult {
  const shortlist = best.sorted();
  const result: SearchResult = { hits: shortlist, compared: scanned, passages: scanned };
  if (explain) result.steps = [{ type: "codes", scanned }];
  if (rerank === 0) return result;
  const top = new TopK(Math.min(k, shortlist.length));
  for (const { id } of shortlist) top.offer(id, dot(query, 0, data, id * dim, dim));
  result.hits = top.sorted();
  result.compared += shortlist.length;
  result.steps?.push({ type: "rerank", candidates: shortlist.map((hit) => hit.id) });
  return result;
}

export const pq: Recipe = {
  kind: "pq",
  name: "Compressed",
  params: [PARTS, BITS, RERANK],
  build(vectors, params, seed, onProgress): BuiltIndex {
    const { dim, count } = vectors;
    const parts = setting(PARTS, params.m, vectors);
    const codes = compress(vectors, { parts, nbits: setting(BITS, params.nbits, vectors), seed }, onProgress);
    const { m, nbits } = codes;
    const usualRerank = setting(RERANK, params.rerank, vectors);
    return {
      kind: "pq",
      params: { m, nbits },
      count,
      dim,
      bytes: codeBytes(codes),
      keepsVectors: usualRerank > 0,
      search(query, k, opts) {
        checkQuery(query, dim);
        const rerank = setting(RERANK, opts?.rerank ?? usualRerank, vectors);
        const tables = tablesFor(codes, query);
        const best = new TopK(Math.min(Math.max(k, rerank), count));
        for (let i = 0; i < count; i++) best.offer(i, codeScore(codes, tables, i));
        return settle(vectors, query, k, best, count, { rerank, explain: opts?.explain });
      },
      anatomy() {
        const all = new Uint8Array(count * m);
        for (let i = 0; i < count; i++) for (let p = 0; p < m; p++) all[i * m + p] = codeAt(codes, i, p);
        return { kind: "pq", m, ksub: 2 ** nbits, codes: all };
      },
    };
  },
};
