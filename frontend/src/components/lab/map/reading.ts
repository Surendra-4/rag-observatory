/** What the map says of the index on it: how a search got on, what became of one passage, and what the signs mean. */

import { formatNumber, formatPlace, plural } from "@/lib/utils/format";
import { MOST_CENTRES, type Cells } from "./cells";
import type { Summary } from "./describe";
import { neighbours, type Walk } from "./graph";
import type { CellsInside, GraphInside } from "./inside";
import type { LeafSearch } from "./leaves";
import type { KeyItem } from "./Legend";

type Reading = {
  /** How many steps of the search can be gone through, and the milliseconds before each is taken. */
  length: number;
  pace: (step: number) => number;
  /** How far the search has got after so many steps. */
  progress: (step: number) => string;
  /** What the index did with a passage, and what the search did. */
  facts: (id: number) => string[];
  key: KeyItem[];
  summary: Summary;
};

/** "passages", or "vectors" where no text stands behind them. */
type Things = string;

const CELL_MS = 700;
/** Two-part clusters open hundreds of cells in one search. However many, they are played in this time. */
const ALL_CELLS_MS = 8000;

/** What cells and leaves have in common. Without a search `opened` is null. */
function readOpened(one: "cell" | "leaf", middle: "Center" | "Middle", { cellOf, sizes, filled }: Cells, opened: readonly number[] | null) {
  const { length } = opened ?? [];
  const allMarked = filled <= MOST_CENTRES;
  const key: KeyItem[] = [];
  if (length || (!opened && allMarked)) key.push({ sign: "middle", words: `${middle} of a ${one}${opened ? " it opened" : ""}` });
  if (opened && length < filled && allMarked) key.push({ sign: "shut", words: `${one === "cell" ? "Cell" : "Leaf"} left closed` });
  return {
    length,
    pace: () => Math.min(CELL_MS, ALL_CELLS_MS / length),
    key,
    /** Passages in the first so many it opened. */
    held: (step = length) => (opened ?? []).slice(0, step).reduce((sum, cell) => sum + sizes[cell], 0),
    whereItIs(id: number): string {
      const cell = cellOf[id];
      const name = `${one} ${formatNumber(cell + 1)}`;
      const place = sizes[cell] > 1 ? `In ${name} with ${plural(sizes[cell] - 1, "other")}` : `Alone in ${name}`;
      if (!opened) return place;
      const turn = opened.indexOf(cell);
      return `${place}, ${turn < 0 ? "not opened" : `opened ${formatPlace(turn + 1)}`}`;
    },
  };
}

export function readCells(things: Things, { nlist, centred, scanned, keep }: CellsInside, cells: Cells, opened: readonly number[] | null): Reading {
  const { length, pace, key, held, whereItIs } = readOpened("cell", centred ? "Center" : "Middle", cells, opened);
  const all = formatNumber(cells.cellOf.length);
  return {
    length, pace, key,
    progress: (step) => (!step && scanned ? `${plural(nlist, "cell center")} compared, to choose the nearest`
      : `${step} of ${plural(length, "cell")} opened: ${formatNumber(held(step))} of ${all} ${things} compared`),
    facts: (id) => [whereItIs(id)],
    summary: { kind: "cells", cells: nlist, filled: cells.filled, centred, keep, opened: opened && length, compared: held() },
  };
}

/** `leaves` and `search` are those of one tree out of `trees`. */
export function readTree(things: Things, trees: number, tree: number, leaves: Cells, search: LeafSearch | null): Reading {
  const { length, pace, key, held, whereItIs } = readOpened("leaf", "Middle", leaves, search && search.opened);
  const all = formatNumber(leaves.cellOf.length);
  return {
    length, pace, key,
    progress: (step) => `${step} of ${plural(length, "leaf", "leaves")} opened in this tree: ${formatNumber(held(step))} of ${all} ${things}`,
    facts(id) {
      if (!search || search.opened.includes(leaves.cellOf[id])) return [whereItIs(id)];
      const met = search.metIn.get(id);
      return [whereItIs(id), met === undefined ? NOT_COMPARED : `Compared in tree ${met + 1}`];
    },
    summary: { kind: "leaves", leaves: leaves.sizes.length, tree, trees, opened: search && length, elsewhere: search?.elsewhere ?? 0, compared: search?.metIn.size ?? 0 },
  };
}

const NOT_COMPARED = "Not compared in this search";

export function readGraph(things: Things, { graph, keep }: GraphInside, walk: Walk | null, nameOf: (id: number) => string): Reading {
  const compared = walk?.nodes.length ?? 0;
  const layerAt = (step: number) => walk?.layers.find(({ end }) => step < end);
  const key: KeyItem[] = [{ sign: "link", words: "Link to a neighbor" }, { sign: "upper", words: "Also on an upper layer" }];
  if (walk) key.push({ sign: "compared", words: "Compared" }, { sign: "way", words: "The way it took" });
  if (walk?.layers.some(({ gap }) => gap)) key.push({ sign: "gap", words: "Part of the way that is not known" });
  return {
    length: compared,
    pace(step) {
      const layer = layerAt(step);
      return Math.min(Math.max(2400 / (layer ? layer.end - layer.start : 1), 12), 340);
    },
    progress(step) {
      const layer = layerAt(step);
      return `${!layer ? "Done" : layer.level ? `Layer ${layer.level}` : "Bottom layer"}: ${formatNumber(step)} of ${formatNumber(graph.levelOf.length)} ${things} compared`;
    },
    facts(id) {
      const above = graph.levelOf[id];
      const links = `${plural(neighbours(graph, 0, id).length, "link")}, on ${above ? plural(above + 1, "layer") : "the bottom layer only"}`;
      if (!walk) return [links];
      const turn = walk.nodes.indexOf(id);
      return [links, turn < 0 ? NOT_COMPARED : `Compared ${formatPlace(turn + 1)}`];
    },
    key,
    summary: { kind: "graph", layers: graph.levels, keep, start: walk && nameOf(walk.layers[0].entered), compared },
  };
}
