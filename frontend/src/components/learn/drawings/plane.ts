/**
 * One small made-up library, 25 vectors on a plane, and the same question to it in every drawing, so that the kinds
 * of index can be compared by eye. What is searched, found and missed is worked out here the way each index does it.
 */

import { kmeans } from "@/lib/lab/kmeans";
import { rng } from "@/lib/lab/vectors";

export type Point = readonly [x: number, y: number];

export const WIDTH = 240;
export const HEIGHT = 160;
/** The corners of the plane, or of one that reaches `beyond` it on every side. */
export const corners = (beyond = 0): Point[] => [[-beyond, -beyond], [WIDTH + beyond, -beyond], [WIDTH + beyond, HEIGHT + beyond], [-beyond, HEIGHT + beyond]];
/** What gets divided reaches a little beyond the plane, so that no line runs along its edge. */
export const DIVIDED: readonly Point[] = corners(4);

/** By the group they fall into, each group around an empty middle, where the center of its cell is drawn. */
const GROUPS: readonly (readonly Point[])[] = [
  [[28, 30], [50, 20], [46, 56], [64, 40], [22, 58]],
  [[36, 104], [56, 144], [28, 134], [66, 96], [82, 138]],
  [[112, 26], [148, 42], [102, 56], [140, 20], [132, 70]],
  [[126, 112], [142, 146], [112, 140], [150, 102], [172, 140]],
  [[196, 38], [224, 64], [186, 74], [220, 24], [208, 98]],
];

export const VECTORS: readonly Point[] = GROUPS.flat();
export const EVERY_VECTOR: readonly number[] = VECTORS.map((_, i) => i);
export const QUESTION: Point = [154, 84];

const distance = ([ax, ay]: Point, [bx, by]: Point) => Math.hypot(ax - bx, ay - by);

/** Which of `points` lie nearest to a place, nearest first. */
export const nearest = (points: readonly Point[], to: Point): number[] => points.map((_, i) => i).sort((a, b) => distance(points[a], to) - distance(points[b], to));

/** What an exact scan returns for the three nearest. */
export const TRUE_NEAREST: readonly number[] = nearest(VECTORS, QUESTION).slice(0, 3);

/** Those of the three that a search finds when these are the vectors it compares. */
export const foundAmong = (compared: readonly number[]): number[] => TRUE_NEAREST.filter((vector) => compared.includes(vector));

/** What comes of a search that compares the question with these vectors, and before that with centers or planes. */
export function outcomeOf(compared: readonly number[], before?: { count: number; what: string }): string {
  const found = foundAmong(compared).length;
  const which = found === TRUE_NEAREST.length ? `all ${found}` : `${found} of the ${TRUE_NEAREST.length}`;
  const parts = before ? `: ${before.count} with ${before.what}, ${compared.length} with vectors` : "";
  return `Finds ${which} nearest with ${compared.length + (before?.count ?? 0)} comparisons${parts}.`;
}

// ---- Clusters ---- //

/** A part of the plane, and the vectors that lie in it. */
export type Area = { shape: readonly Point[]; vectors: readonly number[] };

export const CENTERS: readonly Point[] = GROUPS.map((group) => [0, 1].map((axis) => group.reduce((sum, point) => sum + point[axis], 0) / group.length) as unknown as Point);

/** A cell around each center: all of the plane that is nearer to it than to any other. */
function cellsAround(centers: readonly Point[]): Area[] {
  const cellOf = VECTORS.map((vector) => nearest(centers, vector)[0]);
  return centers.map((center, cell) => ({
    shape: centers.reduce((shape, other, i) => (i === cell ? shape : nearerTo(center, other, shape)), DIVIDED),
    vectors: cellOf.flatMap((one, vector) => (one === cell ? [vector] : [])),
  }));
}

/** The part of a shape that is nearer to `own` than to `other`: it is cut along the line halfway between them. */
function nearerTo(own: Point, other: Point, shape: readonly Point[]): readonly Point[] {
  const beyond = ([x, y]: Point) => (x - (own[0] + other[0]) / 2) * (other[0] - own[0]) + (y - (own[1] + other[1]) / 2) * (other[1] - own[1]);
  return shape.flatMap((corner, i) => {
    const next = shape[(i + 1) % shape.length];
    const [here, there] = [beyond(corner), beyond(next)];
    const part = here / (here - there);
    const crossing: Point = [corner[0] + part * (next[0] - corner[0]), corner[1] + part * (next[1] - corner[1])];
    return [...(here <= 0 ? [corner] : []), ...((here < 0 && there > 0) || (here > 0 && there < 0) ? [crossing] : [])];
  });
}

/** The cells a search looks into: those with the nearest centers, but for the ones that no vector is in. */
export const cellsSearched = (centers: readonly Point[], cells: readonly Area[], howMany: number): number[] =>
  nearest(centers, QUESTION).filter((cell) => cells[cell].vectors.length > 0).slice(0, howMany);

export const CELLS: readonly Area[] = cellsAround(CENTERS);

// ---- Two-part clusters ---- //

