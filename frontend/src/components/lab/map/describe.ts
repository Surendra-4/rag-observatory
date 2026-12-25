/** The map in words: one sentence that says what it shows now. */

import { indexName } from "@/components/charts/indexKinds";
import { inARow } from "@/lib/lab/words";
import { formatNumber, plural } from "@/lib/utils/format";
import type { Kept } from "./inside";
import type { Mark } from "./marks";

/** The index on the map, and what one search did in it. Without a search, `opened` and `start` are null. */
export type Summary =
  | {
      kind: "cells"; cells: number;
      /** How many of them hold a passage. */
      filled: number;
      centred: boolean; keep: Kept; opened: number | null; compared: number;
    }
  | {
      kind: "leaves"; leaves: number;
      /** The tree on the map, counted from 0, and how many there are. */
      tree: number; trees: number;
      /** Leaves opened in this tree, and in all the others. */
      opened: number | null; elsewhere: number; compared: number;
    }
  | { kind: "graph"; layers: number; keep: Kept; start: string | null; compared: number };

export type Shown = {
  /** Dots there are, and dots drawn: fewer if there are too many to tell apart. */
  count: number;
  drawn: number;
  /** How many files the passages come from; 0 for made-up vectors, which come from none. */
  files: number;
  /** Names of the files that the filter did not fade; none if there is no filter. */
  picked: string[];
  /** What the question is called: "your question". */
  question: string;
  /** The passage closest to the question, in words; null without a question. */
  nearest: string | null;
  marks: Mark[];
  /** Whether the exact scan's result is there too. Without it nobody knows what an index missed. */
  checked: boolean;
  index?: Summary | null;
};

export function describe(shown: Shown): string {
  return `${whatIsThere(shown)}${whatHappened(shown)}.`;
}

function whatIsThere({ count, drawn, files, index }: Shown): string {
  const things = files ? `${plural(count, "passage")} from ${plural(files, "file")}` : `${formatNumber(count)} made-up ${count === 1 ? "vector" : "vectors"}`;
  const all = drawn < count ? `A sample of ${formatNumber(drawn)} from ${things}` : things;
  switch (index?.kind) {
    case "cells": return `${all}, sorted into ${index.filled < index.cells ? `${formatNumber(index.filled)} of ` : ""}${plural(index.cells, "cell")}`;
    case "leaves": return `${all}, sorted into ${plural(index.leaves, "leaf", "leaves")} by ${index.trees > 1 ? `tree ${index.tree + 1} of ${index.trees}` : "one tree"}`;
    case "graph": return `${all}, linked into a graph of ${plural(index.layers, "layer")}`;
    default: return all;
  }
}

function whatHappened({ count, files, picked, question, nearest, marks, checked, index }: Shown): string {
  const missed = marks.filter((mark) => mark.kind === "missed").length;
  const among = missed + marks.filter((mark) => mark.kind === "found").length;
  const outcome = !checked || !marks.length ? [] : [missed ? `missed ${missed} of the ${among} nearest` : `found all of the ${among} nearest`];
  const thing = files ? "passage" : "vector";
  const searched = (first: string, comparedWith: string) => `; the search ${inARow([first, `compared ${question} with ${comparedWith}`, ...outcome])}`;
  switch (index?.kind) {
    case "cells":
      if (index.opened === null) return `; each line ties a dot to the ${index.centred ? "center" : "middle"} of its cell`;
      return searched(`opened ${formatNumber(index.opened)} of them`, inShort(index.compared, thing, index.keep));
    case "leaves":
      if (index.opened === null) return "; each line ties a dot to the middle of its leaf";
      return searched(`opened ${index.opened || "none"} of them${index.elsewhere ? ` and ${formatNumber(index.elsewhere)} in the other ${index.trees > 2 ? "trees" : "tree"}` : ""}`, plural(index.compared, thing));
    case "graph":
      if (index.start === null) return "; the larger a dot, the more layers it is on";
      return searched(`started at ${index.start}`, index.keep ? inShort(index.compared, thing, index.keep) : `${formatNumber(index.compared)} of them`);
  }
  if (nearest) return `; ${question} sits nearest to ${nearest}${missed ? `, and the index missed ${missed} of the ${among} nearest` : ""}`;
  if (picked.length) return `; only those of ${picked.length < 3 ? inARow(picked) : `${picked.slice(0, 2).join(", ")} and ${picked.length - 2} more`} stand out`;
  return count > 1 ? "; dots close together usually say similar things" : "";
}

/** "31 passages", or what an index keeps of them, called as the index is that does only that: "31 compressed passages". */
function inShort(count: number, thing: string, keep: Kept): string {
  if (!keep) return plural(count, thing);
  const word = indexName(keep).toLowerCase();
  return keep === "lsh" ? `the ${word} of ${plural(count, thing)}` : plural(count, `${word} ${thing}`);
}
