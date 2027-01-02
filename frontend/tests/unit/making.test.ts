import { afterEach, describe, expect, it, vi } from "vitest";
import { SEARCH_ONLY, THREAD, journeyOf, linesOf, nameOf, summaryOf, type Making } from "@/components/ask/steps/making";
import type { AnswerStep, NotRun, SearchSteps, StepsSoFar } from "@/lib/api/steps";
import { ANSWER_STEPS, NOT_RUN } from "@/lib/learn/steps";
import { CAMELS, COLONIES, OTTERS, PENGUINS, everythingOn, followUp, followUpAnswer, followUpPrompt } from "./penguins";

const QUESTION = "And what do they eat?";
const making = (steps: StepsSoFar | null, standing: Making["standing"] = "over"): Making => ({ question: QUESTION, steps, standing });
/** "status: words" for every step, as one reads it from top to bottom. */
const read = (made: Making) => Object.values(linesOf(made)).map(({ status, said }) => [status, said].filter(Boolean).join(": "));
const whole: StepsSoFar = { ...followUp, prompt: followUpPrompt, answer: followUpAnswer };
const notRun = <T extends object>(step: T, reason: NotRun) => ({ ...step, ran: false, reason });
const ending = (answer: Partial<AnswerStep>): StepsSoFar => ({ ...whole, answer: { ...followUpAnswer, tokens: null, ...answer } });

/** There was no file to search: every step comes at once, and none of them ran. */
const nothingToRead: StepsSoFar = {
  ...followUp,
  question: { ...followUp.question, searched: QUESTION, restated: notRun(followUp.question.restated, "nothing_to_read"), reworded: notRun(followUp.question.reworded, "nothing_to_read") },
  word_search: { ...notRun(followUp.word_search, "nothing_to_read"), lists: [] },
  meaning_search: { ...notRun(followUp.meaning_search, "nothing_to_read"), lists: [] },
  merge: { ...notRun(followUp.merge, "nothing_to_read"), passages: [] },
  second_reading: notRun(followUp.second_reading, "nothing_to_read"),
  sent_on: { ...notRun(followUp.sent_on, "nothing_to_read"), passages: [] },
  prompt: { ...notRun(followUpPrompt, "nothing_to_read"), messages: [] },
  answer: { ...notRun(followUpAnswer, "nothing_to_read"), ended: null, tokens: null },
};

describe("the thread", () => {
  it("follows the order of the server, and ends a plain search before the prompt", () => {
    const told = new Set(["restated", "reworded", "question_vector"]); // inside the question and meaning search
    expect(THREAD).toEqual(ANSWER_STEPS.filter((step) => !told.has(step)));
    expect(THREAD[SEARCH_ONLY]).toBe("prompt");
  });

  it("says in a line what every step did", () => {
    expect(read(making(whole))).toEqual([
      "Restated as “What do penguins eat?”",
      "4 passages, best from Penguins",
      "3 passages, best from Penguins",
      "4 passages, 3 in both lists",
      `skipped: ${NOT_RUN.switched_off}`,
      "The best 2 of 4 passages",
      "2 passages and your question, 2,412 characters in all",
      "Finished. 64 tokens written",
    ]);
  });

  it("counts all of a message that came only as its beginning", () => {
    const [system, user] = followUpPrompt.messages;
    const long = { ...followUpPrompt, messages: [system, { ...user, chars: 412_000 }] };
    expect(linesOf(making({ ...whole, prompt: long })).prompt.said).toBe(`2 passages and your question, ${(412_000 + system.content.length).toLocaleString("en-US")} characters in all`);
  });

  it("counts wordings, lists and times where there are any", () => {
    expect(read(making(everythingOn)).slice(0, SEARCH_ONLY)).toEqual([
      "Searched for as you asked it, in 2 wordings and 1 imagined answer",
      "4 passages in 3 lists, best from Penguins",
      "3 passages in 2 lists, best from Penguins",
      "4 passages out of 5 lists · 0.1 ms",
      "4 passages read again: the first stayed first · 71 ms",
      "The best 2 of 4 passages",
    ]);
    const exact = { ...followUp, meaning_search: { ...followUp.meaning_search, lists: [{ ...followUp.meaning_search.lists[0], latency_ms: 9.8 }] } };
    expect(linesOf(making(exact)).meaning_search.said).toBe("4 passages, best from Penguins · 9.8 ms");
  });

  it("names the passage that the second reading put first", () => {
    const [first, second, ...rest] = everythingOn.second_reading.passages;
    const turned = { ...everythingOn, second_reading: { ...everythingOn.second_reading, latency_ms: undefined, passages: [{ ...second, rank: 1 }, { ...first, rank: 2 }, ...rest] } };
    expect(linesOf(making(turned)).second_reading.said).toBe("4 passages read again: Camels, passage 1 is now first");
  });

  it("says so when a search found nothing", () => {
    const empty = (step: "word_search" | "meaning_search"): SearchSteps => ({ ...followUp, [step]: { ...followUp[step], lists: [{ ...followUp[step].lists[0], passages: [] }] } });
    expect(linesOf(making(empty("word_search"))).word_search).toEqual({ said: "No passage has any of these words" });
    expect(linesOf(making(empty("meaning_search"))).meaning_search).toEqual({ said: "Found nothing" });
  });

  it("does not call all of them the best", () => {
    const keep = (n: number, of: number): SearchSteps => ({ ...followUp, merge: { ...followUp.merge, passages: followUp.merge.passages.slice(0, of) }, sent_on: { ...followUp.sent_on, passages: followUp.sent_on.passages.slice(0, n) } });
    expect(linesOf(making(keep(1, 4))).sent_on.said).toBe("The best of 4 passages");
    expect(linesOf(making(keep(2, 2))).sent_on.said).toBe("All 2 passages");
    expect(linesOf(making(keep(1, 1))).sent_on.said).toBe("The only passage");
  });
});

