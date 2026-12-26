import { describe, expect, it } from "vitest";
import library from "@/content/example/library.json";
import questions from "@/content/example/questions.json";
import type { Stretch } from "@/lib/api/evaluate";
import { loadExample } from "@/lib/evaluate/example";
import { inkOf, isThere, lit } from "@/lib/evaluate/marks";
import { rowsOf } from "@/lib/evaluate/order";
import { workedOn } from "@/lib/evaluate/worked";

const example = await loadExample();
const keyOf = ({ doc_id, start, end }: Stretch) => `${doc_id}:${start}:${end}`;
const passageOf = new Map(library.passages.map((passage) => [passage.chunk_id, passage]));

// Nothing on the site is invented: what the example shows is what the real pipeline gave for the home page.
describe("the example run", () => {
  it("has the questions of the home page, with what was found and sent there, in that order", () => {
    expect(example.questions.map(({ id, question }) => [id, question])).toEqual(questions.map(({ id, question }) => [id, question]));
    questions.forEach(({ steps }, i) => {
      const found = (steps.second_reading.passages as Array<{ chunk_id: string }>).map(({ chunk_id }) => passageOf.get(chunk_id)!);
      const { found: shown, sent } = example.results[i];
      expect(shown.map((passage) => example.texts[keyOf(passage)])).toEqual(found.map(({ text, document_name }) => ({ text, document_name })));
      expect(sent.map((passage) => example.texts[keyOf(passage)].text)).toEqual(steps.sent_on.passages.map(({ chunk_id }) => passageOf.get(chunk_id)!.text));
    });
  });

  it("marks words that stand in the files, at the places it names", () => {
    for (const { question, result } of rowsOf(example)) for (const [n, mark] of question.marks.entries()) {
      expect(isThere(mark) && mark.end - mark.start).toBe(inkOf(mark.quote));
      const inWhole = result.found.flatMap((passage) => lit(example.texts[keyOf(passage)].text!, passage, [mark]).filter((part) => part.whole).map((part) => part.text));
      for (const text of inWhole) expect(text.replace(/\s+/g, " ")).toBe(mark.quote);
      expect(inWhole.length > 0).toBe(!result.cut_apart.includes(n)); // every one that is not cut apart was found among the ten
    }
    for (const [key, { text }] of Object.entries(example.texts)) { const [start, end] = key.split(":").slice(-2).map(Number); expect(end - start).toBe(inkOf(text!)); }
  });

  it("calls a mark cut apart only if no passage of its file holds all of it", () => {
    for (const { question, result } of rowsOf(example)) for (const n of result.cut_apart) {
      const wanted = question.marks[n].quote.replace(/\s+/g, "");
      expect(library.passages.some(({ text }) => text.replace(/\s+/g, "").includes(wanted))).toBe(false);
    }
  });

  it("has scores that can be worked out from it", () => {
    for (const row of rowsOf(example)) for (const [id, score] of Object.entries(row.result.scores)) {
      const worked = workedOn(id, row, example.entry.k)!;
      expect(worked.value).toBe(score);
      if (id !== "ndcg") expect(worked.said, `${row.question.id} ${id}`).not.toBe(""); // of a passage with two marks the best order is another
    }
    for (const [id, average] of Object.entries(example.entry.averages)) expect(average).toBeCloseTo(example.results.reduce((sum, { scores }) => sum + scores[id]!, 0) / example.results.length, 12);
  });
});
