"use client";

import { IconButton } from "@/components/ui/IconButton";
import { ChevronIcon } from "@/components/ui/icons";

/** Which of an index's trees is on the map, and the way to the others, round and round. */
export function TreeChoice({ tree, trees, onTurn }: { tree: number; trees: number; onTurn: (tree: number) => void }) {
  return (
    // Moved out by the room around the first arrow, so that the arrow itself stands under the edge of the map.
    <div role="group" aria-label="The trees of this index" className="-ms-3.5 flex items-center">
      <IconButton label="Previous tree" onClick={() => onTurn((tree + trees - 1) % trees)}><ChevronIcon className="rotate-90" /></IconButton>
      <p aria-live="polite" className="min-w-28 text-center font-semibold [font-variant-numeric:tabular-nums]">Tree {tree + 1} of {trees}</p>
      <IconButton label="Next tree" onClick={() => onTurn((tree + 1) % trees)}><ChevronIcon className="-rotate-90" /></IconButton>
    </div>
  );
}
