import { describe, expect, it } from "vitest";
import { brokenPart, linksOf, neighbours, walkOf } from "@/components/lab/map/graph";
import type { Anatomy, SearchStep } from "@/lib/lab/types";
import { rng } from "@/lib/lab/vectors";

type Graph = Extract<Anatomy, { kind: "hnsw" }>;

/** A graph from lists of links: `bottom[node]` and, for the layers above, `[node, neighbour]` pairs. */
function graphOf(bottom: number[][], upper: Array<Array<[number, number]>> = [], M = 2): Graph {
  const links0 = new Int32Array(bottom.length * 2 * M).fill(-1);
  bottom.forEach((list, node) => links0.set(list, node * 2 * M));
  const levelOf = new Uint8Array(bottom.length);
  upper.forEach((pairs, i) => pairs.flat().forEach((node) => { levelOf[node] = i + 1; }));
  return { kind: "hnsw", M, levels: upper.length + 1, levelOf, entry: 0, links0, upper: upper.map((pairs) => Int32Array.from(pairs.flat())) };
}

const inPairs = (pairs: Int32Array) => Array.from({ length: pairs.length / 2 }, (_, i) => `${pairs[2 * i]}-${pairs[2 * i + 1]}`);

describe("the links of a graph", () => {
  const points = Float32Array.from([0, 0, 0.1, 0, 0.3, 0, 1, 0]);
  const graph = graphOf([[2, 1], [0, 2], [1, 0, 3], [2]], [[[0, 2], [2, 0]]]);
  const everyone = Int32Array.from([0, 1, 2, 3]);

  it("are drawn once although both ends list them, each dot's shortest first", () => {
    const { pairs, ends } = linksOf(graph, 0, points, everyone);
    expect(inPairs(pairs)).toHaveLength(4);
    expect(new Set(inPairs(pairs).map((pair) => pair.split("-").sort().join("-")))).toEqual(new Set(["0-1", "1-2", "0-2", "2-3"]));
    expect(inPairs(pairs.slice(0, ends[0]))).toEqual(["0-1", "2-1", "3-2"]);
    expect(ends[ends.length - 1]).toBe(pairs.length);
  });

  it("are left out where one end is not drawn", () => {
    expect(inPairs(linksOf(graph, 0, points, Int32Array.from([0, 1, 3])).pairs)).toEqual(["0-1"]);
  });

  it("belong to one layer", () => {
    expect(inPairs(linksOf(graph, 1, points, everyone).pairs)).toEqual(["0-2"]);
    expect(neighbours(graph, 0, 2)).toEqual([1, 0, 3]);
    expect(neighbours(graph, 1, 2)).toEqual([0]);
    expect(neighbours(graph, 1, 3)).toEqual([]);
  });
});

/**
 * The search every HNSW index does, written out here so that the way it took is known: straight down to the bottom
 * layer, and there a look around among the `ef` nearest. No node is compared twice, whatever the number of layers, so
 * one that is met again on a lower layer is not mentioned there.
 */
function search(graph: Graph, distance: (node: number) => number, ef: number) {
  const byDistance = (a: number, b: number) => distance(a) - distance(b);
  const compared = new Set([graph.entry]);
  const steps: SearchStep[] = [];
  const cameFrom = [-1];
  let near = [graph.entry];
  for (let level = graph.levels - 1; level >= 0; level--) {
    const places = level > 0 ? 1 : ef;
    const entered = near[0];
    const visited = steps.length ? [] : [entered];
    const met = new Set(near);
    const open = [...near];
    while (open.length) {
      const now = open.sort(byDistance).shift() as number;
      if (near.length >= places && distance(now) > distance(near[near.length - 1])) break;
      for (const node of neighbours(graph, level, now)) {
        if (met.has(node)) continue;
        met.add(node);
        if (!compared.has(node)) {
          compared.add(node);
          visited.push(node);
          cameFrom.push(now);
        }
        if (near.length < places || distance(node) < distance(near[near.length - 1])) {
          near = [...near, node].sort(byDistance).slice(0, places);
          open.push(node);
        }
      }
    }
    steps.push({ type: "layer", level, entered, left: near[0], visited });
  }
  return { steps, cameFrom };
}

