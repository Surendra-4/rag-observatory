import { describe, expect, it } from "vitest";
import { SAME_MS } from "@/components/charts/trade";
import { post } from "@/content/findings/which-index";
import { problemsIn } from "@/lib/findings/check";
import { plainText } from "@/lib/findings/text";
import type { Block, Text } from "@/lib/findings/types";
import { OWN_WORDS } from "@/lib/learn/parts";

const { results, sections } = post;
const blocks = sections.flatMap((section) => section.blocks);

const textsOf = (block: Block): Text[] => {
  switch (block.type) {
    case "p": return [block.text];
    case "list": return [...block.items];
    case "note": return [block.title, block.text];
    case "try": return [block.text, block.label];
    default: return block.caption ? [block.caption] : [];
  }
};
const texts = [post.title, post.answer, ...sections.map(({ title }) => title), ...blocks.flatMap(textsOf)];
const quoted = texts.flatMap((text) => [...text.matchAll(/\{([^{}:]+)(?::[^{}]*)?\}/g)].map(([, name]) => name));

describe("the post on which index to build", () => {
  it("quotes only numbers and words that were measured", () => {
    expect(quoted.length).toBeGreaterThan(0);
    expect(quoted.filter((name) => !Object.hasOwn(results.facts, name))).toEqual([]);
  });

  it("shows only charts and tables that were made", () => {
    const missing = blocks.flatMap((block) => {
      if (block.type === "sweep" && !Object.hasOwn(results.sweeps, block.of)) return [block.of];
      if (block.type === "bars" && !Object.hasOwn(results.bars, block.of)) return [block.of];
      if (block.type === "table" && !Object.hasOwn(results.tables, block.of)) return [block.of];
      return [];
    });
    expect(missing).toEqual([]);
  });
});

