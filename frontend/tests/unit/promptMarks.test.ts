import { describe, expect, it } from "vitest";
import { passagesIn, roomIn, settingsIn } from "@/components/ask/steps/prompt";
import questionsFile from "@/content/example/questions.json";
import type { SearchSteps } from "@/lib/api/steps";
import type { ExampleQuestion } from "@/lib/example/types";
import { COLONIES, PENGUINS, followUp, followUpPrompt } from "./penguins";

const questions = questionsFile as unknown as ExampleQuestion[];
const marked = (message: string, steps: SearchSteps) => passagesIn(message, steps).map(({ start, end }) => message.slice(start, end));

describe("the passages in a prompt", () => {
  const [system, user] = followUpPrompt.messages.map((message) => message.content);

  it("are found behind their numbers, and only where they are", () => {
    expect(marked(user, followUp)).toEqual([followUp.passages[PENGUINS].text, followUp.passages[COLONIES].text]);
    expect(marked(system, followUp)).toEqual([]);
  });

  it("are not looked for in the earlier turns or in the question", () => {
    const repeated = `[1] ${followUp.passages[PENGUINS].text}`;
    const [before, after] = user.split(repeated);
    const message = `${before.replace("In Antarctica.", repeated)}[1] …${after}\n${repeated}`;
    expect(marked(message, followUp)).toEqual([followUp.passages[COLONIES].text]);
  });

  it("are all found in what the server made for the example", () => {
    for (const { steps } of questions) {
      const [rules, given] = steps.prompt.messages.map(({ content }) => content);
      expect(marked(rules, steps)).toEqual([]);
      expect(marked(given, steps)).toEqual(steps.sent_on.passages.map(({ chunk_id }) => steps.passages[chunk_id].text));
    }
  });

  it("are found whole when the steps hold only the beginning of a long one", () => {
    const long = `${"A penguin dives. ".repeat(130)}The end.`;
    const cut = (id: string): SearchSteps["passages"] => ({ ...followUp.passages, [id]: { ...followUp.passages[id], text: long.slice(0, 2000), chars: long.length } });
    const message = (first: string, second: string, end = "\n=== 5d1f0c9ab372 passages end ===\n\nQuestion: How deep?") => `=== 5d1f0c9ab372 passages begin ===\n[1] ${first}\n\n[2] ${second}${end}`;
    const short = followUp.passages[COLONIES].text;
    expect(marked(message(long, short), { ...followUp, passages: cut(PENGUINS) })).toEqual([long, short]);
    expect(marked(message(followUp.passages[PENGUINS].text, long), { ...followUp, passages: cut(COLONIES) })).toEqual([followUp.passages[PENGUINS].text, long]);
    // A line with the mark stands before each where a file numbers its own lines, and is no part of the passage before it.
    const apart = message(`${long}\n[2] No passage.`, short).replace("\n[1] ", "\n=== 5d1f0c9ab372 passage 1 ===\n[1] ").replace(`\n[2] ${short}`, `\n=== 5d1f0c9ab372 passage 2 ===\n[2] ${short}`);
    expect(marked(apart, { ...followUp, passages: cut(PENGUINS) })).toEqual([`${long}\n[2] No passage.`, short]);
    // A message that came only as its beginning stops inside a passage.
    expect(marked(message(followUp.passages[PENGUINS].text, long.slice(0, 2100), ""), { ...followUp, passages: cut(COLONIES) })).toEqual([followUp.passages[PENGUINS].text, long.slice(0, 2100)]);
  });
});

describe("what was sent along with a prompt", () => {
  it("is told setting by setting, whether a provider wants them in groups or not", () => {
    expect(settingsIn({ options: { num_predict: 256, temperature: 0.7 }, stream: true, stop: ["\n"], seed: null })).toEqual([
      ["num_predict", 256], ["temperature", 0.7], ["stream", true], ["stop", ["\n"]], ["seed", null],
    ]);
  });
});

describe("the most an answer could be", () => {
  it("is read under the name each provider has for it", () => {
    expect(roomIn(followUpPrompt.settings)).toBe(4096);
    expect(roomIn({ max_tokens: 1024 })).toBe(1024);
    expect(roomIn({ temperature: 0.7, generationConfig: { maxOutputTokens: 512 } })).toBe(512);
    expect(roomIn({ options: { num_predict: 256 } })).toBe(256);
    expect(roomIn({ temperature: 0.7, stream: true, stop: ["\n"] })).toBeNull();
  });
});
