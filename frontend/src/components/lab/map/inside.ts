/** What there is to see inside an index: cells, trees or a graph, whichever parts it was put together from. */

import { indexTerm } from "@/components/charts/indexKinds";
import { PLANS, type Plan } from "@/lib/lab/parts";
import type { Anatomy, IndexKind, SearchStep } from "@/lib/lab/types";

/** An index to show on the map, and what it did in one search. */
export type MapIndex = {
  anatomy: Anatomy;
  steps?: SearchStep[];
  /**
   * Gives the index its name. What was built tells the kind too, but for one case: an index of a person's
   * own that has the parts of a named kind goes by that name unless this says "custom".
   */
  kind?: IndexKind;
  /** What it is called, where that says more than its kind and its usual term do: "Your own: graph + compressed". */
  name?: string;
};

type AnatomyOf<K extends Anatomy["kind"]> = Extract<Anatomy, { kind: K }>;

export type Graph = Omit<AnatomyOf<"hnsw">, "kind">;
export type Tree = AnatomyOf<"trees">["trees"][number];

/** The short form of the passages that a search compares the question with; null for the passages themselves. */
export type Kept = Plan["keep"];

export type CellsInside = {
  kind: "cells";
  /** For each passage, its cell. */
  cellOf: Int32Array;
  /** How many cells there are, the empty ones too. */
  nlist: number;
  /** Whether a cell has a centre of its own. In two-part clusters it has two halves, each of which many cells share. */
  centred: boolean;
  /** Whether a search compares the question with every centre. The others find the nearest cells without that. */
  scanned: boolean;
  keep: Kept;
};
export type GraphInside = { kind: "graph"; graph: Graph; keep: Kept };
type TreesInside = { kind: "trees"; trees: Tree[] };

/** Null for an index that goes through all passages in one pile: there is nothing to see in it. */
export function insideOf(anatomy: Anatomy): CellsInside | GraphInside | TreesInside | null {
  switch (anatomy.kind) {
    case "flat":
    case "pq":
      return null;
    case "ivf":
    case "ivfpq":
      return { kind: "cells", cellOf: anatomy.cellOf, nlist: anatomy.nlist, centred: true, scanned: true, keep: anatomy.kind === "ivfpq" ? "pq" : null };
    case "hnsw":
      return { kind: "graph", graph: anatomy, keep: null };
    case "trees":
      return { kind: "trees", trees: anatomy.trees };
    case "composed": {
      const { cells, graph, plan: { sort, keep } } = anatomy;
      if (graph) return { kind: "graph", graph, keep };
      return cells && { kind: "cells", cellOf: cells.cellOf, nlist: cells.nlist, centred: sort !== "imi", scanned: sort === "ivf", keep };
    }
  }
}

const NAMED = Object.keys(PLANS) as (keyof typeof PLANS)[];

export function kindOf({ anatomy, kind }: MapIndex): IndexKind {
  if (kind) return kind;
  if (anatomy.kind !== "composed") return anatomy.kind;
  const { change, sort, keep, visit } = anatomy.plan;
  return NAMED.find((name) => {
    const plan = PLANS[name];
    return plan.change === change && plan.sort === sort && plan.keep === keep && plan.visit === visit;
  }) ?? "custom";
}

/** The usual term for an index, "HNSW". For one of a person's own it is what FAISS calls it, if FAISS has one like it. */
export function termOf(index: MapIndex): string | undefined {
  const kind = kindOf(index);
  if (kind !== "custom") return indexTerm(kind);
  return (index.anatomy.kind === "composed" && index.anatomy.factory) || undefined;
}
