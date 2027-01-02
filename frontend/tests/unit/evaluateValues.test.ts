import { describe, expect, it } from "vitest";
import type { Mark, QuestionResult, Stretch, TestQuestion } from "@/lib/api/evaluate";
import { inWords, isClear, warningOf, whyNot } from "@/lib/evaluate/compare";
import { fateOf, holds, inkOf, lit, placeOf } from "@/lib/evaluate/marks";
import { firstOrder, inOrder, whyNone, whyNoneInShort, type Row } from "@/lib/evaluate/order";
import { difference, longFor, spread, written } from "@/lib/evaluate/values";
import { firstPlaces, workedOn } from "@/lib/evaluate/worked";

const at = (start: number, end: number, doc_id = "a"): Stretch => ({ doc_id, start, end, chars: end - start });
const mark = (start: number | null, end: number | null, more: Partial<Mark> = {}): Mark => ({ doc_id: "a", quote: "q", degree: 3, start, end, ...more });
const result = (more: Partial<QuestionResult> = {}): QuestionResult => ({ question_id: "q", found: [], sent: [], cut_apart: [], answer: null, declined: null, cited: [], alike: null, verdict: null, ms: {}, read: 0, wrote: 0, usd: null, scores: {}, why_none: {}, no_answer: null, no_verdict: null, problem: null, ...more });
const question = (more: Partial<TestQuestion> = {}): TestQuestion => ({ id: "q", question: "Why?", answer: null, not_in_files: false, marks: [], ...more });

describe("a number of the server", () => {
  it("is never rounded to all or to nothing", () => {
    expect([1, 0.9996, 0.66666, 0.0004, 0].map((value) => written("share", value))).toEqual(["100%", ">99.9%", "66.7%", "<0.1%", "0%"]);
    expect([1, 0.9999, 0.66666, 0.0002, 0].map((value) => written("score", value))).toEqual(["1.000", ">0.999", "0.667", "<0.001", "0.000"]);
    expect([0, 0.000609, 0.0000004, 1.5].map((value) => written("money", value))).toEqual(["$0", "$0.00061", "$0.00000040", "$1.50"]);
    expect([955.4, 3.25, 3].map((value) => written("count", value))).toEqual(["955", "3.3", "3"]);
    expect(written("time", 1300)).toBe("1.3 s");
  });

  it("differs from another in points where it is a share, and is 0 only if they are the same", () => {
    expect([0.083, -0.01, 0.0001, 0].map((value) => difference("share", value))).toEqual(["+8.3 points", "−1 point", "+<0.1 points", "0 points"]);
    expect(difference("share", -0.125, { bare: true })).toBe("−12.5");
    expect([-0.04, 0].map((value) => difference("score", value))).toEqual(["−0.040", "0.000"]);
    expect(difference("time", 120)).toBe("+120 ms");
  });

  it("has a middle that was really measured", () => {
    expect(spread([150, 50, 100, 50])).toEqual({ middle: 50, slowest: 150 });
    expect(spread([])).toBeNull();
  });

  it("of seconds to wait is never too small", () => {
    expect([0.2, 8, 95, 3700, 7300].map(longFor)).toEqual(["1 second", "8 seconds", "2 minutes", "62 minutes", "3 hours"]);
  });
});