describe("the thread while an answer is written", () => {
  const statuses = (steps: StepsSoFar | null) => Object.values(linesOf(making(steps, "running"))).map(({ status }) => status ?? "done");

  it("is at the search, then at the prompt, then at the answer", () => {
    expect(statuses(null)).toEqual(["running", ...Array(7).fill("waiting")]);
    expect(linesOf(making(null, "running")).question.said).toBe(`“${QUESTION}”`);
    expect(statuses(followUp)).toEqual(["done", "done", "done", "done", "skipped", "done", "running", "waiting"]);
    expect(statuses({ ...followUp, prompt: followUpPrompt })).toEqual(["done", "done", "done", "done", "skipped", "done", "done", "running"]);
    expect(linesOf(making({ ...followUp, prompt: followUpPrompt }, "running")).answer.said).toBe("gpt-oss-120b is writing");
  });

  it("tells a stop from a broken connection, before the prompt and after it", () => {
    const last = (steps: StepsSoFar, standing: Making["standing"]) => read(making(steps, standing)).slice(-2);
    const prompted = { ...followUp, prompt: followUpPrompt };
    expect(last(followUp, "stopped")).toEqual(Array(2).fill("waiting: You stopped the answer before this."));
    expect(last(followUp, "broken")).toEqual(Array(2).fill("waiting: The connection broke before this."));
    expect(last(prompted, "stopped")[1]).toBe("You stopped it before it was finished");
    expect(last(prompted, "broken")[1]).toBe("failed: The connection broke before it was finished.");
    // The server said why, as when the questions of a day are used up. Nothing broke.
    expect(last(followUp, "refused")).toEqual(Array(2).fill("waiting: It did not get this far."));
    expect(last(prompted, "refused")[1]).toBe("failed: No answer came back.");
  });
});

describe("how the answer ended", () => {
  const answer = (step: Partial<AnswerStep>) => read(making(ending(step))).at(-1);

  it("is no failure when the model ran out of room", () => {
    expect(answer({ ended: "cut_short", tokens: { prompt: 187, answer: 4096, thinking: null } })).toBe("Stopped early, because the model ran out of room. 4,096 tokens written");
  });

  it("is told in the server's words when it went wrong, or else in ours", () => {
    expect(answer({ ended: "failed", message: "Groq temporarily unavailable (HTTP 500)." })).toBe("failed: Groq temporarily unavailable (HTTP 500).");
    expect(answer({ ended: "failed" })).toBe("failed: The model could not be reached, or broke off.");
    expect(answer({ ended: "declined" })).toBe("failed: A safety check stopped the model.");
    expect(answer({ ended: "empty" })).toBe("failed: The model wrote nothing.");
  });
});

