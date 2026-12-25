/** How each kind of index is named and shaped, everywhere it is shown. */

import type { IndexKind } from "@/lib/lab/types";

/**
 * All of them are drawn in one ink, as an engraver would: the shape says the kind, and the shade says the idea it rests on.
 * Solid is an index that keeps every vector whole, open one that keeps less of each, and half in shade one that does both:
 * it sorts or links them, and keeps less. Coral is for the one that a figure is about. The shapes carry a meaning, which
 * makes them easier to remember, and what is tilted was rotated first.
 *
 * Each is a path around 0,0 that fills a box of 16 by 16 once it is stroked 2 wide with round joins. That stroke makes the
 * soft corners and closes a gap by 2, so a gap or a hole is 4 wide here to be 2 wide on the page. All of them look about
 * equally large. `ink` is what is filled inside: all of the shape where it is left out, or nothing, or the half of it on the
 * right, which is the side in shade in the plates too. Any two of them have to differ by a quarter of what they cover, at
 * every size they are drawn (tests/components/charts/indexKinds.test.ts).
 */
const KINDS: Record<IndexKind, { name: string; term: string; shape: string; ink?: string | null }> = {
  /** The diamond that the others are measured against. It stands upright, or it would pass for the disc of the clusters where it is small. */
  flat: { name: "Exact scan", term: "Flat", shape: "M0-6.4 4.4 0 0 6.4-4.4 0Z" },

  /** A cluster is round. */
  ivf: { name: "Clusters", term: "IVF", shape: "M-5 0a5 5 0 1 0 10 0a5 5 0 1 0-10 0Z" },
  /** A fork: at each one a search takes a side. */
  trees: { name: "Trees", term: "Annoy", shape: "M-.9-6.2H.9V-.6L5.8 5.1 4.6 6.1 0 .8-4.6 6.1-5.8 5.1-.9-.6Z" },
  /** A cluster cut in two, as the vectors are. */
  imi: { name: "Two-part clusters", term: "IMI", shape: "M-2.2-5.2A5.6 5.6 0 0 0-2.2 5.2ZM2.2-5.2A5.6 5.6 0 0 1 2.2 5.2Z" },
  /** A cluster with its center, which is what the graph links. */
  ivfhnsw: {
    name: "Clusters via a graph", term: "IVF-HNSW",
    shape: "M-5.5 0a5.5 5.5 0 1 0 11 0a5.5 5.5 0 1 0-11 0ZM-5.1 0a5.1 5.1 0 1 1 10.2 0a5.1 5.1 0 1 1-10.2 0ZM-1.2 0a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0-2.4 0Z",
  },

  /** Three linked points are the smallest graph. */
  hnsw: { name: "Graph", term: "HNSW", shape: "M0-6.2 5.9 4H-5.9Z" },

  /** Numbers rounded to steps. */
  sq: { name: "Rounded", term: "SQ", shape: "M-5.2 5.2V1.7H-1.8V-1.8H1.7V-5.2H5.2V5.2Z", ink: null },
  /** One of the blocks that a vector is cut into. */
  pq: { name: "Compressed", term: "PQ", shape: "M-4.8-4.8H4.8V4.8H-4.8Z", ink: null },
  /** The block, rotated. */
  opq: { name: "Rotated + compressed", term: "OPQ", shape: "M-2.4-5.9 5.9-2.4 2.4 5.9-5.9 2.4Z", ink: null },
  /** A hash sign: a signature is a hash. It is nothing but lines. */
  lsh: { name: "Signatures", term: "LSH", shape: "M-1.2-6-3.2 6H-2.8L-.8-6ZM2.8-6 .8 6H1.2L3.2-6ZM-6-2.5H6V-2.1H-6ZM-6 2.1H6V2.5H-6Z", ink: null },

  /** One idea and another: a plus. */
  ivfpq: {
    name: "Clusters + compressed", term: "IVF-PQ",
    shape: "M-2.1-5.8H2.1V-2.1H5.8V2.1H2.1V5.8H-2.1V2.1H-5.8V-2.1H-2.1Z", ink: "M0-5.8H2.1V-2.1H5.8V2.1H2.1V5.8H0Z",
  },
  /** A graph that stands on something pressed flat. */
  hnswpq: { name: "Graph + compressed", term: "HNSW-PQ", shape: "M0-6.4 5.4 1.2H-5.4ZM-5.4 5V5.8H5.4V5Z", ink: "M0-6.4 5.4 1.2H0Z" },
  /** The plus, rotated. */
  opqivfpq: {
    name: "Rotated + clusters + compressed", term: "OPQ-IVF-PQ",
    shape: "M.3-6.2 4.2-4.6 2.7-1.1 6.2 .3 4.6 4.2 1.1 2.7-.3 6.2-4.2 4.6-2.7 1.1-6.2-.3-4.6-4.2-1.1-2.7Z", ink: "M2.2-5.4 4.2-4.6 2.7-1.1 6.2 .3 4.6 4.2 1.1 2.7-.3 6.2-2.2 5.4Z",
  },

  /** A nut: put together by hand. */
  custom: { name: "Your own", term: "Index factory", shape: "M-3-5.3H3L6.1 0 3 5.3H-3L-6.1 0ZM-3.7 0a3.7 3.7 0 1 0 7.4 0a3.7 3.7 0 1 0-7.4 0Z" },
};

/** The plain name: "Graph". */
export const indexName = (kind: IndexKind): string => KINDS[kind].name;

/** The usual term: "HNSW". */
export const indexTerm = (kind: IndexKind): string => KINDS[kind].term;

/** The outline as path data around 0,0, for a mark drawn by hand. `IndexMark` draws it for you. */
export const indexShape = (kind: IndexKind): string => KINDS[kind].shape;

/** What is filled of it, as path data too: all of it, the half in shade, or nothing. */
export const indexInk = (kind: IndexKind): string | null => { const { shape, ink = shape } = KINDS[kind]; return ink; };