describe("a mark", () => {
  it("is held by a passage that has all of it at its place, in the same file", () => {
    expect(holds(at(10, 50), mark(10, 50))).toBe(true);
    expect(holds(at(10, 50), mark(9, 50))).toBe(false);
    expect(holds(at(10, 50, "b"), mark(10, 50))).toBe(false);
    expect(holds(at(-1, 50), mark(0, 5))).toBe(false); // where it stands is not known
    expect(holds(at(0, 50), mark(null, null))).toBe(false);
    expect(placeOf(mark(20, 30), [at(0, 10), at(15, 30), at(10, 40)])).toBe(2);
    expect(placeOf(mark(20, 30), [])).toBeNull();
  });

  it("was found, only sent, not found, cut apart, or is gone", () => {
    const one = question({ marks: [mark(0, 10), mark(20, 30), mark(40, 50), mark(60, 70), mark(null, null)] });
    const became = result({ found: [at(100, 110), at(0, 15)], sent: [at(0, 35)], cut_apart: [3] });
    expect(one.marks.map((_, n) => fateOf(one, n, became))).toEqual([
      { was: "found", place: 2, sent: true }, { was: "sent" }, { was: "not_found" }, { was: "cut_apart" }, { was: "gone" },
    ]);
  });

  it("is lit in the text of a passage, counted without white space", () => {
    const text = "One  two\nthree four.";
    expect(inkOf(text)).toBe(16);
    const parts = lit(text, at(100, 116), [mark(103, 111)]);
    expect(parts).toEqual([{ text: "One  ", mark: null, whole: false }, { text: "two\nthree", mark: 0, whole: true }, { text: " four.", mark: null, whole: false }]);
    expect(parts.map((part) => part.text).join("")).toBe(text);
  });

  it("that the cut went through is lit as far as it is there, and not as whole", () => {
    expect(lit("One two", at(0, 6), [mark(3, 20)])).toEqual([{ text: "One ", mark: null, whole: false }, { text: "two", mark: 0, whole: false }]);
  });

  it("counts letters as the server does: an accent that stands by itself is a part of its letter, an emoji is one", () => {
    expect(inkOf("e\u0301 😀")).toBe(2);
    expect(inkOf("\ufeffa\u0085b\0")).toBe(3);
  });
});

describe("the questions of a run", () => {
  const row = (id: string, scores: QuestionResult["scores"], problem: string | null = null): Row => ({ question: question({ id }), result: result({ question_id: id, scores, problem }) });
  const rows = [row("all", { recall: 1, noise: 0 }), row("none", { recall: null, noise: null }), row("failed", { recall: 0 }, "It broke."), row("some", { recall: 0.5, noise: 0.5 }), row("nothing", { recall: 0, noise: 0.2 })];
  const ids = (metric: string) => inOrder(rows, metric).map(({ question: { id } }) => id);

  it("stand with the lowest first, then those without a value, then those that could not be done", () => {
    expect(ids("recall")).toEqual(["nothing", "some", "all", "none", "failed"]);
  });

  it("stand with the highest first where less is more", () => {
    expect(ids("noise")).toEqual(["some", "nothing", "all", "none", "failed"]);
  });

  it("begin in the order of recall, if it was measured", () => {
    expect(firstOrder(["hit", "recall", "mrr"])).toBe("recall");
    expect(firstOrder(["mrr", "hit"])).toBe("hit");
    expect(firstOrder(["tokens"])).toBe("tokens");
  });

  it("say why there is no value, and never 0", () => {
    const gone = "the marked words are no longer in their file";
    const one = result({ why_none: { recall: "no marks", mrr: gone } });
    expect(["recall", "mrr"].map((id) => [whyNone(id, one), whyNoneInShort(id, one)])).toEqual([["no marks", "no marks"], [gone, "no value"]]);
    const failed = result({ problem: "The search did not answer in time." });
    expect([whyNone("recall", failed), whyNoneInShort("recall", failed)]).toEqual(["The search did not answer in time.", "not measured"]);
  });
});

