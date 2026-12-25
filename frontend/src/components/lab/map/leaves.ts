/** One search through the trees of an index, seen from the tree that is on the map. */

import type { SearchStep } from "@/lib/lab/types";

export type LeafSearch = {
  /** The leaves it opened in this tree, in that order. None if it ended before it came here. */
  opened: number[];
  /** How many leaves it opened in the other trees. */
  elsewhere: number;
  /** Every passage it compared, and the tree in whose leaf it met that one first. */
  metIn: ReadonlyMap<number, number>;
};

export function leafSearch(steps: readonly SearchStep[] | undefined, tree: number): LeafSearch | null {
  const leaves = (steps ?? []).filter((step) => step.type === "leaf");
  if (!leaves.length) return null;
  const opened = leaves.filter((step) => step.tree === tree).map((step) => step.leaf);
  const metIn = new Map<number, number>();
  for (const { tree, members } of leaves) for (const id of members) if (!metIn.has(id)) metIn.set(id, tree);
  return { opened, elsewhere: leaves.length - opened.length, metIn };
}