/**
 * The two halves of a vector are one number each here: how far right it lies, and how far down. Each half has 2 ** bits
 * centers of its own, and every pair of them is the center of a cell.
 */
export function halvesWith(bits: number): { across: readonly number[]; down: readonly number[]; pairs: readonly Point[]; cells: readonly Area[] } {
  const [across, down] = [0, 1].map((half) => [...kmeans(Float32Array.from(VECTORS, (vector) => vector[half]), 1, 2 ** bits, 1)]);
  const pairs = down.flatMap((y) => across.map((x): Point => [x, y]));
  return { across, down, pairs, cells: cellsAround(pairs) };
}

// ---- Trees ---- //

/** The most vectors in a leaf. */
const LEAF = 4;

type Leaf = Area & {
  /** How many planes there are on the way down to it. */
  depth: number;
  /** Whether the question comes to it. */
  opened: boolean;
};

/** Cuts what is left of the plane in two, halfway between two of its vectors picked at random, until a part is a leaf. */
function cutUp(part: Leaf, random: () => number): Leaf[] {
  const { shape, vectors, depth, opened } = part;
  if (vectors.length <= LEAF) return [part];
  const first = Math.floor(random() * vectors.length);
  const second = (first + 1 + Math.floor(random() * (vectors.length - 1))) % vectors.length;
  const ends = [VECTORS[vectors[first]], VECTORS[vectors[second]]];
  const sideOf = (place: Point) => nearest(ends, place)[0];
  return [0, 1].flatMap((side) => cutUp({
    shape: nearerTo(ends[side], ends[1 - side], shape),
    vectors: vectors.filter((vector) => sideOf(VECTORS[vector]) === side),
    depth: depth + 1,
    opened: opened && sideOf(QUESTION) === side,
  }, random));
}

/** The leaves of one tree. */
const treeFrom = (seed: number): Leaf[] => cutUp({ shape: DIVIDED, vectors: EVERY_VECTOR, depth: 0, opened: true }, rng(seed));

export const TREES: readonly (readonly Leaf[])[] = [8, 12, 60].map(treeFrom);

// ---- Graph ---- //

/** The vectors on each layer, the top one first. The bottom one has them all. */
export const LAYERS: readonly (readonly number[])[] = [[0, 9, 12], [0, 3, 5, 9, 12, 14, 19, 22], EVERY_VECTOR];

type Link = readonly [number, number];

/** Two of `some` points are linked unless a third is nearer to both. That leaves few links and still a way from each to every other. */
function linksAmong(points: readonly Point[], some: readonly number[]): Link[] {
  const apart = (a: number, b: number) => distance(points[a], points[b]);
  return some.flatMap((a, i) => some.slice(i + 1).filter((b) => !some.some((c) => Math.max(apart(a, c), apart(b, c)) < apart(a, b))).map((b) => [a, b] as const));
}

/** From link to link, always to the point nearest to the question, until no link leads nearer. */
function follow(points: readonly Point[], links: readonly Link[], from: number): number[] {
  const best = nearest(points, QUESTION);
  const way = [from];
  for (;;) {
    const here = way[way.length - 1];
    const next = best.find((one) => one === here || links.some((link) => link.includes(one) && link.includes(here)));
    if (next === undefined || next === here) return way;
    way.push(next);
  }
}

/** What a search compares when it follows the links of these: them, and all they are linked to. */
const comparedFrom = (followed: readonly number[], links: readonly Link[]): number[] =>
  [...new Set([...followed, ...links.filter((link) => link.some((end) => followed.includes(end))).flat()])];

export const linksOn = (layer: number): Link[] => linksAmong(VECTORS, LAYERS[layer]);

/** The way down: across every layer, and from its end to the same vector on the next. */
export const WAY: readonly (readonly number[])[] = LAYERS.reduce<number[][]>((ways, vectors, layer) => [...ways, follow(VECTORS, linksOn(layer), ways.at(-1)?.at(-1) ?? vectors[0])], []);

/** The vectors compared on each layer. At the bottom the links of everything it returns are followed too. */
export const COMPARED: readonly (readonly number[])[] = WAY.map((way, layer) => comparedFrom(layer === LAYERS.length - 1 ? [...way, ...TRUE_NEAREST] : way, linksOn(layer)));

// ---- Clusters via a graph ---- //

/** Twice as many cells as above, and smaller ones. */
const foundCenters = kmeans(Float32Array.from(VECTORS.flat()), 2, 11, 53);
export const LINKED_CENTERS: readonly Point[] = Array.from({ length: foundCenters.length / 2 }, (_, i) => [foundCenters[2 * i], foundCenters[2 * i + 1]]);
export const LINKED_CELLS: readonly Area[] = cellsAround(LINKED_CENTERS);
export const CENTER_LINKS: readonly Link[] = linksAmong(LINKED_CENTERS, LINKED_CENTERS.map((_, i) => i));

/** The way over the centers, from the first of them, and the ones compared on it. */
export const CENTER_WAY: readonly number[] = follow(LINKED_CENTERS, CENTER_LINKS, 0);
export const CENTERS_COMPARED: readonly number[] = comparedFrom(CENTER_WAY, CENTER_LINKS);