describe("a metric worked out on one's own question", () => {
  const own: Row = { question: question({ marks: [mark(0, 10), mark(20, 30)] }), result: result({ found: [at(40, 60), at(0, 15)], scores: { recall: 0.5 } }) };

  it("shows the sum, and the server's number", () => {
    expect(workedOn("recall", own, 5)).toMatchObject({ question: "Why?", said: "1 of 2 marks stands in the first 5 passages.", sum: "1 ÷ 2", value: 0.5, squares: [{ label: "1", on: false }, { label: "2", on: true }] });
  });

  it("shows the server's number alone where the sum would come to another", () => {
    const other = { ...own, result: { ...own.result, scores: { recall: 0.75 } } };
    expect(workedOn("recall", other, 5)).toMatchObject({ said: "", sum: null, value: 0.75, squares: [] });
  });

  it("counts the citations as the server does: those that support their statement, alone or together, and one that stands at no statement as wrong", () => {
    const claim = (cites: number[], passages: number[], together = false) => ({ text: "", in_both: false, cites, passages, together });
    const verdict = {
      claims: [claim([1, 2], [1]), claim([3], [4]), claim([1, 2], [1, 2], true), claim([1], [1, 2], true)], right_claims: [], useful: [], fits: [], fit: null, evasive: false, declines: null, names: [], names_found: [], model: "", prompt: "", day: "",
    };
    const row = (id: string, value: number): Row => ({ question: question(), result: result({ answer: "a", cited: [1, 2, 3, 5], verdict, scores: { [id]: value } }) });
    expect(workedOn("citation_recall", row("citation_recall", 0.5), 5)).toMatchObject({ said: "2 of 4 statements are supported by the passages cited for them.", sum: "2 ÷ 4" });
    expect(workedOn("citation_precision", row("citation_precision", 3 / 7), 5)).toMatchObject({ said: "3 of 7 citations support their statement. 1 stands at no statement.", sum: "3 ÷ 7" });
  });

  it("is not there where the metric says nothing about the question", () => {
    expect(workedOn("recall", { ...own, result: { ...own.result, scores: { recall: null } } }, 5)).toBeNull();
  });

  it("counts in which place the first right passage stood", () => {
    expect(firstPlaces([1, 0.5, 1, 0, 1 / 3].map((mrr) => result({ scores: { mrr } })))).toEqual([[1, 2], [2, 1], [3, 1], [null, 1]]);
  });
});

describe("two runs", () => {
  const run = (id: string, more: object = {}) => ({ id, made_at: 1, state: "done" as const, done: 5, of: 5, test_set: "s", test_set_name: "Mine", pipeline_name: null, k: 5, averages: {}, metrics: [], judged: 0, goes_on_at: null, why: null, ...more });
  const metric = (difference: number | null, low: number | null, high: number | null) => ({ id: "recall", a: 0.5, b: 0.6, difference, low, high, better: 1, worse: 1, same: 1 });

  it("cannot be compared if they asked different questions, are the same one, or aren’t finished", () => {
    expect(whyNot(run("a"), run("b"))).toBeNull();
    expect(whyNot(run("a"), run("a"))).toBe("Choose two different runs.");
    expect(whyNot(run("a"), run("b", { test_set: "t", test_set_name: "Other" }))).toBe("These two asked different questions: “Mine” and “Other”. Only runs on the same test set can be compared.");
    expect(whyNot(run("a"), run("b", { state: "waiting" }))).toMatch(/isn’t finished/);
  });

  it("differ clearly only where the interval leaves out 0", () => {
    expect(isClear(metric(0.1, 0.02, 0.18))).toBe(true);
    expect(inWords(metric(0.1, 0.02, 0.18), "share")).toBe("B is higher by 10 points");
    expect(inWords(metric(-0.1, -0.18, -0.02), "share")).toBe("B is lower by 10 points");
    expect(inWords(metric(0.1, -0.02, 0.22), "share")).toBe("No clear difference");
    expect(inWords(metric(0, 0, 0), "share")).toBe("No clear difference");
    expect(inWords(metric(0.1, null, null), "share")).toBe("Too few questions to say");
    expect(inWords(metric(null, null, null), "share")).toBe("Nothing to compare");
  });

  it("with fewer than 30 questions show large differences only, whether the server says so or not", () => {
    expect(warningOf(null, 29)).toBe("This finds large differences only.");
    expect(warningOf("This finds large differences only.", 12)).toBe("This finds large differences only.");
    expect(warningOf(null, 30)).toBeNull();
    expect(warningOf("Another number of passages.", 5)).toBe("This finds large differences only. Another number of passages.");
  });
});
