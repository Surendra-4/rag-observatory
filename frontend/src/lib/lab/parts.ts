/**
 * The parts a composed index is put together from, so that a person can build their own.
 *
 * A composed index sends every vector through four stations when it is built, and every question through the
 * same four when it is searched:
 *
 *   1. change   the vectors are changed (rotated, or cut to fewer numbers), or left as they are
 *   2. sort     they are sorted into cells, so that a search can leave most of them out, or kept in one pile
 *   3. keep     a short form of each is kept (rounded numbers, a few bytes of codes, a row of bits), or the vector itself
 *   4. visit    a search scores every vector of the cells it chose, or follows a graph
 *
 * and at the end it may check the best few again against the real vectors. FAISS writes the same thing as a
 * string, its "index factory": "OPQ16,IVF64,PQ16x8", with "Refine(Flat)" for the last check.
 *
 * This file is the contract between the parts (in `parts/`) and the engine that puts them together (`compose.ts`).
 * Vectors are normalised and a score is a similarity: higher is closer.
 *
 * Keys of settings. One index has one record of settings, so a key is one setting for the whole index: two
 * parts share a key only where they mean the same number by it. The shared keys are
 *   "m"                                  parts a vector is cut into: OPQ and PQ, as in "OPQ16,PQ16"
 *   "nbits"                              bits kept for each of those parts (PQ)
 *   "nlist", "nprobe"                    cells, and cells searched: every way of sorting
 *   "M", "efConstruction", "efSearch"    the graph that is visited
 *   "rerank"                             how many of the best are checked again (the engine's)
 * Every other key carries its part's name, so that changing one station never changes another's setting:
 * "sq_bits", "lsh_bits", "imi_bits", "opq_iters", "pca_d", "quantizer_M".
 */

import type { Hit, ParamSpec, SearchStep, Vectors } from "./types";

export type Progress = (done: number) => void;
export type Settings = Readonly<Record<string, number>>;

/** Counts the comparisons one search makes, whatever station makes them. */
export type Work = { compared: number };

/** What every maker of a part says about itself. */
type Maker = {
  /** Plain name: "Rotated". */
  name: string;
  /** The usual name: "OPQ". */
  term: string;
  /** Its settings, under the keys named at the top of this file. A key that two parts share ("m" of OPQ and PQ) is one setting. */
  params: ParamSpec[];
  /**
   * How FAISS writes this part with these settings: "OPQ16", "IVF64", "PQ16x8", "SQ8", "LSH256r", "HNSW32".
   * (Signatures from random planes are "LSH256r"; a bare "LSH" is another thing in FAISS, the sign of each
   * of the vector's own numbers.) Whether FAISS takes the parts together is the engine's to say.
   */
  factory(settings: Settings): string;
};

// ---------------------------------------------------------------------------------------------- 1. change

/** The vectors changed before anything else. The question is changed the same way. */
export interface Changed {
  /** Numbers per vector after the change. */
  readonly dim: number;
  /** Bytes this station keeps (a rotation, for example). */
  readonly bytes: number;
  /** Writes the changed form of the vector at `from[fromAt ..]` into `to[toAt ..]` (`dim` numbers). */
  apply(from: Float32Array, fromAt: number, to: Float32Array, toAt: number): void;
}

export type ChangeMaker = Maker & {
  id: "opq" | "pca";
  /**
   * Numbers per vector after the change, known before it is trained, so that the settings of later parts
   * can be checked first. Left out: as many as before.
   */
  dimAfter?(settings: Settings, dim: number): number;
  train(vectors: Vectors, settings: Settings, seed: number, onProgress?: Progress): Changed;
};

// ------------------------------------------------------------------------------------------------ 2. sort

/** The (changed) vectors sorted into cells. */
export interface Sorted {
  readonly cells: number;
  /** For each stored vector, its cell. For the parts after this one and for drawing: no search reads it, so it is not in `bytes`. */
  readonly cellOf: Int32Array;
  /** Row numbers of the vectors in a cell. */
  members(cell: number): Int32Array;
  /** The centre of a cell. Used by parts that keep what is left after subtracting it. */
  centre(cell: number): Float32Array;
  /**
   * The cells to search for a (changed) question, nearest first, at most `settings.nprobe`.
   * Adds every comparison it makes to `work.compared`.
   */
  nearest(query: Float32Array, settings: Settings, work: Work): number[];
  readonly bytes: number;
}

