/** What a build did, step by step, read off what came out of it. The steps are those of the recipes in lib/lab. */

import type { ComposedAnatomy } from "@/lib/lab/parts";
import { composedFor } from "@/lib/lab/recipes";
import type { Anatomy } from "@/lib/lab/types";
import { formatBytes, formatNumber, formatTime, formatWhole, plural } from "@/lib/utils/format";
import { numbersLeft, partsIn, type PartId } from "./plan";
import type { RoomIndex } from "./room";

/** `result` is null until the inside of the index is there to read it off. */
type BuildStep = { name: string; result: string | null };

type Inside<K extends Anatomy["kind"]> = Extract<Anatomy, { kind: K }>;
type Index = Pick<RoomIndex, "kind" | "params" | "count" | "dim">;

export function buildSteps(index: Index, anatomy: Anatomy | null): BuildStep[] {
  const inside = <K extends Anatomy["kind"]>(kind: K) => (anatomy?.kind === kind ? (anatomy as Inside<K>) : null);
  switch (index.kind) {
    case "flat": return [];
    case "ivf": return cells(inside("ivf"));
    case "hnsw": return graph(inside("hnsw"));
    case "pq": return codes(index, "Cut the vectors into parts");
    case "ivfpq": return [
      ...cells(inside("ivfpq")),
      { name: "Subtract the centers", result: "How each vector differs from the center of its cell" },
      ...codes(index, "Cut the differences into parts"),
    ];
    case "trees": return trees(inside("trees"));
    default: return stations(index, inside("composed"));
  }
}

function cells(inside: Pick<Inside<"ivf">, "nlist" | "cellOf"> | null): BuildStep[] {
  const { least, most } = passagesIn(inside);
  return [
    { name: "Find the centers", result: inside && `${plural(inside.nlist, "center")}, one for each cell` },
    { name: "Sort the passages into cells", result: inside && `${range(least, most, "passage")} in each` },
  ];
}

/** How full the cells are, and how many of them hold any passage. */
function passagesIn(inside: { nlist: number; cellOf: Int32Array } | null): { least: number; most: number; filled: number } {
  const sizes = new Uint32Array(inside?.nlist ?? 0);
  for (const cell of inside?.cellOf ?? []) sizes[cell]++;
  const [least, most] = extent(sizes);
  return { least, most, filled: sizes.filter((size) => size > 0).length };
}

type Links = Pick<Inside<"hnsw">, "levels" | "levelOf" | "links0" | "upper">;

function graph(inside: Inside<"hnsw"> | null): BuildStep[] {
  const [layers, link] = ["Spread the passages over layers", "Link each passage to near ones"];
  if (!inside) return [{ name: layers, result: null }, { name: link, result: null }];
  const [bottom, ...above] = Array.from({ length: inside.levels }, (_, level) => formatNumber(inside.levelOf.filter((highest) => highest >= level).length));
  return [
    { name: layers, result: above.length ? `${bottom} at the bottom, then ${above.join(", then ")}` : "All of them on one layer" },
    { name: link, result: linksIn(inside) },
  ];
}

function linksIn({ levelOf, links0, upper }: Links): string {
  const links = links0.filter((id) => id >= 0).length + upper.reduce((sum, pairs) => sum + pairs.length / 2, 0);
  return `${plural(links, "link")}, ${formatWhole(links / levelOf.length)} for each on average`;
}

function codes({ params: { m, nbits }, dim }: Pick<RoomIndex, "params" | "dim">, cut: string): BuildStep[] {
  return [
    { name: cut, result: cutInto(m, dim) },
    { name: "Learn a codebook for each part", result: `${plural(m, "codebook")}, each with up to ${formatNumber(2 ** nbits)} typical parts` },
    { name: "Write the codes", result: shortForm(m * nbits, dim) },
  ];
}

/** How the numbers of a vector are cut into this many parts. */
export const cutInto = (parts: number, numbers: number): string => `${plural(parts, "part")} of ${range(Math.floor(numbers / parts), Math.ceil(numbers / parts), "number")}`;

/** What is kept of a passage, against what its vector takes. */
const shortForm = (bits: number, dim: number): string => `${plural(Math.ceil(bits / 8), "byte")} for each passage, where its vector takes ${formatNumber(dim * Float32Array.BYTES_PER_ELEMENT)}`;

