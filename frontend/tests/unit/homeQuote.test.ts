import { describe, expect, it } from "vitest";
import { quoteOf, sentencesWith, sharedWords } from "@/components/home/quote";
import questionsFile from "@/content/example/questions.json";
import type { ExampleQuestion } from "@/lib/example/types";
import { readable } from "@/lib/utils/evidence";

const questions = questionsFile as unknown as ExampleQuestion[];

const wordsIn = (question: string, text: string) => sharedWords(question, text).map(({ start, end }) => text.slice(start, end));

describe("the words a passage shares with the question", () => {
  it("are found with another ending, as word search finds them", () => {
    expect(wordsIn("When was Voyager 1 launched, and on which rocket?", "Their voyage: a rocket launches when the rockets are ready.")).toEqual(["voyage", "rocket", "launches", "when", "rockets"]);
  });

  it("leave out the words that word search skips, and letters on their own", () => {
    expect(wordsIn("What did they take to the Moon, and was it 1?", "They were there: 1 of the 2, and it was not for the")).toEqual([]);
  });

  it("are not parts of other words", () => {
    expect(wordsIn("How did it end?", "However hidden, the endless candid shadow")).toEqual([]);
  });
});

describe("a quote", () => {
  const long = `${"Nothing to see in here at all. ".repeat(8)}The moon has no food on it. ${"More of the same follows here. ".repeat(8)}`;

  it("is taken from where most words of the question come together", () => {
    const quote = quoteOf(`The moon is far. ${long}`, "What food is on the Moon?");
    expect(quote.said).toMatch(/^The moon has no food on it\. More/);
    expect([quote.before, quote.after]).toEqual([true, true]);
  });

  it("begins and ends between words", () => {
    const text = "one two three four five six seven eight nine ten ".repeat(12).trim();
    const { said } = quoteOf(`${text} moon ${text}`, "moon");
    expect(` ${text} moon ${text} `).toContain(` ${said} `);
    expect(said.length).toBeLessThanOrEqual(125);
  });

  it("does not end with the line between two cells of a table", () => {
    const quote = quoteOf(`Moon | ${"cell | ".repeat(40)}`, "moon");
    expect(quote.said).toMatch(/^Moon \| .*cell$/);
    expect(quote.after).toBe(true);
  });

  it("reaches further back when little comes after", () => {
    const { said } = quoteOf(`${"All of this stands before it. ".repeat(9)}Then the moon.`, "moon");
    expect(said).toMatch(/moon\.$/);
    expect(said.length).toBeGreaterThan(90);
  });

  it("is the beginning of a passage that shares no word", () => {
    expect(quoteOf(long, "Zebras?").said).toMatch(/^Nothing to see in here at all\./);
  });

  it("is all of a short passage", () => {
    expect(quoteOf("The moon.", "What moon?")).toEqual({ said: "The moon.", before: false, after: false });
  });
});

describe("the sentences that words stand in", () => {
  const text = "One came. Two went home (at last!) Then three\nstayed. Four";

  it.each([
    ["went home", "Two went home (at last!) "],
    ["came. Two", "One came. Two went home (at last!) "],
    ["three", "Then three\n"],
    ["Four", "Four"],
  ])("%s", (words, whole) => {
    expect(sentencesWith(words, text)).toBe(whole);
  });
});

// What is shown of a passage that the answer cites is the sentence marked on its card: tests/components/HomePage.test.tsx.
describe.each(questions)("in the example: $question", ({ question, steps }) => {
  it("shows why word search found each of its passages", () => {
    for (const { chunk_id } of steps.word_search.lists[0].passages) {
      const { said } = quoteOf(readable(steps.passages[chunk_id]).text, question);
      expect(wordsIn(question, said), said).not.toEqual([]);
    }
  });
});
