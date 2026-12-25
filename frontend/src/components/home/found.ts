import type { BasicKind } from "@/lib/lab/types";

/**
 * The share of the 10 nearest passages that an index of each kind finds, on average over the five questions of the
 * example. It is built as the lab suggests and searched with every search setting at its lowest, because with the
 * suggested ones all of them find most of what there is. `tests/unit/homeFound.test.ts` builds and measures them again.
 */
export const FOUND: Readonly<Record<BasicKind, number>> = { flat: 1, ivf: 0.52, hnsw: 0.98, pq: 0.68, ivfpq: 0.5 };

/** What each of them finds at least with the search settings the lab suggests. */
export const FOUND_AS_SUGGESTED = 0.92;
