import { describe, expect, it } from "vitest";
import { REMARKS } from "@/components/home/remarks";
import questionsFile from "@/content/example/questions.json";
import type { ExampleQuestion } from "@/lib/example/types";

const questions = questionsFile as unknown as ExampleQuestion[];

/** What the two searches did for one question, as its remark tells it. */
function look(id: string) {
  const { steps, citations } = questions.find((question) => question.id === id) as ExampleQuestion;
  const meaning = steps.meaning_search.lists[0].passages.map(({ chunk_id }) => chunk_id);
  const words = steps.word_search.lists[0].passages.map(({ chunk_id }) => chunk_id);
  return {
    remark: REMARKS[id], meaning, words,
    cited: [...new Set(citations.map(({ chunk_id }) => chunk_id))],
    file: (chunk: string) => steps.passages[chunk].document_name,
    text: (chunk: string) => steps.passages[chunk].text,
  };
}

describe("what is remarked on the two searches holds for the example", () => {
  it("for every question", () => {
    expect(Object.keys(REMARKS)).toEqual(questions.map(({ id }) => id));
  });

  it("food: three passages without the word, all found by meaning and none by words", () => {
    const { cited, meaning, words, text } = look("food");
    expect(cited).toHaveLength(3);
    expect(meaning.filter((id) => cited.includes(id))).toEqual(cited);
    expect(words.filter((id) => cited.includes(id))).toEqual([]);
    for (const [i, said] of [/rations/, /brandy/, /first meal/].entries()) {
      expect(text(cited[i])).toMatch(said);
      expect(text(cited[i])).not.toMatch(/food/i);
    }
  });

  it("sleep: most of the answer first by meaning and third by words, after the end of the table", () => {
    const { remark, cited, meaning, words, file, text } = look("sleep");
    expect(remark).toContain("meaning search put it first, word search third.");
    expect([meaning[0], words[2]]).toEqual([cited[0], cited[0]]);
    expect(file(words[0])).toBe("space-missions.csv");
    expect(text(words[0])).toMatch(/^Artemis II .*Moon .*astronauts/m);
  });

  it("voyager: the headings first by words, and the row second by meaning and third by words", () => {
    const { remark, cited, meaning, words, file, text } = look("voyager");
    expect(file(words[0])).toBe("space-missions.csv");
    expect(text(words[0])).toMatch(/^Mission \| Launched \| Rocket \|/);
    expect(remark).toContain("came third there, and second in meaning search.");
    expect(cited).toEqual([meaning[1]]);
    expect(words[2]).toBe(meaning[1]);
    expect(text(meaning[1])).toMatch(/^Voyager 1 \|/m);
  });

  it("water: the novel first in both, and the spacecraft only by words", () => {
    const { remark, cited, meaning, words, file, text } = look("water");
    expect([file(meaning[0]), file(words[0])]).toEqual(["verne-moon-novel.txt", "verne-moon-novel.txt"]);
    const [spacecraft] = cited.filter((id) => /Found small amounts of water on the surface of the Moon/.test(text(id)));
    expect(meaning).not.toContain(spacecraft);
    expect(remark).toContain(`in place ${words.indexOf(spacecraft) + 1}.`);
  });

  it("milky-way: the answer's passage in both, in these places", () => {
    const { remark, cited: [answer], meaning, words } = look("milky-way");
    expect(remark).toContain(`meaning search in place ${meaning.indexOf(answer) + 1}, word search in place ${words.indexOf(answer) + 1}`);
  });
});
