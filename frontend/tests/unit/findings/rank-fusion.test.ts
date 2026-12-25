import { describe, expect, it } from "vitest";
import { post } from "@/content/findings/rank-fusion";
import { print } from "@/lib/findings/units";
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

const SETS = ["wikipedia", "papers", "claims"] as const;
type SetName = (typeof SETS)[number];
const OTHERS = ["papers", "claims"] as const;
const MEASURES = ["recall_at_1", "recall_at_3", "recall_at_5", "recall_at_10", "mrr"] as const;

function fact(name: string): number {
  const value = facts[name];
  if (typeof value !== "number") throw new Error(`“${name}” is no number in the results`);
  return value;
}

/** The ends of the interval of a difference. It is clear if 0 is not between them. */
const low = (gap: string): number => fact(`${gap}_low`);
const high = (gap: string): number => fact(`${gap}_high`);
const ahead = (gap: string): boolean => low(gap) > 0;
const behind = (gap: string): boolean => high(gap) < 0;
const unclear = (gap: string): boolean => !ahead(gap) && !behind(gap);

const found = (set: SetName, k: number, search: "words" | "meaning" | "merged"): number => fact(`${set}_recall_at_${k}_${search}`);

describe("the post on rank fusion", () => {
  it("shows in its bars and its table what its sentences quote", () => {
    const names = { "Word search": "words", "Meaning search": "meaning", Merged: "merged", "In turns": "turns" } as const;
    const sets = { "Wikipedia articles": "wikipedia", "Research papers": "papers", "Research abstracts": "claims" } as const;
    const [chart] = blocks.flatMap((block) => (block.type === "sets" ? [block.of] : []));
    expect(chart.map(({ name }) => name)).toEqual(Object.keys(sets));
    for (const { bars: of, name: set } of chart) {
      for (const { name, value } of bars[of].bars) expect(value, `${set}, ${name}`).toBe(fact(`${sets[set as keyof typeof sets]}_recall_at_3_${names[name as keyof typeof names]}`));
    }
    expect(tables.all.rows).toHaveLength(12);
    for (const row of tables.all.rows) {
      const [set, search] = [sets[row.data as keyof typeof sets], names[row.search as keyof typeof names]];
      for (const measure of MEASURES) expect(row[measure], `${set}, ${search}, ${measure}`).toBe(fact(`${set}_${measure}_${search}`));
    }
  });
});