/** Times differ from run to run. Where a sentence says in words what they come to, the results have to bear it out. */
describe("what it says in words", () => {
  const { facts, sweeps, tables } = results;
  const number = (name: string): number => Number(facts[name]);
  const line = (sweep: string, name: string) => sweeps[sweep].series.find((one) => one.name === name)?.points ?? [];

  /** The kinds from the fastest, over the most passages, of those that find enough. */
  const fastest = tables.all.rows.filter((row) => typeof row.enough === "number").sort((a, b) => Number(a.enough) - Number(b.enough));

  it("keeps to the rules for a post, and its answer to the room it has", () => {
    expect(problemsIn(post)).toEqual([]);
    expect(plainText(post.answer, facts).length).toBeLessThanOrEqual(340);
  });

  it("recommends what was the fastest: from a few thousand passages up, at every size", () => {
    expect([facts.best, facts.best_term]).toEqual(["Graph + compressed", "HNSW-PQ"]);
    expect(post.answer).toContain("a graph over compressed vectors (HNSW-PQ)");
    for (const row of tables.sizes.rows.filter(({ passages }) => Number(passages) >= number("few"))) expect(row.best, `${row.passages}`).toBe(facts.best);
    expect(number("best_times")).toBeGreaterThan(number("graph_times"));
  });

  it("the plain graph is second, takes about twice as long, is built sooner and adds less memory", () => {
    expect(fastest.slice(0, 2).map((row) => row.index)).toEqual(["Graph + compressed (HNSW-PQ)", "Graph (HNSW)"]);
    expect(number("graph_ms") / number("best_ms")).toBeGreaterThan(1.7);
    expect(number("graph_ms") / number("best_ms")).toBeLessThan(2.4);
    expect(number("graph_build")).toBeLessThan(number("best_build"));
    expect(number("graph_bytes")).toBeLessThan(number("best_bytes"));
  });

  it("no time was taken in a crowd", () => {
    expect(texts.join("\n")).toContain("I took all {times:count} times while at most {quiet:share} of its processors were busy.");
    expect([number("crowded"), tables.crowded]).toEqual([0, undefined]);
  });

  it("the exact scan is fast enough for a few thousand passages, and bearable for all of them", () => {
    expect(number("few_ms")).toBeLessThan(number("slow_ms"));
    expect(number("passes_slow")).toBeGreaterThan(number("few"));
    expect(number("most_ms")).toBeLessThan(200);
  });

  it("the two graphs are ahead of the others in the chart, the further the more passages there are", () => {
    const last = sweeps.sizes.series.map(({ name, points }) => ({ name, ms: points[points.length - 1].y }));
    expect(last.sort((a, b) => a.ms - b.ms).slice(0, 2).map(({ name }) => name)).toEqual(["Graph + compressed", "Graph"]);
    expect(number("graph_compared")).toBeLessThan(number("most") / 20);

    const [scan, graph] = [line("sizes", "Exact scan"), line("sizes", "Graph")];
    const ahead = graph.map(({ y }, i) => scan[i].y / y);
    expect(ahead[ahead.length - 1]).toBeGreaterThan(2 * ahead[3]);
    expect(ahead[3]).toBeGreaterThan(2 * ahead[0]);
  });

  it("Clusters gains little, and Rounded nothing", () => {
    expect(number("clusters_times")).toBeLessThan(5);
    expect(number("clusters_times")).toBeGreaterThan(1.5);
    expect(number("rounded_times")).toBeLessThan(1.15);
  });

  it("Signatures and Compressed are several times as fast as the exact scan", () => {
    expect(number("signatures_times")).toBeGreaterThan(3);
    expect(number("codes_times")).toBeGreaterThan(3);
  });

  it("Compressed takes about the same time whatever it finds, and Clusters does not", () => {
    const spread = (name: string) => Math.max(...line("curve", name).map(({ x }) => x)) / Math.min(...line("curve", name).map(({ x }) => x));
    expect(spread("Compressed")).toBeLessThan(1.5);
    expect(spread("Clusters")).toBeGreaterThan(5);
  });

  it("the graph takes long to build and little memory, and Signatures is built at once", () => {
    expect(number("graph_build")).toBeGreaterThan(20 * number("signatures_build"));
    expect(number("graph_bytes")).toBeLessThan(number("vectors_bytes") / 5);
  });

  it("Clusters finds less with typed questions than with passages in their place", () => {
    expect(number("asked_passages") - number("asked_typed")).toBeGreaterThan(0.05);
  });

  it("every index found enough once its setting was turned up, and with the suggested one fewer than half", () => {
    expect(texts.join("\n")).toContain("turned up the setting that each of them searches by until it found {enough:share}");
    expect(tables.all.rows).toHaveLength(number("kinds"));
    expect(tables.all.rows.filter((row) => typeof row.enough !== "number")).toEqual([]);
    expect(number("kinds_enough")).toBe(tables.all.rows.filter((row) => row.index !== "Exact scan (Flat)" && Number(row.found) >= number("enough")).length);
    expect(number("kinds_enough")).toBeLessThan(number("kinds") / 2);
  });

  it("Trees adds by far the most memory, and is about as fast as Clusters", () => {
    expect(texts.join("\n")).toContain("Trees adds by far the most, and is about as fast as Clusters.");
    const [trees, clusters] = ["Trees (Annoy)", "Clusters (IVF)"].map((name) => tables.all.rows.find((row) => row.index === name));
    for (const row of tables.all.rows.filter((row) => row !== trees)) expect(Number(trees?.bytes), String(row.index)).toBeGreaterThan(2 * Number(row.bytes));
    expect(Math.abs(Number(trees?.enough) / Number(clusters?.enough) - 1)).toBeLessThan(0.15);
  });

  it("tells nobody to build the exact scan, which is always there", () => {
    expect(texts.join("\n")).toContain("build two or three kinds. The exact scan is always there.");
    expect(texts.join("\n")).not.toMatch(/build the exact scan/i);
    expect(OWN_WORDS.exactScan).toContain("It is always there, so there is nothing to build.");
  });

  it("calls times equal that are less than a tenth of a millisecond apart, so the smallest library needs no index", () => {
    expect(texts.join("\n")).toContain("less than a tenth of a millisecond apart");
    expect(SAME_MS).toBe(0.1);
    expect(tables.sizes.rows[0].best).toBe("Exact scan");
  });
});
