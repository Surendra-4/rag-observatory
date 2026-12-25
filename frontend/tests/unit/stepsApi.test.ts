import { describe, expect, it } from "vitest";
import { addSteps, type StepsSoFar } from "@/lib/api/steps";
import { answerStep, promptStep, searchSteps } from "./studyServer";

describe("the pieces a streamed answer brings", () => {
  it("come together in the order they arrive, and are usable from the first", () => {
    let steps: StepsSoFar | null = addSteps(null, searchSteps);
    expect(steps).toEqual(searchSteps);
    expect(steps!.answer).toBeUndefined(); // so it stays when the person presses Stop
    steps = addSteps(steps, { prompt: promptStep });
    steps = addSteps(steps, { answer: answerStep });
    expect(steps).toEqual({ ...searchSteps, prompt: promptStep, answer: answerStep });
  });

  it("are not taken for the steps while the search is missing", () => {
    expect(addSteps(null, { prompt: promptStep })).toBeNull();
    expect(addSteps(null, {})).toBeNull();
  });
});
