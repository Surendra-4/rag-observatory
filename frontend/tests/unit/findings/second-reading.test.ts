import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { post } from "@/content/findings/second-reading";
import { problemsIn } from "@/lib/findings/check";
import type { Block, Text } from "@/lib/findings/types";
import { DEFAULTS } from "@/lib/learn/defaults";
import { GLOSSARY } from "@/lib/learn/glossary";
import { NOT_RUN } from "@/lib/learn/steps";

const { facts, sweeps, tables } = post.results;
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
const SETS = ["wikipedia", "papers", "claims"] as const;

const fact = (name: string): number => {
  const value = facts[name];
  if (typeof value !== "number") throw new Error(`The results have no number called “${name}”.`);
  return value;
};
/** How far one setting is above another, in points, with its interval. */
const gap = (name: string) => ({ points: fact(`${name}_points`), low: fact(`${name}_low`), high: fact(`${name}_high`) });
const inEvery = (holds: (set: (typeof SETS)[number]) => boolean): boolean => SETS.every(holds);
const unclear = ({ low, high }: { low: number; high: number }): boolean => low <= 0 && high >= 0;

describe("the post on a second reading", () => {
  it("keeps to the rules for a post", () => {
    expect(problemsIn(post)).toEqual([]);
  });

  it("draws and lists what its facts say", () => {
    for (const [chart, measure] of [["gain_for_time_at_3", "recall_at_3"], ["gain_for_time_at_1", "recall_at_1"]] as const) {
      const measured = SETS.map((set) => [[0, 0], ...[10, 20].map((read) => [fact(`reading_${read}_ms`), gap(`${set}_${measure}_reading_${read}_vs_off`).points])]);
      expect(sweeps[chart].series.map(({ points }) => points.map(({ x, y }) => [x, y]))).toEqual(measured);
    }
    expect(tables.time.rows.map(({ median, slow }) => [median, slow])).toEqual(["search", "reading_10", "reading_20"].map((what) => [fact(`${what}_ms`), fact(`${what}_slow_ms`)]));
  });
});