describe("the way one search took", () => {
  it("is empty without a search, or when the steps are those of another kind of index", () => {
    const graph = graphOf([[1], [0]]);
    expect(walkOf(graph, undefined)).toBeNull();
    expect(walkOf(graph, [{ type: "cells", probed: [1] }])).toBeNull();
  });

  it("goes from the entry point over real links to where each layer was left", () => {
    // 0 is the entry point; on the bottom layer the search goes 2, 3, 5 and looks at 4 on the way.
    const graph = graphOf([[1, 2], [0], [0, 3], [2, 4, 5], [3], [3]], [[[0, 2], [2, 0]]]);
    const walk = walkOf(graph, [
      { type: "layer", level: 1, entered: 0, left: 2, visited: [0, 2] },
      { type: "layer", level: 0, entered: 2, left: 5, visited: [3, 4, 5] },
    ]);
    expect(walk?.nodes).toEqual([0, 2, 3, 4, 5]);
    expect(walk?.from).toEqual([-1, 0, 2, 3, 3]);
    expect(walk?.layers.map(({ path }) => path)).toEqual([[0, 2], [2, 3, 5]]);
    expect(walk?.layers.map(({ start, end }) => [start, end])).toEqual([[0, 2], [2, 5]]);
  });

  it("leads through nodes it had compared on a layer above, though the bottom layer does not mention them again", () => {
    // Above, 0 looks at 1 and 2 and goes on to 2. Below, 2 links only to 1, that to 0, and that to the goal, 3.
    const walk = walkOf(graphOf([[1, 3], [0], [1], [0]], [[[0, 1], [0, 2], [1, 0], [2, 0]]]), [
      { type: "layer", level: 1, entered: 0, left: 2, visited: [0, 1, 2] },
      { type: "layer", level: 0, entered: 2, left: 3, visited: [3] },
    ]);
    expect(walk?.from).toEqual([-1, 0, 0, 0]);
    expect(walk?.layers.map(({ path }) => path)).toEqual([[0, 2], [2, 1, 0, 3]]);
  });

  it("does not lead through a node that was compared on a layer above but cannot have been met again", () => {
    // Below, 2 links to 4 and 5, just those that come after 3. But the search went on from 1, and no link leads to 2.
    const walk = walkOf(graphOf([[1], [3], [4, 5], [4], [5], [4]], [[[0, 1], [0, 2], [1, 0], [2, 0]]]), [
      { type: "layer", level: 1, entered: 0, left: 1, visited: [0, 1, 2] },
      { type: "layer", level: 0, entered: 1, left: 5, visited: [3, 4, 5] },
    ]);
    expect(walk?.from).toEqual([-1, 0, 0, 1, 3, 4]);
    expect(walk?.layers.map(({ path }) => path)).toEqual([[0, 1], [1, 3, 4, 5]]);
  });

  it("comes from no node that was compared only later", () => {
    // Below, 1 leads to 0, met again, which adds 3. Then 2, met again too, adds 4, and 4 links back to 3 and to nothing else that is new.
    const walk = walkOf(graphOf([[1, 2, 3], [0], [0, 4], [0, 2], [3, 2]], [[[0, 1], [0, 2], [1, 0], [2, 0]]]), [
      { type: "layer", level: 1, entered: 0, left: 1, visited: [0, 1, 2] },
      { type: "layer", level: 0, entered: 1, left: 4, visited: [3, 4] },
    ]);
    expect(walk?.from).toEqual([-1, 0, 0, 0, 2]);
  });

  it("does not lead through a node that was compared only later", () => {
    // Below, 1 adds 4 and leads over 2 to 3, both met again, which adds 5. Only then does 4 add 6, from where a link leads to 3 as well.
    const above: Array<[number, number]> = [[0, 1], [0, 2], [0, 3], [1, 0], [2, 0], [3, 0]];
    const walk = walkOf(graphOf([[], [4, 2], [1, 3], [2, 5], [1, 6], [3], [4, 3]], [above]), [
      { type: "layer", level: 1, entered: 0, left: 1, visited: [0, 1, 2, 3] },
      { type: "layer", level: 0, entered: 1, left: 5, visited: [4, 5, 6] },
    ]);
    expect(walk?.from).toEqual([-1, 0, 0, 0, 1, 3, 4]);
    expect(walk?.layers[1].path).toEqual([1, 2, 3, 5]);
  });

  it("comes from the node all of whose new neighbours were compared next, not from one with more of them of which some were left out", () => {
    // The search looks at 1, 2 and 3 from 0, then goes to 1, which adds 4, and to 3, which adds 5. It never goes to 2, or 6 would be there.
    const walk = walkOf(graphOf([[1, 2, 3], [4], [4, 5, 6], [5], [1], [3], [2]]), [{ type: "layer", level: 0, entered: 0, left: 5, visited: [0, 1, 2, 3, 4, 5] }]);
    expect(walk?.from).toEqual([-1, 0, 0, 0, 1, 3]);
  });

  it("holds for whole searches through a larger graph: every step of the way is a link, and nearly always the one that was followed", () => {
    const [count, M] = [200, 5];
    const next = rng(3);
    const places = Array.from({ length: count }, () => [next(), next()]);
    const apart = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    /** Links from each of these nodes to the nearest few of them, and to some far away, so that all hang together. */
    const linked = (nodes: number[], most: number) => nodes.map((node) => nodes.filter((other) => other !== node)
      .map((other) => ({ other, far: apart(places[node], places[other]) })).sort((a, b) => a.far - b.far)
      .filter((_, rank) => rank < most - 3 || rank % 41 === 0).slice(0, most).map(({ other }) => other));
    const everyone = places.map((_, node) => node);
    const upper = [6, 36].map((every) => everyone.filter((node) => node % every === 0));
    const graph = graphOf(linked(everyone, 2 * M), upper.map((nodes) => linked(nodes, M).flatMap((others, i) => others.map((other): [number, number] => [nodes[i], other]))), M);
    let [right, steps, metAgain] = [0, 0, 0];
    const wrong: string[] = [];
    for (let q = 0; q < 30; q++) {
      const question = [next(), next()];
      const done = search(graph, (node) => apart(question, places[node]), 12);
      const walk = walkOf(graph, done.steps);
      if (!walk) throw new Error("no way found");
      expect(walk.from[0]).toBe(-1);
      for (const { level, entered, left, start, end, path } of walk.layers) {
        const follow = (from: number, to: number) => { if (!neighbours(graph, level, from).includes(to)) wrong.push(`${from} to ${to} is no link`); };
        for (let step = Math.max(start, 1); step < end; step++) {
          const from = walk.from[step];
          if (!walk.nodes.slice(0, step).includes(from)) wrong.push(`${from} was not compared before ${walk.nodes[step]}`);
          follow(from, walk.nodes[step]);
          steps++;
          if (from === done.cameFrom[step]) right++;
          if (done.cameFrom[step] !== entered && walk.nodes.indexOf(done.cameFrom[step]) < start) metAgain++;
        }
        expect([path[0], path[path.length - 1]]).toEqual([entered, left]);
        for (let i = 1; i < path.length; i++) follow(path[i - 1], path[i]);
      }
    }
    expect(wrong).toEqual([]);
    expect(right / steps).toBeGreaterThan(0.97);
    expect(metAgain).toBeGreaterThan(20); // steps from a node that was compared on a layer above and is not mentioned again
  });

  it("does not get stuck on a list that names a node twice", () => {
    const walk = walkOf(graphOf([[1], [0]]), [{ type: "layer", level: 0, entered: 0, left: 1, visited: [0, 1, 1] }]);
    expect(walk?.layers[0].path).toEqual([0, 1]);
  });

  it("draws no link that the graph does not have", () => {
    const graph = graphOf([[1], [0], [3], [2]]);
    const walk = walkOf(graph, [{ type: "layer", level: 0, entered: 0, left: 3, visited: [1, 3] }]);
    expect(walk?.from).toEqual([0, -1]);
    // Where nobody knows how it came to 3, that is said, and not drawn as a way.
    expect(walk?.layers).toMatchObject([{ path: [3], gap: [0, 3] }]);
  });

  it("has a gap only up to the first node that is known to have led on", () => {
    const walk = walkOf(graphOf([[1], [0], [3], [2]]), [{ type: "layer", level: 0, entered: 0, left: 2, visited: [1, 3, 2] }]);
    expect(walk?.layers).toMatchObject([{ path: [3, 2], gap: [0, 3] }]);
    const known = walkOf(graphOf([[1], [0]]), [{ type: "layer", level: 0, entered: 0, left: 1, visited: [1] }]);
    expect(known?.layers).toMatchObject([{ path: [0, 1], gap: null }]);
  });
});

describe("a graph that is not whole", () => {
  const whole = graphOf([[1], [0]], [[[0, 1], [1, 0]]]);

  it("is told from one that is", () => {
    expect(brokenPart(whole)).toBeNull();
    expect(brokenPart({ ...whole, upper: [] })).toBe("a layer above the bottom one");
    expect(brokenPart({ ...whole, links0: whole.links0.slice(1) })).toBe("the links of its bottom layer");
    expect(brokenPart({ ...whole, entry: -1 })).toBe("the place where a search starts");
    expect(brokenPart({ ...whole, upper: [Int32Array.from([0, 7])] })).toBe("a passage that a link leads to");
  });
});
