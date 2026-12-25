import { describe, expect, it } from "vitest";
import { drawingOf } from "@/components/findings/sweep";
import { post } from "@/content/findings/how-many-passages";
import { COUNTS } from "@/lib/ask/AskContext";
import { DEFAULTS } from "@/lib/learn/defaults";
import { problemsIn } from "@/lib/findings/check";
import { plainText } from "@/lib/findings/text";
import type { Block, Text } from "@/lib/findings/types";
import { print } from "@/lib/findings/units";

const { facts, sweeps, tables, made } = post.results;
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
const fact = (name: string): number => {
  const value = facts[name];
  if (typeof value !== "number") throw new Error(`“${name}” is no number: ${value}`);
  return value;
};

const SETS = ["wikipedia", "papers"] as const;
type Name = (typeof SETS)[number];
const SIZES = [200, 500, 1000, 2000];
const answered = (set: Name, count: number, size = 500) => fact(`${set}_answered_with_${count}_size_${size}`);
const chars = (set: Name, count: number, size = 500) => fact(`${set}_chars_with_${count}_size_${size}`);
/** Whether the interval of a gain lies above 0. */
const gained = (set: Name, more: number, fewer: number, size = 500) => fact(`${set}_answered_with_${more}_vs_${fewer}_size_${size}_low`) > 0;

/** The points of one line by how much text is sent. */
const byLength = (size: number) => sweeps.papers_by_characters.series[SIZES.indexOf(size)].points;
/** What a line holds at a length between two of its points. */
function heldAt(size: number, length: number): number | null {
  const points = byLength(size);
  const next = points.findIndex(({ x }) => x >= length);
  if (next < 1) return null;
  const [from, to] = [points[next - 1], points[next]];
  return from.y + ((to.y - from.y) * (length - from.x)) / (to.x - from.x);
}
/** Whether a line lies below another wherever both were measured. */
const below = (size: number, other: number) => {
  const both = byLength(size).flatMap(({ x, y }) => { const held = heldAt(other, x); return held === null ? [] : [y < held]; });
  return both.length > 3 && both.every(Boolean);
};

describe("the post on how many passages to send", () => {
  it("starts its charts on the size and the number that the site starts with, which its sentences are about", () => {
    const [first, papers, length] = ["wikipedia_by_passages", "papers_by_passages", "papers_by_characters"].map((of) => drawingOf(sweeps[of]).first.words);
    expect(first).toBe(`Passages sent: 3 (by default). Passages of 500: ${print(answered("wikipedia", 3), "share")}`);
    expect(papers).toBe(`Passages sent: 3 (by default). Passages of 500: ${print(answered("papers", 3), "share")}`);
    expect(length).toMatch(/\(by default\)\. Passages of 500: /);
  });

  it("keeps to the rules for a post", () => {
    expect(problemsIn(post)).toEqual([]);
  });

  it("has an answer and a length that the page has room for", () => {
    expect(plainText(post.answer, facts).length).toBeLessThanOrEqual(320);
    const words = blocks.flatMap(textsOf).map((text) => plainText(text, facts)).join(" ").split(/\s+/).length;
    expect(words).toBeGreaterThanOrEqual(700);
    expect(words).toBeLessThanOrEqual(1000);
  });

  it("draws in its charts what its tables say", () => {
    for (const set of SETS) {
      for (const [i, size] of SIZES.entries()) {
        for (const row of tables[set].rows) {
          const at = Number(row.sent) - 1;
          expect(sweeps[`${set}_by_passages`].series[i].points[at]).toEqual({ x: row.sent, y: row[`answered_${size}`] });
          expect(sweeps[`${set}_by_characters`].series[i].points[at]).toEqual({ x: row[`chars_${size}`], y: row[`answered_${size}`] });
        }
      }
    }
  });
});

