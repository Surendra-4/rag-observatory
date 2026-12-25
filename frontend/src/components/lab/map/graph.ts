/** An index's graph (HNSW) as it lies on the map, and the way one search took through it. */

import type { SearchStep } from "@/lib/lab/types";
import type { Graph } from "./inside";

export type Links = {
  /** Node numbers two by two, each link once: first every dot's shortest link on the map, then every dot's second, and so on. */
  pairs: Int32Array;
  /** How many numbers of `pairs` are taken up by the first, the first two, ... rounds. */
  ends: number[];
};

/**
 * What keeps a graph from being drawn, or null. Everything below takes for granted that every layer is there with links between
 * nodes there are, so this is asked once, when an index comes to the map.
 */
export function brokenPart({ M, levels, levelOf, entry, links0, upper }: Graph): string | null {
  const count = levelOf.length;
  if (links0.length !== count * 2 * M) return "the links of its bottom layer";
  if (upper.length !== levels - 1 || upper.some((layer) => !layer || layer.length % 2 !== 0)) return "a layer above the bottom one";
  if (!(entry >= 0 && entry < count)) return "the place where a search starts";
  const isNode = (id: number) => id >= 0 && id < count;
  if (!links0.every((id) => id === -1 || isNode(id)) || !upper.every((layer) => layer.every(isNode))) return "a passage that a link leads to";
  return null;
}

/** The links of one layer between dots that are drawn. */
export function linksOf(graph: Graph, layer: number, points: Float32Array, drawn: Int32Array): Links {
  const isDrawn = new Uint8Array(graph.levelOf.length);
  for (const id of drawn) isDrawn[id] = 1;
  const length = (a: number, b: number) => (points[2 * a] - points[2 * b]) ** 2 + (points[2 * a + 1] - points[2 * b + 1]) ** 2;
  const out = new Map<number, number[]>();
  const add = (a: number, b: number) => {
    if (b < 0 || !isDrawn[a] || !isDrawn[b]) return;
    const list = out.get(a);
    if (list) list.push(b);
    else out.set(a, [b]);
  };
  if (layer > 0) {
    const upper = graph.upper[layer - 1];
    for (let i = 0; i + 1 < upper.length; i += 2) add(upper[i], upper[i + 1]);
  } else {
    const width = 2 * graph.M;
    for (const id of drawn) for (let slot = id * width; slot < (id + 1) * width; slot++) add(id, graph.links0[slot]);
  }
  let rounds = 0;
  for (const [id, list] of out) {
    list.sort((a, b) => length(id, a) - length(id, b) || a - b);
    rounds = Math.max(rounds, list.length);
  }
  const pairs: number[] = [];
  const ends: number[] = [];
  for (let round = 0; round < rounds; round++) {
    for (const [id, list] of out) {
      if (round >= list.length) continue;
      const other = list[round];
      // The other end may list the same link: it is drawn once, in the earlier of the two rounds.
      const back = out.get(other)?.indexOf(id) ?? -1;
      if (back >= 0 && (back < round || (back === round && other < id))) continue;
      pairs.push(id, other);
    }
    ends.push(pairs.length);
  }
  return { pairs: Int32Array.from(pairs), ends };
}

/** Every node this one links to on a layer. */
export function neighbours(graph: Graph, layer: number, node: number): number[] {
  if (layer === 0) {
    const width = 2 * graph.M;
    return Array.from(graph.links0.subarray(node * width, (node + 1) * width)).filter((other) => other >= 0);
  }
  const upper = graph.upper[layer - 1];
  const list: number[] = [];
  for (let i = 0; i + 1 < upper.length; i += 2) if (upper[i] === node) list.push(upper[i + 1]);
  return list;
}

type WalkLayer = {
  level: number;
  entered: number;
  left: number;
  /** The comparisons made on this layer: from `start` up to, not including, `end`. */
  start: number;
  end: number;
  /** From `entered` to `left` over links the search followed; from the first node on that is known to have led there, where that is not `entered`. */
  path: number[];
  /** From `entered` to where `path` begins, when nobody knows how the search got from the one to the other. */
  gap: [from: number, to: number] | null;
};