describe("what the post says a reader will see", () => {
  const server = (file: string) => readFileSync(path.resolve(__dirname, "../../../../src/api", file), "utf8");

  it("promises the time of the step only to whoever is told it: the admin of a server, and everyone at an open copy of their own", () => {
    expect(texts.join("\n")).toContain("If you run the server yourself, it also shows how long that took.");
    expect(texts.join("\n")).not.toMatch(/time it took|your server/);
    expect(server("routes/ask.py")).toContain("precise = can_administer(user)");
    expect(server("routes/ask.py")).toContain("steps.to_dict(timings=precise)");
    expect(server("dependencies.py")).toMatch(/def can_administer\([^]*?if not get_settings\(\)\.auth\.required:\n\s+return True/);
  });

  it("knows that a server can lack the step, and that its line then says why", () => {
    expect(texts.join("\n")).toContain("If that step did not run, its line says why. Where it is only switched off, the admin can turn it on");
    expect([NOT_RUN.switched_off, NOT_RUN.not_installed].every(Boolean)).toBe(true);
  });
});

/** What the post says in words, where no number is quoted that could be checked: each with what has to hold for it to be true. */
describe("what the post says without a number", () => {
  const { search, cut } = DEFAULTS;

  it.each([
    // What was tested
    ["if it is turned on", !search.second_reading.on],
    ["questions of each of three sets of texts", inEvery((set) => fact(`${set}_questions`) === fact("wikipedia_questions"))],
    ["none, the best {candidates:count} or the best {most_read:count}", fact("candidates") === 10 && search.passages_fetched === 10 && fact("most_read") === 20],
    ["The other settings are the ones this site starts with", fact("default_size") === cut.chunk_size && fact("default_overlap") === cut.overlap && fact("merge_constant") === search.merge_constant],
    ["in the first three, which is how many go to the chat model by default", fact("passages_sent_by_default") === 3 && search.passages_sent === 3],
    ["Without a second reading that changed little: the first three on papers went from", Math.abs(fact("papers_recall_at_3_merged_20") - fact("papers_recall_at_3_off")) < 0.02],
    // What came out
    ["The first ten bring most of the gain", inEvery((set) => gap(`${set}_recall_at_3_reading_10_vs_off`).points > gap(`${set}_recall_at_3_reading_20_vs_off`).points / 2)],
    ["All three gains are clear", inEvery((set) => gap(`${set}_recall_at_3_reading_10_vs_off`).low > 0)],
    ["Wikipedia gained the most, and papers nothing clear", inEvery((set) => gap(`${set}_recall_at_1_reading_10_vs_off`).points <= gap("wikipedia_recall_at_1_reading_10_vs_off").points)],
    ["On Wikipedia the share rose from", gap("wikipedia_recall_at_1_reading_10_vs_off").low > 0 && gap("claims_recall_at_1_reading_10_vs_off").low > 0],
    ["which is no clear difference", unclear(gap("papers_recall_at_1_reading_10_vs_off"))],
    ["Twenty added little", inEvery((set) => gap(`${set}_recall_at_3_reading_20_vs_reading_10`).points < gap(`${set}_recall_at_3_reading_10_vs_off`).points / 2)],
    ["points more than ten on Wikipedia, and even that may be close to nothing", gap("wikipedia_recall_at_3_reading_20_vs_reading_10").points > 0 && gap("wikipedia_recall_at_3_reading_20_vs_reading_10").low < 1],
    ["On papers and abstracts there was no clear difference", (["papers", "claims"] as const).every((set) => unclear(gap(`${set}_recall_at_3_reading_20_vs_reading_10`)))],
    ["and in first place there was none on any set", inEvery((set) => unclear(gap(`${set}_recall_at_1_reading_20_vs_reading_10`)))],
    ["A second reading also makes mistakes", inEvery((set) => fact(`${set}_pushed_down_at_3_reading_10`) > 0)],
    ["On Wikipedia far fewer were lost", (["papers", "claims"] as const).every((set) => fact("wikipedia_pushed_down_at_3_reading_10") < fact(`${set}_pushed_down_at_3_reading_10`) / 2)],
    // What it costs
    ["Twenty is twice the reading", inEvery((set) => Math.abs(fact(`${set}_chars_read_20`) / fact(`${set}_chars_read_10`) - 2) < 0.1)],
    ["and took more than half as long again", fact("reading_20_ms") > 1.5 * fact("reading_10_ms") && fact("reading_20_ms") < 1.8 * fact("reading_10_ms")],
    ["Twenty took longer", fact("reading_20_ms") > fact("reading_10_ms")],
    ["on one server without a graphics card", post.results.made.machine.includes("no graphics card")],
    // What it means
    ["Still, the first three held one for only", 100 * (fact("papers_among_20_read") - fact("papers_among_10_read")) > 3 * gap("papers_recall_at_3_reading_20_vs_reading_10").points],
    // What I would do
    ["That gained between", inEvery((set) => {
      const { points } = gap(`${set}_recall_at_3_reading_10_vs_off`);
      return points >= gap("claims_recall_at_3_reading_10_vs_off").points && points <= gap("papers_recall_at_3_reading_10_vs_off").points;
    })],
    ["The extra time bought no clear gain on two of the three sets", SETS.filter((set) => unclear(gap(`${set}_recall_at_3_reading_20_vs_reading_10`))).length === 2],
    ["ten read again are the same ten in another order", inEvery((set) => fact(`${set}_recall_at_10_reading_10`) === fact(`${set}_recall_at_10_off`))],
    ["With twenty read, the share with a right one in the first ten rose by", (["wikipedia", "papers"] as const).every((set) => gap(`${set}_recall_at_10_reading_20_vs_reading_10`).low > 0)],
    ["On abstracts there was no clear difference", unclear(gap("claims_recall_at_10_reading_20_vs_reading_10"))],
    ["A better order is no reason to send fewer passages", fact("papers_recall_at_1_reading_10") < fact("papers_recall_at_3_off") - 0.1],
    // Where to try it
    ["*Second reading*", GLOSSARY.reranker.name === "Second reading"],
    ["*Shortlist*", GLOSSARY.candidates.name === "Shortlist"],
  ])("“%s” is so", (words, holds) => {
    expect(texts.join("\n")).toContain(words);
    expect(holds).toBe(true);
  });
});
