import { describe, expect, it } from "vitest";
import { POSTS } from "@/content/findings";
import { problemsIn } from "@/lib/findings/check";
import { MOST_BARS, forMail } from "@/lib/findings/mail";
import { firstSentence, plainText } from "@/lib/findings/text";
import type { Post } from "@/lib/findings/types";
import { post as sample } from "../../setup/samplePost";

/** What the server reads, from the repository's root. After a post is added or changed: npx vitest run tests/unit/findings/mailData.test.ts -u */
const FILE = "../../../../src/newsletter/findings.json";

describe("the findings as the server mails them", () => {
  it("are in the file every one, the newest first, as the posts say them now", async () => {
    await expect(`${JSON.stringify(POSTS.map(forMail), null, 2)}\n`).toMatchFileSnapshot(FILE);
  });

  it("are every post in its order, the newest first", () => {
    const mails = POSTS.map(forMail);
    expect(mails.map(({ slug }) => slug)).toEqual(POSTS.map(({ slug }) => slug));
    expect(mails.map(({ date }) => date)).toEqual([...mails.map(({ date }) => date)].sort().reverse());
  });

  it("say the post’s own words: its title, its answer split after the verdict, with the numbers filled in", () => {
    for (const post of POSTS) {
      const { title, verdict, rest } = forMail(post);
      const { facts } = post.results;
      expect(title).toBe(plainText(post.title, facts));
      expect(verdict).toBe(plainText(firstSentence(post.answer), facts));
      expect(`${verdict} ${rest}`).toBe(plainText(post.answer, facts));
      expect(`${title} ${verdict} ${rest}`).not.toMatch(/[{}*`]|\]\(/);
    }
  });

  it("have for the chunk size the five bars of the contract, the usual size marked", () => {
    const { verdict, rest, figure } = forMail(POSTS.find(({ slug }) => slug === "chunk-size")!);
    expect(verdict).toBe("About 500 characters, if you hold the length of the prompt fixed.");
    expect(rest).toBe("In 3,000 characters from a research paper, passages (chunks) of 500 held the answer to 60.5% of my questions, and passages of 3,000 to 34.6%. If you send five passages of any length, large ones win: 86.7% against 49.2%.");
    expect(figure).toEqual({
      caption: "The answer is in 3,000 characters of passages",
      rows_are: "Passage size, in characters",
      rows: [
        { name: "200", value: "60.0%", share: 0.6, marked: false },
        { name: "500", value: "60.5%", share: 0.6047, marked: true },
        { name: "1,000", value: "54.3%", share: 0.5426, marked: false },
        { name: "2,000", value: "44.3%", share: 0.4434, marked: false },
        { name: "3,000", value: "34.6%", share: 0.3457, marked: false },
      ],
      source: "Research papers: 253 papers with 645 questions from the data set QASPER.",
    });
  });

  it("have a figure only where the chart is one row of at most eight shares, and the post’s words over and under it", () => {
    for (const post of POSTS) {
      const { figure } = forMail(post);
      if (!figure) continue;
      const titles = [...Object.values(post.results.sweeps), ...Object.values(post.results.bars)].map(({ title }) => title);
      expect(titles).toContain(figure.caption);
      expect(figure.rows.length).toBeLessThanOrEqual(MOST_BARS);
      expect(figure.rows.filter(({ marked }) => marked).length).toBeLessThanOrEqual(1);
      for (const { share } of figure.rows) expect(share >= 0 && share <= 1).toBe(true);
      expect(figure.rows_are).toMatch(/\S/);
      expect(figure.source).toMatch(/\.$/);
    }
    expect(Object.fromEntries(POSTS.map((post) => [post.slug, forMail(post).figure !== null]))).toEqual({
      "chunk-size": true, "rank-fusion": false, "second-reading": false, "how-many-passages": false, "which-index": false, "how-small": false,
    });
  });
});

describe("the figure of a post that names none for its mail", () => {
  const bars = { title: "Found", y: { label: "Questions", unit: "share" as const }, bars: [{ name: "Word search", term: "BM25", value: 0.5 }, { name: "Merged", value: 0.75 }] };
  const line = { name: "Found", points: [{ x: 1, y: 0.25 }, { x: 2, y: 0.5 }] };
  const sweep = { title: "By passages sent", x: { label: "Passages sent", unit: "count" as const }, y: { label: "Questions", unit: "share" as const }, series: [line], usual: 2 };
  const with_ = (block: Post["sections"][number]["blocks"][number], results: Partial<Post["results"]>): Post => ({
    ...sample, chart: undefined, mailed: undefined,
    results: { ...sample.results, ...results },
    sections: [{ id: "result", title: "What came out", blocks: [block] }],
  });

  it("is a problem of the post where it names a chart that is not there, or types a number under it", () => {
    expect(problemsIn({ ...sample, mailed: { of: "nowhere", source: "Of 253 papers." } })).toEqual([
      expect.stringContaining("“253” was typed by hand"),
      expect.stringContaining("the results have no sweep and no bars “nowhere”"),
    ]);
  });

  it("is its one row of bars, the bar it is about marked, over the names of its data", () => {
    const { figure } = forMail(with_({ type: "bars", of: "found", caption: "Found." }, { bars: { found: bars } }));
    expect(figure).toMatchObject({ caption: "Found", rows_are: "Questions", rows: [{ name: "Word search (BM25)", value: "50%", marked: false }, { name: "Merged", value: "75%", marked: true }] });
    expect(figure!.source).toBe(`Data: ${sample.results.made.data.map(({ name }) => name).join("; ")}.`);
  });

  it("is its one line, said as bars, with what the site starts with marked", () => {
    const { figure } = forMail(with_({ type: "sweep", of: "found", caption: "Found." }, { sweeps: { found: sweep } }));
    expect(figure).toMatchObject({ caption: "By passages sent", rows_are: "Passages sent", rows: [{ name: "1", value: "25%", share: 0.25, marked: false }, { name: "2", value: "50%", share: 0.5, marked: true }] });
  });

  it.each([
    ["several lines", { type: "sweep" as const, of: "found", caption: "x" }, { sweeps: { found: { ...sweep, series: [line, { ...line, name: "Other" }] } } }],
    ["more points than eight", { type: "sweep" as const, of: "found", caption: "x" }, { sweeps: { found: { ...sweep, series: [{ ...line, points: Array.from({ length: 9 }, (_, i) => ({ x: i + 1, y: 0.5 })) }] } } }],
    ["times", { type: "sweep" as const, of: "found", caption: "x" }, { sweeps: { found: { ...sweep, y: { label: "Time", unit: "ms" as const } } } }],
    ["counts", { type: "bars" as const, of: "found", caption: "x" }, { bars: { found: { ...bars, y: { label: "Passages", unit: "count" as const } } } }],
    ["two sets of bars", { type: "sets" as const, of: [{ bars: "found", name: "One" }, { bars: "more", name: "Two" }], caption: "x" }, { bars: { found: bars, more: bars } }],
  ])("is none for %s", (_, block, results) => {
    expect(forMail(with_(block, results)).figure).toBeNull();
  });
});