export type SortMaker = Maker & {
  id: "ivf" | "ivfhnsw" | "imi";
  train(vectors: Vectors, settings: Settings, seed: number, onProgress?: Progress): Sorted;
};

// ------------------------------------------------------------------------------------------------ 3. keep

/** A short form of every (changed) vector, and how a question is scored against it. */
export interface Kept {
  /** Bytes kept for all vectors together. */
  readonly bytes: number;
  /**
   * Prepares one (changed) question. The function it returns scores stored vector `id`; `cell` is that
   * vector's cell when the vectors are sorted, else -1. Higher is closer.
   */
  scorer(query: Float32Array): (id: number, cell: number) => number;
}

export type KeepMaker = Maker & {
  id: "sq" | "pq" | "lsh";
  /**
   * `sorted` is given when the vectors are sorted into cells: a maker may then keep what is left of a vector
   * after its cell's centre is subtracted.
   */
  train(vectors: Vectors, settings: Settings, seed: number, sorted: Sorted | null, onProgress?: Progress): Kept;
};

// ----------------------------------------------------------------------------------------------- 4. visit

/** A graph over the (changed) vectors, walked with any scorer: the other way to visit than scoring every vector. */
export interface Graph {
  readonly bytes: number;
  /**
   * The best `ef` candidates, best first, by `score`. Adds what it scored to `work.compared`; given `steps`,
   * records one "layer" step for each layer it went through.
   */
  search(score: (id: number) => number, ef: number, work: Work, steps?: SearchStep[]): Hit[];
  /** For drawing: the same fields as the "hnsw" anatomy. */
  anatomy(): { M: number; levels: number; levelOf: Uint8Array; entry: number; links0: Int32Array; upper: Int32Array[] };
}

export type GraphMaker = Maker & {
  id: "hnsw";
  build(vectors: Vectors, settings: Settings, seed: number, onProgress?: Progress): Graph;
};

// --------------------------------------------------------------------------------------- what is composed

/** The choices of a composed index. `null` at a station means: leave the vectors as they are there. */
export type Plan = {
  change: ChangeMaker["id"] | null;
  sort: SortMaker["id"] | null;
  keep: KeepMaker["id"] | null;
  /** "graph" needs `sort` to be null: a graph visits the whole pile. */
  visit: "scan" | "graph";
};

/**
 * The kinds that are named plans, and "custom" for a plan of the person's own.
 */
export type ComposedKind = "sq" | "lsh" | "opq" | "ivfhnsw" | "hnswpq" | "opqivfpq" | "imi" | "custom";

export const PLANS: Readonly<Record<Exclude<ComposedKind, "custom">, Plan>> = {
  sq: { change: null, sort: null, keep: "sq", visit: "scan" },
  lsh: { change: null, sort: null, keep: "lsh", visit: "scan" },
  opq: { change: "opq", sort: null, keep: "pq", visit: "scan" },
  ivfhnsw: { change: null, sort: "ivfhnsw", keep: null, visit: "scan" },
  hnswpq: { change: null, sort: null, keep: "pq", visit: "graph" },
  opqivfpq: { change: "opq", sort: "ivf", keep: "pq", visit: "scan" },
  imi: { change: null, sort: "imi", keep: null, visit: "scan" },
};

/** What a composed index built, as plain data (it crosses a worker boundary), for drawing it. */
export type ComposedAnatomy = {
  kind: "composed";
  plan: Plan;
  /**
   * The same index as FAISS would write it, or null where FAISS has none like it (it keeps signatures only
   * in one pile: not behind cells and not behind a graph). The page never shows a string FAISS would refuse.
   */
  factory: string | null;
  /**
   * What each station did when the index was built, in the order they ran and only where a part was chosen:
   * the time it took on this device and the bytes it keeps. The page shows this as the story of the build.
   */
  built: { station: "change" | "sort" | "keep" | "visit"; part: string; ms: number; bytes: number }[];
  cells: null | { nlist: number; cellOf: Int32Array };
  graph: null | ReturnType<Graph["anatomy"]>;
};