/** What the post says in words, where no number is quoted that could be checked: each with what has to hold for it to be true. */
describe("what the post says without a number", () => {
  const rare = Object.fromEntries(sweeps.wikipedia_rare_words_at_3.series.map(({ name, points }) => [name, (x: number) => points.find((point) => point.x === x)?.y ?? NaN]));
  /** How far the share still moves above the constant from which it hardly does with the usual number of passages. */
  const moves = (candidates: string): number => {
    const line = sweeps.wikipedia_constant_at_3.series.find(({ name }) => name === `${fact(candidates)} from each search`);
    const shares = (line?.points ?? []).filter(({ x }) => x > fact("both_beats_first_from_constant_10_candidates")).map(({ y }) => y);
    return Math.max(...shares) - Math.min(...shares);
  };
  /** Of the questions for which only one search had the answer in its first three, the share for which the merge has it there. */
  const kept = (set: SetName): number => {
    const [words, meaning] = ["only_words", "only_meaning"].map((who) => ({ questions: fact(`${set}_${who}_at_3_questions`), share: fact(`${set}_${who}_at_3_in_the_merge`) }));
    return (words.questions * words.share + meaning.questions * meaning.share) / (words.questions + meaning.questions);
  };
  const halfWidth = (gap: string): number => (high(gap) - low(gap)) / 2;
  const lowest = `constant_${fact("smallest_constant")}_candidates_${fact("candidates")}`;
  const highest = `constant_${fact("largest_constant")}_candidates_${fact("candidates")}`;

  /** Every unit in the results, and the names of the facts: a time would show in one of them. */
  const units = [...Object.values(sweeps).flatMap(({ x, y }) => [x.unit, y.unit]), ...Object.values(bars).map(({ y }) => y.unit), ...Object.values(tables).flatMap(({ columns }) => columns.map(({ unit }) => unit))];
  const timed = units.some((unit) => unit === "ms" || unit === "s") || Object.keys(facts).some((name) => /(?:^|_)(?:ms|seconds|time)(?:_|$)/.test(name));

  it.each([
    // The answer.
    ["you cannot know beforehand which single search will do better", behind("wikipedia_recall_at_3_meaning_vs_words") && ahead("claims_recall_at_10_meaning_vs_words")],
    ["on Wikipedia the wrong one had the answer in its first three passages", facts.wikipedia_recall_at_3_better_alone === "Word search" && ahead("wikipedia_recall_at_3_merged_vs_meaning")],
    ["The merge was never clearly worse there than the better one", SETS.every((set) => !behind(`${set}_recall_at_3_merged_vs_better_alone`))],
    ["It can cost first place: on Wikipedia", behind("wikipedia_recall_at_1_merged_vs_words")],

    // What came out.
    ["Word search is far ahead of meaning search on Wikipedia, and a little behind it on the other two sets", high("wikipedia_recall_at_3_meaning_vs_words") < -5
      && OTHERS.every((set) => found(set, 3, "meaning") > found(set, 3, "words") && fact(`${set}_recall_at_3_meaning_vs_words_points`) < 5)],
    ["The merge keeps up with the better one on each", SETS.every((set) => !behind(`${set}_recall_at_3_merged_vs_better_alone`))],
    ["word search alone would have been enough for the first three", !ahead("wikipedia_recall_at_3_merged_vs_words")],
    ["On the papers, meaning search found more there, but not clearly", found("papers", 3, "meaning") > found("papers", 3, "words") && unclear("papers_recall_at_3_meaning_vs_words")],
    ["On the abstracts, meaning search was clearly ahead in the first ten", ahead("claims_recall_at_10_meaning_vs_words")],
    ["The merge kept up with the better one each time", SETS.every((set) => !behind(`${set}_recall_at_3_merged_vs_better_alone`))],
    ["in the first ten it found more than either on all three sets", SETS.every((set) => found(set, 10, "merged") > Math.max(found(set, 10, "words"), found(set, 10, "meaning")))],
    ["On the other two sets I saw no clear loss", OTHERS.every((set) => !behind(`${set}_recall_at_1_merged_vs_better_alone`))],
    ["the formula was clearly ahead on none of the sets", SETS.every((set) => !ahead(`${set}_recall_at_3_merged_vs_turns`))],
    ["For first place it was, on Wikipedia and the papers", SETS.every((set) => ahead(`${set}_recall_at_1_merged_vs_turns`) === (set !== "claims"))],
    ["Turns always begin with the same search", SETS.every((set) => fact(`${set}_recall_at_1_turns`) === found(set, 1, "meaning"))],
    ["With none of the rare words in the right passage, the merge is below meaning search", rare.Merged(0) < rare["Meaning search"](0)],
    ["With two or three, it is below word search", [2, 3].every((shared) => rare.Merged(shared) < rare["Word search"](shared))],
    ["it was none for only", fact("wikipedia_sharing_0_of_all") < fact("papers_sharing_0_of_all") / 4],
    ["For those on the papers, meaning search alone had the answer", behind("papers_sharing_0_recall_at_3_merged_vs_meaning")],
    ["On the other two sets the merge was behind as well, but on Wikipedia not clearly", behind("claims_sharing_0_recall_at_3_merged_vs_meaning") && fact("wikipedia_sharing_0_recall_at_3_merged_vs_meaning_points") < 0 && unclear("wikipedia_sharing_0_recall_at_3_merged_vs_meaning")],
    ["the share hardly moves once the constant is above", Math.abs(moves("candidates")) < 0.005],
    ["that comes later", moves("most_candidates") > 0.01 && fact("both_beats_first_from_constant_100_candidates") > fact("both_beats_first_from_constant_10_candidates")],
    ["changed no share in the table above", SETS.every((set) => MEASURES.every((measure) => print(fact(`${set}_${measure}_${highest}`), "share") === print(fact(`${set}_${measure}_merged`), "share")))],
    ["gained", ahead(`wikipedia_recall_at_3_${lowest}_vs_default`)],
    ["made no clear difference on the other two sets", OTHERS.every((set) => unclear(`${set}_recall_at_3_${lowest}_vs_default`))],

    // What it means.
    ["about half of the time on the papers", Math.abs(kept("papers") - 1 / 2) < 0.06],
    ["about two times in three on the other sets", (["wikipedia", "claims"] as const).every((set) => Math.abs(kept(set) - 2 / 3) < 0.06)],
    ["on whether a question used the words of the passage", rare["Meaning search"](0) > rare["Word search"](0) && rare["Word search"](2) > rare["Meaning search"](2)],

    // What to do, and where it could be wrong.
    ["was never clearly worse here than the usual", SETS.every((set) => MEASURES.every((measure) => !behind(`${set}_${measure}_${lowest}_vs_default`)))],
    ["I took no times in this experiment", !timed],
    ["A real difference of two points would not show as clear there", OTHERS.every((set) => halfWidth(`${set}_recall_at_3_merged_vs_better_alone`) > 2)],
  ])("“%s” is what was measured", (words, holds) => {
    expect(texts.join("\n")).toContain(words);
    expect(holds).toBe(true);
  });

  it("quotes the constant and the passages from each search that the names of its facts say", () => {
    expect([fact("smallest_constant"), fact("candidates")]).toEqual([1, 10]);
  });
});
