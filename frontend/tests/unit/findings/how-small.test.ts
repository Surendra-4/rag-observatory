import { describe, expect, it } from "vitest";
import { post } from "@/content/findings/how-small";
import type { Block, Text } from "@/lib/findings/types";

const { facts, sweeps, bars, tables } = post.results;
const blocks = post.sections.flatMap((section) => section.blocks);

function textsOf(block: Block): readonly Text[] {
  switch (block.type) {
    case "p": return [block.text];
    case "list": return block.items;
    case "note": return [block.title, block.text];
    case "try": return [block.text, block.label];
    default: return block.caption ? [block.caption] : [];
  }
}

const texts = [post.title, post.answer, ...blocks.flatMap(textsOf)];
/** What each block of a kind shows, by its name in the results. */
const shown = (type: "sweep" | "bars" | "table"): string[] => blocks.flatMap((block) => (block.type === type ? [block.of] : [])).sort();

describe("the post on how small a vector can get", () => {
  it("quotes only facts that its results have: a number with a unit, a word without one", () => {
    const quotes = texts.flatMap((text) => [...text.matchAll(/\{([^{}:]*)(:[^{}]*)?\}/g)]);
    expect(quotes.length).toBeGreaterThan(0);
    for (const [quote, name, unit] of quotes) {
      expect(Object.keys(facts), quote).toContain(name);
      expect(unit !== undefined, quote).toBe(typeof facts[name] === "number");
    }
  });

  it("shows the charts and tables that its results have, and leaves none of them out", () => {
    expect(shown("sweep")).toEqual(Object.keys(sweeps).sort());
    expect(shown("bars")).toEqual(Object.keys(bars).sort());
    expect(shown("table")).toEqual(Object.keys(tables).sort());
  });

  it("draws in its charts what its table says", () => {
    for (const [chart, column] of [["alone", "alone"], ["checked", "checked_most"]] as const) {
      const drawn = sweeps[chart].series.flatMap(({ name, points }) => points.map(({ x, y }) => `${name}, ${x} bytes: ${y}`));
      const measured = tables.sizes.rows.filter((row) => row.bytes !== facts.whole_bytes).map((row) => `${row.way}, ${row.bytes} bytes: ${row[column]}`);
      expect(drawn.sort()).toEqual(measured.sort());
    }
  });

  it("calls the smallest size that finds enough what is the smallest one in its table", () => {
    for (const [fact, column] of [["smallest_alone", "alone"], ["smallest_checked", "checked_most"]] as const) {
      const enough = tables.sizes.rows.filter((row) => Number(row[column]) >= Number(facts.enough));
      const bytes = Math.min(...enough.map((row) => Number(row.bytes)));
      expect(facts[`${fact}_bytes`]).toBe(bytes);
      const best = Math.max(...enough.filter((row) => row.bytes === bytes).map((row) => Number(row[column])));
      expect(facts[fact]).toBe(best);
    }
  });
});

/** What the post says in words, where no number is quoted that could be checked: each with what has to hold for it to be true. */
describe("what the post says without a number", () => {
  const fact = (name: string): number => Number(facts[name]);
  const waysOf = (...ways: string[]) => tables.sizes.rows.filter(({ way }) => ways.includes(String(way)));
  const codes = waysOf("Compressed", "Rotated + compressed");
  const lost = tables.libraries.rows.filter(({ checked }) => checked === "none").sort((a, b) => Number(b.bytes) - Number(a.bytes)).map(({ few, all }) => Number(few) - Number(all));

  it.each([
    ["less than a fifth of its size", fact("smallest_alone_bytes") < fact("whole_bytes") / 5],
    ["a quarter of the size", fact("rounded_8_bytes") === fact("whole_bytes") / 4],
    ["the nearest passage of all was never lost", fact("rounded_4_nearest") === 1],
    ["Codes of the same length always found more", waysOf("Signatures", "Fewer numbers").every((other) =>
      codes.filter(({ bytes }) => bytes === other.bytes).every((code) => ["alone", "checked_some", "checked_most"].every((column) => Number(code[column]) > Number(other[column]))))],
    ["The shorter a form, the more it lost on its own as the library grew", lost.every((share, i) => i === 0 || share > lost[i - 1])],
  ])("“%s” is what was measured", (words, holds) => {
    expect(texts.join("\n")).toContain(words);
    expect(holds).toBe(true);
  });
});
