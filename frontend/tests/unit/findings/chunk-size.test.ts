import { describe, expect, it } from "vitest";
import { post } from "@/content/findings/chunk-size";
import { problemsIn } from "@/lib/findings/check";
import { plainText } from "@/lib/findings/text";
import type { Block, Text } from "@/lib/findings/types";

const { facts, sweeps, tables } = post.results;

function textsOf(block: Block): readonly Text[] {
  switch (block.type) {
    case "p": return [block.text];
    case "list": return block.items;
    case "note": return [block.title, block.text];
    case "try": return [block.text, block.label];
    default: return block.caption ? [block.caption] : [];
  }
}

const texts = [post.title, post.answer, ...post.sections.flatMap(({ blocks }) => blocks.flatMap(textsOf))];

function fact(name: string): number {
  const value = facts[name];
  if (typeof value !== "number") throw new Error(`The results have no number “${name}”.`);
  return value;
}

/** A comparison is clear if its interval leaves out zero. */
const better = (name: string): boolean => fact(`${name}_low`) > 0;
const worse = (name: string): boolean => fact(`${name}_high`) < 0;
const unclear = (name: string): boolean => !better(name) && !worse(name);

const SETS = ["wikipedia", "papers"] as const;
const LENGTHS = [1500, 3000, 6000, 12000];
const MEASURES = ["recall_at_5", "in_3000_chars"] as const;

const sizesOf = (set: string): number[] => sweeps[`${set}_in_a_prompt`].series[0].points.map(({ x }) => x);
/** Whether something holds on both sets for passages of some sizes, against the usual size, in prompts of some lengths. */
const inPrompts = (lengths: readonly number[], sizes: (size: number) => boolean, holds: (comparison: string) => boolean): boolean =>
  SETS.every((set) => lengths.every((length) => sizesOf(set).filter((size) => size !== fact("default_size") && sizes(size)).every((size) => holds(`${set}_in_${length}_chars_size_${size}_vs_default`))));
const rises = (values: readonly number[]): boolean => values.every((value, i) => i === 0 || value > values[i - 1]);
const overlap = (characters: number, measure: (typeof MEASURES)[number]): string => `wikipedia_size_500_overlap_${characters}_${measure}_vs_default_overlap`;
/** How many passages an overlap makes, for each one that the usual overlap makes. */
const timesThePassages = (characters: number): number => fact(`wikipedia_size_500_overlap_${characters}_passages`) / fact("wikipedia_size_500_overlap_50_passages");
const perPassage =(set: string, size: number): number => fact(`${set}_mean_chars_size_${size}`);

describe("the post on passage size", () => {
  it("keeps the rules for a post", () => {
    expect(problemsIn(post)).toEqual([]);
  });

  it("answers in a few lines", () => {
    expect(plainText(post.answer, facts).length).toBeLessThanOrEqual(320);
  });

  it("means by its sizes and lengths what the facts are named after", () => {
    expect([fact("smallest_size"), fact("default_size"), fact("largest_size"), fact("default_overlap")]).toEqual([200, 500, 3000, 50]);
    for (const length of LENGTHS) expect(fact(`prompt_of_${length}`)).toBe(length);
  });

  it("shows the overlaps that it writes about", () => {
    expect(tables.wikipedia_overlap.rows.map((row) => [row.size, row.overlap])).toEqual([[500, 0], [500, 50], [500, 125], [500, 250]]);
  });
});