/** One search through the graph, comparison by comparison. */
export type Walk = {
  /** The node compared at each step, none of them twice, and the node whose link led to it (-1 for the one the search starts from). */
  nodes: number[];
  from: number[];
  layers: WalkLayer[];
};

export function walkOf(graph: Graph, steps: readonly SearchStep[] | undefined): Walk | null {
  const visits = (steps ?? []).filter((step) => step.type === "layer");
  if (!visits.length) return null;
  const walk: Walk = { nodes: [], from: [], layers: [] };
  for (const { level, entered, left, visited } of visits) {
    const start = walk.nodes.length;
    // Those of this layer first: where two could have led to a node, `retrace` takes the first.
    const cameFrom = retrace(linksFrom(graph, level, [entered, ...visited, ...walk.nodes]), entered, walk.nodes, visited);
    walk.nodes.push(...visited);
    walk.from.push(...visited.map((node) => cameFrom.get(node) ?? -1));
    const path = [left];
    for (let node = cameFrom.get(left); path[path.length - 1] !== entered && node !== undefined; node = cameFrom.get(node)) path.push(node);
    const [first] = path.reverse();
    walk.layers.push({ level, entered, left, start, end: walk.nodes.length, path, gap: first === entered ? null : [entered, first] });
  }
  return walk;
}

function linksFrom(graph: Graph, layer: number, nodes: number[]): Map<number, number[]> {
  if (layer === 0) return new Map(nodes.map((node) => [node, neighbours(graph, 0, node)]));
  const links = new Map<number, number[]>(nodes.map((node) => [node, []]));
  const upper = graph.upper[layer - 1];
  for (let i = 0; i + 1 < upper.length; i += 2) links.get(upper[i])?.push(upper[i + 1]);
  return links;
}

/**
 * The node from which a search reached each node on one layer; none is given for one that nothing known links to. An
 * index only says which nodes it compared, in order. But a search that moves to a node compares all of its neighbours
 * that are new to it, one after another, so it had moved to the node whose new neighbours are just what comes next.
 * That may be one it compared on a layer above (`earlier`) and met again here, which the index does not mention.
 */
function retrace(links: Map<number, number[]>, entered: number, earlier: number[], visited: number[]): Map<number, number> {
  const linkedFrom = new Map<number, number[]>([...links.keys()].map((node) => [node, []]));
  for (const [node, out] of links) for (const other of out) linkedFrom.get(other)?.push(node);
  const compared = new Set([...earlier, entered]);
  const reached = new Set([entered]);
  const cameFrom = new Map<number, number>();
  /** The way to a node from one that was reached on this layer, through others the search had compared; null if there is none. */
  const wayTo = (goal: number): number[] | null => {
    const onwards = new Map<number, number | null>([[goal, null]]);
    for (const node of onwards.keys()) { // goes on to those added on the way
      if (reached.has(node)) {
        const way: number[] = [];
        for (let at: number | null = node; at !== null; at = onwards.get(at) ?? null) way.push(at);
        return way;
      }
      for (const before of linkedFrom.get(node) ?? []) if (compared.has(before) && !onwards.has(before)) onwards.set(before, node);
    }
    return null;
  };
  for (let i = visited[0] === entered ? 1 : 0; i < visited.length; ) {
    let [way, run, best]: [number[], number, number] = [[], 1, 0];
    for (const node of linkedFrom.get(visited[i]) ?? []) {
      if (!compared.has(node)) continue;
      const fresh = new Set(links.get(node)?.filter((other) => !compared.has(other)));
      let next = 0;
      while (fresh.has(visited[i + next])) next++;
      const fit = next && next === fresh.size ? visited.length + next : next;
      const there = fit > best ? wayTo(node) : null;
      if (there) [way, run, best] = [there, next, fit];
    }
    const now = visited.slice(i, i + run);
    way.forEach((node, step) => { if (step) cameFrom.set(node, way[step - 1]); });
    if (way.length) for (const node of now) cameFrom.set(node, way[way.length - 1]);
    for (const node of [...way, ...now]) reached.add(node);
    for (const node of now) compared.add(node);
    i += run;
  }
  return cameFrom;
}
