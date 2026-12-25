/** Cells as they lie on the map: those an index sorts its passages into, or the leaves of one of its trees. */

import type { SearchStep } from "@/lib/lab/types";
import { TONES } from "./tints";

export type Cells = {
  /** For each passage, its cell. */
  cellOf: Int32Array;
  /** x and y of each cell's middle: the mean of its dots, which is where a flat projection puts the mean of its vectors. */
  centres: Float32Array;
  /** Passages per cell. */
  sizes: Int32Array;
  /** How many cells hold any. */
  filled: number;
  /** A tone of ink for each cell, chosen so that cells next to each other differ. */
  tone: Uint8Array;
};

/** With more cells than this, only those that a search opened get a mark in their middle: so many marks would hide the dots. */
export const MOST_CENTRES = 400;

export function cellsOf(points: Float32Array, cellOf: Int32Array, nlist: number): Cells {
  const centres = new Float32Array(nlist * 2);
  const sizes = new Int32Array(nlist);
  for (let i = 0; i < cellOf.length; i++) {
    centres[2 * cellOf[i]] += points[2 * i];
    centres[2 * cellOf[i] + 1] += points[2 * i + 1];
    sizes[cellOf[i]]++;
  }
  const filled = [...sizes.keys()].filter((cell) => sizes[cell] > 0);
  for (const cell of filled) {
    centres[2 * cell] /= sizes[cell];
    centres[2 * cell + 1] /= sizes[cell];
  }
  return { cellOf, centres, sizes, filled: filled.length, tone: toneCells(centres, filled) };
}

/**
 * Give each cell another tone than the cell nearest to it, and of the tones left the one whose nearest cell so far is the furthest
 * away. For that, the nearest of a cell comes before the cell itself. Of two-part clusters most are empty, and are left out.
 */
function toneCells(centres: Float32Array, filled: number[]): Uint8Array {
  const tone = new Uint8Array(centres.length / 2);
  const apart = (a: number, b: number) => (centres[2 * a] - centres[2 * b]) ** 2 + (centres[2 * a + 1] - centres[2 * b + 1]) ** 2;
  const nearestTo = (cell: number) => filled.reduce((best, other) => (other !== cell && (best < 0 || apart(cell, other) < apart(cell, best)) ? other : best), -1);
  const done: number[] = [];
  const met = new Set<number>();
  for (const first of filled) {
    const way: Array<{ cell: number; next: number }> = [];
    for (let cell = first; cell >= 0 && !met.has(cell);) {
      met.add(cell);
      const next = nearestTo(cell);
      way.push({ cell, next });
      cell = next;
    }
    for (const { cell, next } of way.reverse()) {
      const nearest = TONES.map(() => Infinity);
      for (const other of done) nearest[tone[other]] = Math.min(nearest[tone[other]], other === next ? -1 : apart(cell, other));
      tone[cell] = nearest.indexOf(Math.max(...nearest));
      done.push(cell);
    }
  }
  return tone;
}

/** The cells a search opened, nearest first; null without a search. */
export function openedCells(steps: readonly SearchStep[] | undefined): number[] | null {
  return steps?.find((step) => step.type === "cells")?.probed ?? null;
}