function trees(inside: Inside<"trees"> | null): BuildStep[] {
  const [, deepest] = extent(inside?.trees.map(({ depth }) => depth) ?? []);
  const leaves = range(...extent(inside?.trees.map(({ leafSizes }) => leafSizes.length) ?? []), "leaf", "leaves");
  const sizes = inside?.trees.flatMap(({ leafSizes }) => [...leafSizes]) ?? [];
  const average = Math.round(sizes.reduce((sum, size) => sum + size, 0) / sizes.length);
  return [
    { name: "Grow the trees", result: inside && `${plural(inside.trees.length, "tree")}, up to ${plural(deepest, "cut")} from the root to a leaf` },
    { name: "Fill the leaves", result: inside && `${leaves} in each tree, with ${range(...extent(sizes), "passage")}, ${formatNumber(average)} on average` },
  ];
}

/** An index that went through the stations, and how many numbers its vectors had left after the first. */
type Made = Pick<Index, "params" | "dim"> & Pick<ComposedAnatomy, "cells" | "graph"> & { numbers: number };

/** What a part that was chosen left in the index. If it is not there, "0 cells" in its place would be made up. */
function made<T>(what: T | null, name: string): T {
  if (what === null) throw new Error(`This index has no ${name} to show, though it was built with them.`);
  return what;
}

const sorted = (index: Made): string => {
  const cells = made(index.cells, "cells");
  const { least, most } = passagesIn(cells);
  return `${plural(cells.nlist, "cell")} with ${range(least, most, "passage")}`;
};

/** What each part does when an index is built, and what came of it. */
const PART_STEPS: Readonly<Record<PartId, { name: string; did: (made: Made) => string }>> = {
  opq: { name: "Turn the vectors", did: () => "All of them the same way" },
  pca: { name: "Keep fewer numbers", did: ({ dim, numbers }) => `${formatNumber(dim)} numbers become ${formatNumber(numbers)}` },
  ivf: { name: "Sort the passages into cells", did: sorted },
  ivfhnsw: { name: "Sort the passages into cells", did: (made) => `${sorted(made)}, and a graph over their centers` },
  imi: {
    name: "Sort each half of the vectors",
    did(index) {
      const cells = made(index.cells, "cells");
      return `${formatNumber(passagesIn(cells).filled)} of ${plural(cells.nlist, "cell")} have passages`;
    },
  },
  sq: { name: "Round every number", did: ({ params, dim, numbers }) => `${plural(params.sq_bits, "bit")} for each: ${shortForm(params.sq_bits * numbers, dim)}` },
  pq: { name: "Write a short code for each vector", did: ({ params, dim, numbers }) => `${cutInto(params.m, numbers)}: ${shortForm(params.m * params.nbits, dim)}` },
  lsh: { name: "Write a signature for each vector", did: ({ params, dim }) => `${plural(params.lsh_bits, "plane")}: ${shortForm(params.lsh_bits, dim)}` },
  hnsw: {
    name: "Link each passage to near ones",
    did(index) {
      const graph = made(index.graph, "links");
      return `${linksIn(graph)}, on ${plural(graph.levels, "layer")}`;
    },
  },
};

/** The parts of a composed kind in the order the vectors went through them, with the time each took and what it keeps. */
function stations({ kind, params, dim }: Index, inside: ComposedAnatomy | null): BuildStep[] {
  const plan = composedFor(kind)?.planOf(params);
  if (!plan) return [];
  const numbers = numbersLeft(plan, params, dim);
  return partsIn(plan).map(({ station, id }) => {
    const { name, did } = PART_STEPS[id];
    const cost = inside?.built.find((one) => one.station === station);
    return { name, result: inside && cost ? `${did({ params, dim, numbers, ...inside })}. It took ${formatTime(cost.ms)} and keeps ${formatBytes(cost.bytes)}.` : null };
  });
}

/** The smallest and the largest of these; 0 for none. Not by `Math.min(...all)`, which cannot take as many as there can be cells. */
function extent(all: ArrayLike<number>): [least: number, most: number] {
  let [least, most] = [all[0] ?? 0, all[0] ?? 0];
  for (let i = 1; i < all.length; i++) {
    if (all[i] < least) least = all[i];
    if (all[i] > most) most = all[i];
  }
  return [least, most];
}

/** "3 to 5 passages", or "4 passages" where both are the same. */
const range = (least: number, most: number, one: string, many?: string): string => (least === most ? plural(most, one, many) : `${formatNumber(least)} to ${plural(most, one, many)}`);