describe("a step that did not run", () => {
  it.each(Object.entries(NOT_RUN))("says why: %s", (reason, why) => {
    const steps = { ...followUp, second_reading: notRun(followUp.second_reading, reason as NotRun) };
    expect(linesOf(making(steps)).second_reading).toEqual({ status: "skipped", said: why });
  });

  it("gives a reason it shares with the step before it only once", () => {
    expect(read(making(nothingToRead))).toEqual([`skipped: ${NOT_RUN.nothing_to_read}`, ...Array(7).fill("skipped: For the same reason.")]);
    // The one between the two ran, so the second reason stands on its own.
    const apart = { ...whole, second_reading: notRun(followUp.second_reading, "no_chat_model"), prompt: notRun(followUpPrompt, "no_chat_model") };
    expect(linesOf(making(apart)).prompt.said).toBe(NOT_RUN.no_chat_model);
  });

  it("says what kept the chat model from being asked, when the server does", () => {
    const steps = { ...ending({ ...notRun({}, "not_sent"), ended: null, message: "The key was refused." }), prompt: notRun(followUpPrompt, "not_sent") };
    expect(read(making(steps)).slice(-2)).toEqual([`skipped: ${NOT_RUN.not_sent}`, "skipped: The key was refused."]);
  });
});

describe("the whole of it in a sentence", () => {
  it("grows with the work", () => {
    expect(summaryOf(making(null, "running"))).toBe("Searching your files");
    expect(summaryOf(making(followUp, "running"))).toBe("Found 4 passages and kept the best 2.");
    expect(summaryOf(making(whole))).toBe("Found 4 passages and gave the best 2 to gpt-oss-120b.");
  });

  it("does not end on an answer that never came", () => {
    expect(summaryOf(making(whole), true)).toBe("Found 4 passages and gave the best 2 to gpt-oss-120b, but no answer came back.");
  });

  it("says what kept an answer from being written", () => {
    expect(summaryOf(making(nothingToRead))).toBe(NOT_RUN.nothing_to_read);
    expect(summaryOf(making({ ...whole, prompt: notRun(followUpPrompt, "no_chat_model") }))).toBe("Found 4 passages and kept the best 2. This server has no chat model.");
    expect(summaryOf(making({ ...whole, prompt: notRun(followUpPrompt, "chat_model_not_in_use") }))).toBe("Found 4 passages and kept the best 2. The chat model chosen for this server cannot be used right now.");
  });
});

describe("a passage", () => {
  it("is named by its file, its page and its number, as far as they are known", () => {
    const passage = followUp.passages[PENGUINS];
    expect(nameOf(passage)).toEqual({ title: "Penguins", detail: "passage 1" });
    expect(nameOf({ ...passage, page_number: 3, chunk_index: 11 })).toEqual({ title: "Penguins", detail: "page 3, passage 12" });
    expect(nameOf({ ...passage, chunk_index: null })).toEqual({ title: "Penguins", detail: undefined });
  });

  it("has a way through every step", () => {
    expect(journeyOf(COLONIES, followUp)).toBe("2nd in meaning search, 3rd in word search, 2nd after the merge, then kept as passage 2.");
    expect(journeyOf(OTTERS, followUp)).toBe("4th in meaning search, no place in word search, 4th after the merge, then left out.");
    // Its best place among the wordings, and its place after the second reading.
    expect(journeyOf(CAMELS, everythingOn)).toBe("3rd in meaning search, 2nd in word search, 3rd after the merge, 2nd after the second reading, then kept as passage 2.");
  });
});

describe("a step that is switched off, where there is the room Build", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("says what whoever reads it can do about it, which does not take the admin", async () => {
    vi.stubEnv("PIPELINES_AS_BUILT", "yes");
    vi.resetModules();
    const { NOT_RUN: withBuild } = await import("@/lib/learn/steps");
    expect(withBuild.switched_off).toBe("It is off for your questions. A pipeline of your own, made in Build, can turn it on.");
  });
});