/** What the post says in words, where no number is quoted that could be checked: each with what has to hold for it to be true. */
describe("what the post on passage size says without a number", () => {
  it.each([
    ["About {default_size:chars}, if you hold the length of the prompt fixed", worse("papers_in_3000_chars_size_3000_vs_default")],
    ["If you send five passages of any length, large ones win", better("papers_recall_at_5_size_3000_vs_default")],
    ["The larger the passages, the more often one of them holds the answer", sweeps.papers_at_5.series.every(({ points }) => rises(points.map(({ y }) => y)))],
    ["more than six times as much text", perPassage("papers", 3000) > 6 * perPassage("papers", 500)],
    ["more than half of an average paper", 5 * perPassage("papers", 3000) > fact("papers_characters") / fact("papers_files") / 2],
    ["a tiny part of what is searched", 5 * perPassage("wikipedia", 3000) < fact("wikipedia_characters") / 100],
    ["the same step made no clear difference", unclear("wikipedia_recall_at_5_size_3000_vs_default")],
    ["in prompts of four lengths", sweeps.papers_in_a_prompt.series.length === 4],
    ["every line falls", sweeps.papers_in_a_prompt.series.every(({ points }) => rises(points.filter(({ x }) => x >= fact("default_size")).map(({ y }) => -y)))],
    ["the order reverses. On Wikipedia too", inPrompts([3000], (size) => size === 3000, worse)],
    ["From two thousand characters up, passages did clearly worse than the usual ones on both sets, at every length of prompt I tried", inPrompts(LENGTHS, (size) => size >= 2000, worse)],
    ["In a short one of {prompt_of_1500:chars}, smaller was better on Wikipedia", better("wikipedia_in_1500_chars_merged_best_vs_default") && fact("wikipedia_in_1500_chars_merged_best_size") < fact("default_size")],
    ["On papers there was no clear difference", unclear("papers_in_1500_chars_size_200_vs_default")],
    ["At {prompt_of_3000:chars}, smaller sizes came within a point of the usual one", inPrompts([3000], (size) => size < 500, (comparison) => Math.abs(fact(`${comparison}_points`)) < 1)],
    ["the smallest did worse on both sets", inPrompts([12000], (size) => size === 200, worse)],
    ["Leaving out the usual {default_overlap:count} made no clear difference", MEASURES.every((measure) => unclear(overlap(0, measure)))],
    ["Repeating a quarter of each passage gained", MEASURES.every((measure) => better(overlap(125, measure)))],
    ["Repeating half gained", better(overlap(250, "recall_at_5"))],
    ["nothing clear in the prompt", unclear(overlap(250, "in_3000_chars"))],
    ["nearly twice as many passages", timesThePassages(250) > 1.7 && timesThePassages(250) < 2],
    ["A quarter of the passage gained less than a point", MEASURES.every((measure) => fact(`${overlap(125, measure)}_points`) < 1)],
    ["about a fifth more passages", Math.abs(timesThePassages(125) - 1.2) < 0.04],
    ["Up to a thousand characters, the model reads nearly everything", SETS.every((set) => sizesOf(set).filter((size) => size <= 1000).every((size) => fact(`${set}_read_by_model_size_${size}`) > 0.98))],
    ["it reads less than half", SETS.every((set) => fact(`${set}_read_by_model_size_3000`) < 0.5)],
    ["meaning search fell from", fact("wikipedia_recall_at_5_meaning_size_3000") < fact("wikipedia_recall_at_5_meaning_size_500")],
    ["and rose from", fact("wikipedia_recall_at_5_words_best_size") === 3000 && better("wikipedia_recall_at_5_words_best_vs_default")],
    ["On papers meaning search still gained", fact("papers_recall_at_5_meaning_best_size") === 3000 && better("papers_recall_at_5_meaning_best_vs_default")],
    ["no other size was as much as a point better on either set", inPrompts([3000, 6000, 12000], () => true, (comparison) => fact(`${comparison}_points`) < 1)],
    ["try {smallest_size:count} to {wikipedia_in_1500_chars_merged_best_size:chars}", fact("wikipedia_in_1500_chars_merged_best_size") > fact("smallest_size")],
    ["That clearly helped on Wikipedia, but not clearly on papers", [200, 300].every((size) => better(`wikipedia_in_1500_chars_size_${size}_vs_default`)) && unclear("papers_in_1500_chars_size_200_vs_default")],
  ])("“%s” is what was measured", (words, holds) => {
    expect(texts.join("\n")).toContain(words);
    expect(holds).toBe(true);
  });
});
