import { describe, expect, it } from "vitest";
import { passagesIn, roomIn, settingsIn } from "@/components/ask/steps/prompt";
import type { SearchSteps } from "@/lib/api/steps";
import { COLONIES, PENGUINS, followUp, followUpPrompt } from "./penguins";

const marked = (message: string, steps: SearchSteps) => passagesIn(message, steps).map(({ start, end }) => message.slice(start, end));

describe("the passages in a prompt", () => {
  const [system, user] = followUpPrompt.messages.map((message) => message.content);

  it("are found behind their numbers, and only where they are", () => {
    expect(marked(system, followUp)).toEqual([followUp.passages[PENGUINS].text, followUp.passages[COLONIES].text]);
    expect(marked(user, followUp)).toEqual([]);
  });

  it("are found whole when the steps hold only the beginning of a long one", () => {
    const long = `${"A penguin dives. ".repeat(130)}The end.`;
    const cut = (id: string): SearchSteps["passages"] => ({ ...followUp.passages, [id]: { ...followUp.passages[id], text: long.slice(0, 2000), chars: long.length } });
    const message = (first: string, second: string) => `Passages:\n[1] ${first}\n\n[2] ${second}`;
    const short = followUp.passages[COLONIES].text;
    expect(marked(message(long, short), { ...followUp, passages: cut(PENGUINS) })).toEqual([long, short]);
    expect(marked(message(followUp.passages[PENGUINS].text, long), { ...followUp, passages: cut(COLONIES) })).toEqual([followUp.passages[PENGUINS].text, long]);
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
