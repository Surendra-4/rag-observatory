import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { COURSE } from "@/content/course";
import { METRICS } from "@/content/pipelines";
import { fromTheTextbook } from "@/lib/evaluate/textbook";
import { written } from "@/lib/evaluate/values";
import { AT_FIRST, COMES_WITH, GROUPS, IN_ORDER, METRIC_WORDS, metricOf, toldIn, withCompany, wordsOf } from "@/lib/evaluate/words";
import { toTheCourse } from "@/lib/learn/inTheCourse";

const ids = METRICS.map(({ id }) => id);

/** All that is said of a metric, with five passages from the top. */
const said = (id: string) => { const { name, term, what, doesNotSay, elsewhere = "" } = METRIC_WORDS[id]; return { name, term, what: what(5), doesNotSay: doesNotSay(5), elsewhere }; };

describe("the words for a metric", () => {
  it.each(ids)("%s has a name, its usual term, a definition and what it does not say", (id) => {
    expect(METRIC_WORDS, `write its words in src/lib/evaluate/words.ts`).toHaveProperty(id);
    const { name, term, what, doesNotSay } = said(id);
    for (const text of [name, term]) expect(text).toMatch(/\S/);
    for (const text of [what, doesNotSay]) expect(text).toMatch(/^[“\d\p{Lu}].+\.$/u);
    expect(what.match(/[.:](?=\s|$)/g)!.length).toBeLessThanOrEqual(3); // two sentences, one of them perhaps with a colon
  });

  it("are there for no metric that the server does not have, and no name is given twice", () => {
    expect(Object.keys(METRIC_WORDS).sort()).toEqual([...ids].sort());
    const names = ids.map((id) => METRIC_WORDS[id].name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
  });

  it("call no metric better than another, and no value good or bad", () => {
    for (const id of ids) for (const text of Object.values(said(id))) {
      expect(text, id).not.toMatch(/\b(good|bad|better|best metric|worse|worst|poor|excellent|recommended|you should (?:use|choose)|most important|superior)\b/i);
    }
  });

  it("speak of the manner of RAGAS and never of its score", () => {
    const source = ["WhatToMeasure.tsx", "MetricCard.tsx"].map((file) => readFileSync(path.resolve(__dirname, "../../src/components/evaluate", file), "utf8")).join("\n");
    expect(source).toContain("in the manner of RAGAS, and no RAGAS score");
    for (const id of ids) expect(JSON.stringify(said(id))).not.toMatch(/RAGAS score/i);
  });

  it("lead from one card to another by the name that one has", () => {
    const names = new Set(ids.map((id) => METRIC_WORDS[id].name));
    const quoted = ids.flatMap((id) => [...JSON.stringify(said(id)).matchAll(/(?:see|beside|for|That is|count in|not|As|“How much was found” and) “([^”]+)”/g)].map(([, name]) => name)).filter((name) => /^\p{Lu}/u.test(name) && !/^Is /.test(name));
    expect(quoted.length).toBeGreaterThan(5);
    for (const name of quoted) expect(names).toContain(name);
  });

  it("count in what the server counts in", () => {
    for (const { id, share } of METRICS) expect(["share", "score"].includes(METRIC_WORDS[id].unit), id).toBe(share);
  });

  it("say of a citation what the paper does that the metric is from: it counts if it supports its statement alone, or if the others need it", () => {
    expect(said("citation_precision").what).toBe("The citations that support their statement, alone or together with the others cited for it, as a share of all citations. One that adds nothing counts as wrong, and so do all citations of a statement that is not supported.");
  });

  it("say that rules for English tell whether an answer declines", () => {
    const rests = ids.filter((id) => said(id).what.endsWith("It is told by the words of the answer, by rules for English, so it can be wrong."));
    expect(rests.sort()).toEqual(["declined_rightly", "declined_wrongly"]);
  });

  it.each(ids)("leads from %s to the section of the course that tells it, by the title it has there and under both names", (id) => {
    const place = toldIn(id)!;
    const section = COURSE.find(({ slug }) => slug === place.slug)!.sections.find(({ id }) => id === place.section!.id)!;
    expect(toTheCourse(place)).toEqual({ href: `/learn/${place.slug}#${section.id}`, label: section.title });
    const told = section.blocks.flatMap((block) => (block.type === "ways" ? block.ways : [])).filter(({ name }) => name === METRIC_WORDS[id].name);
    expect(told.map(({ term }) => term)).toEqual([METRIC_WORDS[id].term]);
  });

  it("name one that this page does not know by its id", () => {
    expect(toldIn("something_new")).toBeUndefined();
    expect(wordsOf("something_new").name).toBe("something_new");
  });
});

describe("the four groups", () => {
  it("have every metric once", () => {
    expect([...IN_ORDER].sort()).toEqual([...ids].sort());
  });

  it("begin with what is asked for first, and with nothing that asks the chat model for a call of its own", () => {
    expect(GROUPS[0].metrics.map((id) => metricOf(id)!.number)).toEqual(["M1", "M2", "M5", "M7", "M22", "M23", "M23"]);
    for (const id of AT_FIRST) expect(metricOf(id)!.needs, id).not.toContain("answer");
  });

  it("measure recall never without recall within a prompt of the same length", () => {
    expect(COMES_WITH.within_a_prompt).toBe("recall");
    expect(withCompany(new Set(["recall"]))).toEqual(["recall", "within_a_prompt"]);
    expect(withCompany(new Set(["hit"]))).toEqual(["hit"]);
    expect(withCompany(new Set())).toEqual([]);
  });

  it("have all judged metrics, and nothing else, in the last", () => {
    expect([...GROUPS[3].metrics].sort()).toEqual(METRICS.filter(({ kind }) => kind === "judged").map(({ id }) => id).sort());
  });
});

// The numbers of SCOPE.md, part 5: A, C and F are right, the search gives x A y C z.
describe("the textbook's example", () => {
  const VALUES: Record<string, number> = {
    hit: 1, recall: 2 / 3, within_a_prompt: 1 / 3, precision: 0.4, f1: 0.5, prompt_precision: 0.12, prompt_iou: 300 / 2650, mrr: 0.5, map: 1 / 3, ndcg: 0.5780,
    similarity: 0.9, exact_match: 0, word_f1: 0.8, citations_present: 1, declined_rightly: 0.8, declined_wrongly: 0.1,
    context_precision: 0.5, context_recall: 0.8, names_covered: 4 / 6, faithfulness: 0.75, answer_relevancy: 0.87, noise: 0.2, answer_correctness: 3 / 4.5, citation_recall: 2 / 3, citation_precision: 4 / 6,
    time_to_find: 50, time_to_answer: 1300, tokens: 1500, cost: 0.000609,
  };

  it.each(ids)("works out %s", (id) => {
    const worked = fromTheTextbook(id)!;
    expect(worked.said).toMatch(/\S/);
    expect(worked.value).toBeCloseTo(VALUES[id], id === "cost" ? 6 : 3);
    expect(worked.squares.length === 0 || worked.squaresAre.length > 0).toBe(true);
  });

  it("writes sums that come to what they say", () => {
    const work = (sum: string) => Number(new Function(`return ${sum.replaceAll(",", "").replaceAll("$", "").replaceAll("×", "*").replaceAll("÷", "/").replaceAll("−", "-").replaceAll("½", "0.5").replace(/log₂ (\d+)/g, "Math.log2($1)")}`)());
    for (const id of ids) {
      const { sum, value } = fromTheTextbook(id)!;
      if (sum !== null) expect(work(sum), `${id}: ${sum}`).toBeCloseTo(value, 2);
    }
  });

  it("is written as the numbers of a run are", () => {
    expect(["recall", "f1", "ndcg", "time_to_answer", "tokens", "cost"].map((id) => written(METRIC_WORDS[id].unit, fromTheTextbook(id)!.value))).toEqual(["66.7%", "0.500", "0.578", "1.3 s", "1,500", "$0.00061"]);
  });
});
