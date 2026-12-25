/**
 * The index lab: vector indexes that run in the browser, so that every step can be shown.
 *
 * All vectors are L2-normalised, so the dot product is the cosine similarity: higher is closer.
 * These are teaching versions of the ideas behind FAISS and hnswlib, kept small enough to read.
 */

import type { ComposedAnatomy, ComposedKind } from "./parts";

export type Vectors = {
  /** Row-major: vector i is data[i * dim .. (i + 1) * dim). Every row has length 1. */
  data: Float32Array;
  dim: number;
  count: number;
};

/** One search result: the row number of a stored vector and its cosine similarity to the query. */
export type Hit = { id: number; score: number };

/** The five basic kinds: one for each idea, and the two that combine them most plainly. */
export type BasicKind = "flat" | "ivf" | "hnsw" | "pq" | "ivfpq";

/** Every kind the lab can build: the five, a forest of trees (`trees.ts`), and those put together from parts (`parts.ts`). */
export type IndexKind = BasicKind | "trees" | ComposedKind;

/** One setting of a recipe, with what a person needs to choose it. */
export type ParamSpec = {
  /** The usual name, as in FAISS and the papers: "nlist", "nprobe", "M", "efConstruction", "efSearch", "m", "nbits", "rerank". */
  key: string;
  /** Plain words for the same thing: "Cells", "Cells searched". */
  label: string;
  /** A build setting needs a rebuild; a search setting can change from one search to the next. */
  when: "build" | "search";
  min: number;
  max: number;
  step: number;
  default: number;
  /** A sensible value for this many vectors of this size, where the default should depend on them. */
  suggest?: (count: number, dim: number) => number;
  /** For a setting that is a choice and not an amount: the values it may take, each with its words. */
  choices?: readonly { value: number; label: string; term?: string }[];
  /** Whether this setting applies, given the others: the settings of a part do not apply when the part is not chosen. */
  only?: (settings: Readonly<Record<string, number>>) => boolean;
};

/** What an index did during one search, in order, so that it can be drawn. Only filled when asked for. */
export type SearchStep =
  /** IVF, IVF-PQ: the cells searched, nearest centroid first. */
  | { type: "cells"; probed: number[] }
  /** HNSW: one layer of the descent. `visited` lists the nodes whose distance was computed, in order. */
  | { type: "layer"; level: number; entered: number; left: number; visited: number[] }
  /** PQ, IVF-PQ: how many compressed codes were scored. */
  | { type: "codes"; scanned: number }
  /** An exact re-check of a short list from compressed scores. */
  | { type: "rerank"; candidates: number[] }
  /**
   * Trees: one leaf the search opened, in the order it opened them. `tree` counts from 0 and `leaf` is the leaf's number in
   * it, as in `leafOf` of the anatomy. `crossed` is how far the question is from the farthest plane it had to cross to
   * get here: 0 for the leaf it falls into itself, of which every tree has one, opened first. `planes` counts the planes
   * tested on the way, and `members` are the vectors in the leaf (those an earlier leaf held too were not compared again).
   */
  | { type: "leaf"; tree: number; leaf: number; crossed: number; planes: number; members: number[] };

export type SearchOptions = {
  /** Record the steps of this search. Costs time: never set it while measuring speed. */
  explain?: boolean;
} & { [searchSetting: string]: number | boolean | undefined };

export type SearchResult = {
  /** Best first, at most k. */
  hits: Hit[];
  /** How many comparisons were made, the work done: with stored vectors or their codes, again with those checked twice, and with centres and planes on the way. */
  compared: number;
  /** How many different stored vectors the query was compared with, whole or as codes: never more than there are. */
  passages: number;
  steps?: SearchStep[];
};

/** What was built, as plain data (it crosses a worker boundary), for drawing it. */
export type Anatomy =
  | { kind: "flat" }
  | {
      kind: "ivf";
      nlist: number;
      /** nlist * dim, normalised. */
      centroids: Float32Array;
      /** For each vector, its cell. */
      cellOf: Int32Array;
    }
  | {
      kind: "hnsw";
      M: number;
      /** Number of layers, the bottom one included. */
      levels: number;
      /** For each vector, the highest layer it is on (0 = bottom only). */
      levelOf: Uint8Array;
      /** The node a search starts from, on the top layer. */
      entry: number;
      /** Bottom layer: count * (2 * M) neighbour ids, -1 where a node has fewer. */
      links0: Int32Array;
      /** Layers above: for layer L >= 1, upper[L - 1] holds [node, neighbour] pairs, flattened. */
      upper: Int32Array[];
    }
  | {
      kind: "pq";
      /** Sub-vectors per vector. */
      m: number;
      /** Centroids per sub-vector: 2 ** nbits. */
      ksub: number;
      /** count * m codes. */
      codes: Uint8Array;
    }
  | {
      kind: "ivfpq";
      nlist: number;
      centroids: Float32Array;
      cellOf: Int32Array;
      m: number;
      ksub: number;
    }
  | {
      /** Every tree holds all the vectors, so each can be drawn as the cells of IVF are. */
      kind: "trees";
      /** The most vectors a leaf may hold. Only copies of one vector can be more, because no plane parts them. */
      leafSize: number;
      /** For each tree: the leaf of every vector, how many vectors each leaf holds, and the planes on the longest way to a leaf. */
      trees: { leafOf: Int32Array; leafSizes: Int32Array; depth: number }[];
    }
  /** An index put together from parts: its plan, what each station did, and its cells or its graph where it has them. */
  | ComposedAnatomy;

export interface BuiltIndex {
  readonly kind: IndexKind;
  /** The build settings it was built with. */
  readonly params: Readonly<Record<string, number>>;
  readonly count: number;
  readonly dim: number;
  /** Bytes the index needs beside the raw vectors (0 for an exact scan). */
  readonly bytes: number;
  /** Whether a search still reads the raw vectors. False only where it scores codes alone: PQ and IVF-PQ without a re-check. */
  readonly keepsVectors: boolean;
  /** `query` must be normalised and of length dim. Search settings come in `opts` under their ParamSpec key. */
  search(query: Float32Array, k: number, opts?: SearchOptions): SearchResult;
  /** What was built, for drawing it. The arrays are copies: whoever asks can keep them and write to them. */
  anatomy(): Anatomy;
}

export type Recipe = {
  kind: IndexKind;
  /** Plain name: "Graph". */
  name: string;
  params: ParamSpec[];
  /**
   * Build over the vectors. The same vectors, settings and seed give the same index.
   * Settings arrive under their ParamSpec key; a missing one means its default.
   * `onProgress` may be called with a number from 0 to 1.
   */
  build(vectors: Vectors, params: Record<string, number>, seed: number, onProgress?: (done: number) => void): BuiltIndex;
};