/** What the post says in words, where no number is quoted that could be checked: each with what has to hold for it to be true. */
describe("what the post says without a number", () => {
  const candidates = fact("candidates");
  const place = (n: number) => 1 / (fact("merge_constant") + n);
  const about = (value: number, wanted: number, within: number) => Math.abs(value / wanted - 1) <= within;

  it.each<[string, boolean]>([
    // What it takes for four questions in five, or nearly: on Wikipedia three passages, on papers more than ten.
    ["Three to five if people ask in the words of the file, and ten if they ask about something they have not read", answered("wikipedia", 3) > 0.8 && gained("wikipedia", 5, 3)
      && answered("papers", 5) < 0.6 && answered("papers", 10) > 0.65 && gained("papers", 10, 5) && SIZES.every((size) => answered("wikipedia", 3, size) > answered("papers", 3, size) + 0.1)],
    ["with its default settings", fact("default_size") === DEFAULTS.cut.chunk_size && fact("default_overlap") === DEFAULTS.cut.overlap
      && candidates === DEFAULTS.search.passages_fetched && fact("merge_constant") === DEFAULTS.search.merge_constant && fact("passages_sent_by_default") === DEFAULTS.search.passages_sent],
    ["one smaller and two larger sizes", sweeps.papers_by_passages.series.length === 4 && SIZES.filter((size) => size < fact("default_size")).length === 1],
    ["Most of the rise is over by the fifth passage", SIZES.every((size) =>
      answered("wikipedia", 5, size) - answered("wikipedia", 1, size) > 2 * (answered("wikipedia", 20, size) - answered("wikipedia", 5, size)))],
    ["Going on to ten added only", gained("wikipedia", 10, 5) && gained("wikipedia", 20, 10) && answered("wikipedia", 20) - answered("wikipedia", 5) < 0.1],
    ["Every line starts much lower than on Wikipedia, and climbs for longer", SIZES.every((size) => answered("papers", 1, size) < answered("wikipedia", 1, size) - 0.2
      && answered("papers", 20, size) - answered("papers", 5, size) > 2 * (answered("wikipedia", 20, size) - answered("wikipedia", 5, size)))],
    ["fewer than four in ten questions", answered("papers", 3) < 0.4 && answered("papers", 3) > 0.34],
    ["nearly double that", answered("papers", 10) / answered("papers", 3) > 1.75 && answered("papers", 10) / answered("papers", 3) < 2],
    ["Going on to twenty added another", gained("papers", 20, 10)],
    ["for four questions in five", SETS.every((set) => {
      const enough = fact(`${set}_passages_for_80_percent_size_500`);
      return answered(set, enough) >= 0.8 && answered(set, enough - 1) < 0.8;
    })],
    ["each further one added about as much", [3, 10, 20].every((count) => about(chars("papers", count) / count, chars("papers", 1), 0.05))],
    ["For the same length of prompt, the two larger sizes held fewer answers than passages of {default_size:chars}", below(1000, 500) && below(2000, 500)],
    ["Larger passages need a smaller number and a longer prompt", [1000, 2000].every((size) => {
      const asMany = tables.papers.rows.find((row) => Number(row.answered_500) >= answered("papers", 3, size));
      return asMany !== undefined && Number(asMany.sent) > 3 && Number(asMany.chars_500) < chars("papers", 3, size);
    })],
    ["Thirteen passages of {default_size:chars} are about as much text", about(chars("papers", 13), chars("papers", 3, 2000), 0.06) && answered("papers", 13) > answered("papers", 3, 2000)],
    ["is often not the list you get by asking for fewer", SETS.every((set) => fact(`${set}_first_five_change_when_20_are_asked_size_500`) > 0.5)],
    ["fifteenth on both lists then comes before one that is first on only one of them", fact("most_passages") === 20 && 2 * place(15) > place(1)],
    ["The search had little left to choose", chars("papers", 10, 2000) > 0.65 * fact("papers_chars_in_a_file")],
    ["three passages, or five if the prompt has room", answered("wikipedia", 3) > 0.8 && gained("wikipedia", 5, 3)],
    ["Ask on this site goes up to eight", Math.max(...COUNTS.answer) === 8],
    ["once with five passages and once with twenty", COUNTS.passages.includes(5) && COUNTS.passages.includes(20)],
    ["to 3 and then to 8", COUNTS.answer.includes(3) && COUNTS.answer.includes(8)],
    ["was off, as it is by default", made.settings["second reading"] === "off" && !DEFAULTS.search.second_reading.on],
    ["with one embedding model", Object.keys(made.models).join() === "embedding"],
  ])("“%s” is what was measured", (words, holds) => {
    expect(texts.join("\n").replace(/\[([^\]]+)\]\([\w-]+\)/g, "$1")).toContain(words); // without the ways to the glossary
    expect(holds).toBe(true);
  });
});
