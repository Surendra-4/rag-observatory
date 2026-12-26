import { describe, expect, it } from "vitest";
import { roughly, until } from "@/components/build/times";
import { DEFAULTS, STAGES } from "@/content/pipelines";
import type { Pipeline, TriedPassage } from "@/lib/api/pipelines";
import { stretchesOf } from "@/lib/pipelines/cuts";
import {
  callsAt, callsOf, chooses, chosenIn, insideRange, isTaken, mostHere, mostOverlap, optionOf, overPassagesOf, same, samePassages, settingOf, stageOf, stagesThatDiffer, turned, valueAt, whyNot, withValue,
} from "@/lib/pipelines/pipeline";
import { lacking, pipelineOf, PRESETS } from "@/lib/pipelines/presets";
import { atStage, changesInWords, inWords } from "@/lib/pipelines/say";
import { SETTING_WORDS } from "@/lib/pipelines/words";

/** The site's own pipeline with some settings changed. */
const having = (values: Record<string, unknown>): Pipeline => Object.entries(values).reduce((p, [path, value]) => withValue(p, path, value), DEFAULTS);
const EVERYTHING = new Set(STAGES.flatMap(({ options, settings }) => [...options, ...settings.filter((one) => one.of_the_chat_model)].map(({ id }) => id)));
/** A server whose chat model takes neither a temperature nor a length. */
const NEITHER = { offered: new Set([...EVERYTHING].filter((id) => id !== "answer.temperature" && id !== "answer.max_tokens")) };

describe("a pipeline", () => {
  it("is read and changed by the paths of its settings, and the one before stays as it was", () => {
    const next = having({ "cutting.size": 300, "searching.only.names_year": 2024, "cutting.large.size": 2000 });
    expect([valueAt(next, "cutting.size"), valueAt(next, "searching.only.names_year"), valueAt(next, "cutting.large.size")]).toEqual([300, 2024, 2000]);
    expect(valueAt(DEFAULTS, "cutting.large.size")).toBeNull();
    expect(DEFAULTS.cutting).toMatchObject({ size: 500, large: null });
  });

  it("chooses its options as the server has it", () => {
    expect(STAGES.flatMap((stage) => chosenIn(DEFAULTS, stage)).filter(({ when }) => when).map(({ id }) => id)).toEqual([
      "cutting.sentences", "vectors.minilm", "question.follow_up", "searching.both", "searching.by_place", "sent.count", "sent.order", "steps.straight",
    ]);
    expect(chooses(having({ "vectors.model": "intfloat/e5" }), optionOf("vectors.any_other"))).toBe(true);
    expect(chooses(having({ "vectors.model": "bge-small-en-v1.5" }), optionOf("vectors.any_other"))).toBe(false);
    expect(chooses(having({ "answer.strict": false }), optionOf("answer.helpful"))).toBe(true);
  });

  it.each(["cleaning.repeated_lines", "cleaning.tidy", "cleaning.hide", "cutting.large", "vectors.heading_in_front", "copies.near", "question.wordings", "sent.variety"])("has %s turned on and off again", (id) => {
    const on = turned(DEFAULTS, optionOf(id), true);
    expect(chooses(on, optionOf(id))).toBe(true);
    expect(same(turned(on, optionOf(id), false), DEFAULTS)).toBe(true);
  });

  it("can go without restating follow-ups, which is on at first", () => {
    const off = turned(DEFAULTS, optionOf("question.follow_up"), false);
    expect(off.question.follow_up_turns).toBe(0);
    expect(turned(off, optionOf("question.follow_up"), true)).toEqual(DEFAULTS);
  });
});

describe("which passages a pipeline searches", () => {
  it("depends on the side of the files alone", () => {
    expect(samePassages(DEFAULTS, having({ "searching.by": "words", "sent.count": 8, "copies.near": 90 }))).toBe(true);
    expect(samePassages(DEFAULTS, having({ "cutting.size": 300 }))).toBe(false);
    expect(samePassages(DEFAULTS, having({ "vectors.in_front": ["name"] }))).toBe(false);
  });

  it("does not depend on settings that this way of cutting does not read, nor on when the larger piece is sent", () => {
    expect(samePassages(DEFAULTS, having({ "cutting.jump": 90, "cutting.deepest_heading": 1 }))).toBe(true);
    const headings = having({ "cutting.by": "headings" });
    expect(samePassages(headings, withValue(headings, "cutting.deepest_heading", 1))).toBe(false);
    const large = having({ "cutting.large": { size: 1500, swap: "most" } });
    expect(samePassages(large, withValue(large, "cutting.large.swap", "always"))).toBe(true);
    expect(samePassages(having({ "cleaning.hide": ["card", "email"] }), having({ "cleaning.hide": ["email", "card"] }))).toBe(true);
  });

  it("can be those of another one", () => {
    const over = overPassagesOf(having({ "cutting.size": 300, "sent.count": 5 }), DEFAULTS);
    expect(samePassages(over, DEFAULTS)).toBe(true);
    expect(over.sent.count).toBe(5);
  });

  it("tells the stages that differ, in the order of the work", () => {
    expect(stagesThatDiffer(DEFAULTS, having({ "sent.count": 5, "cutting.size": 300 })).map(({ id }) => id)).toEqual(["cutting", "sent"]);
  });
});

describe("the range that can be chosen", () => {
  it("holds a server whose settings lie outside it", () => {
    const outside = having({ "cutting.size": 100, "cutting.overlap": 20, "searching.shortlist": 200 });
    expect(insideRange(outside)).toMatchObject({ cutting: { size: 200, overlap: 20 }, searching: { shortlist: 50 } });
    expect(insideRange(DEFAULTS)).toBe(DEFAULTS);
  });

  it("is narrower on the hosted site for what takes long there", () => {
    const reads = settingOf("second_reading.reads");
    const reading = having({ "second_reading.by": "reader" });
    expect(mostHere(reads, reading, { offered: EVERYTHING, hosted: true })).toBe(20);
    expect(mostHere(reads, reading, { offered: EVERYTHING, hosted: false })).toBe(50);
  });

  it("keeps the overlap to a quarter of the size", () => {
    expect([200, 500, 2000, 4000].map(mostOverlap)).toEqual([50, 125, 500, 500]);
  });
});

describe("an option that the server does not have", () => {
  it("says why, and one that it has says nothing", () => {
    expect(whyNot(optionOf("vectors.any_other"), { offered: EVERYTHING, hosted: true })).toBe("This site does not have it. A copy on your own computer does.");
    expect(whyNot(optionOf("steps.names"), { offered: new Set(), hosted: true })).toBe("This choice is not there yet.");
    expect(whyNot(optionOf("steps.names"), { offered: EVERYTHING, hosted: true })).toBeNull();
  });

  it("can be a setting too, where its chat model takes none", () => {
    const ofIt = STAGES.flatMap(({ settings }) => settings).filter((one) => one.of_the_chat_model).map(({ id }) => id);
    expect(ofIt).toEqual(["answer.temperature", "answer.max_tokens"]);
    for (const id of ofIt) expect([isTaken(id, { offered: EVERYTHING }), isTaken(id, NEITHER), !!SETTING_WORDS[id].without]).toEqual([true, false, true]);
    expect(isTaken("sent.count", { offered: new Set() })).toBe(true); // any other is the server's own
  });
});

describe("calls to the chat model", () => {
  const of = (values: Record<string, unknown>, stage: string) => callsOf(chosenIn(having(values), stageOf(stage)));

  it("are no more than the rounds that a mode may ask for", () => {
    const at = (mode: string, rounds: number) => callsAt(having({ "steps.mode": mode, "steps.rounds": rounds }), stageOf("steps"));
    expect([at("step_by_step", 2), at("model_decides", 2), at("model_decides", 5), at("look_again", 5), at("straight", 2)]).toEqual([[0, 2], [1, 2], [1, 5], [0, 1], [0, 0]]);
  });


  it("are one for all that changes the question", () => {
    expect(of({}, "question")).toEqual([0, 1]);
    expect(of({ "question.wordings": 3 }, "question")).toEqual([1, 2]);
    expect(of({ "question.wordings": 3, "question.imagined": 1, "question.wider": true, "question.parts": 3, "question.route": "model" }, "question")).toEqual([1, 2]);
  });

  it("are none for a search, and up to two for the steps that ask it again", () => {
    expect(of({}, "searching")).toEqual([0, 0]);
    expect(callsAt(having({ "steps.mode": "step_by_step" }), stageOf("steps"))).toEqual([0, 2]);
  });
});

describe("a pipeline in words", () => {
  it("is one line", () => {
    expect(inWords(DEFAULTS)).toBe("Whole sentences of 500 characters, both searches, three passages sent");
    expect(inWords(having({ "cutting.by": "headings", "cutting.size": 1000, "searching.by": "words", "second_reading.by": "reader", "sent.characters": 3000, "steps.mode": "files_first" })))
      .toBe("Cut at headings, up to 1,000 characters, word search alone, the best ten read again, up to 3,000 characters sent, the three best files first");
  });

  it("counts what else differs from the site, so that nothing is left unsaid", () => {
    expect(inWords(having({ "answer.temperature": 0.2, "copies.exact": true }), DEFAULTS)).toBe("Whole sentences of 500 characters, both searches, three passages sent, and two other changes");
    // One that does nothing here is no change here.
    expect(inWords(having({ "answer.temperature": 0.2, "answer.max_tokens": 256, "copies.exact": true }), DEFAULTS, NEITHER)).toBe("Whole sentences of 500 characters, both searches, three passages sent, and one other change");
    expect(inWords(having({ "sent.count": 5 }), DEFAULTS)).toBe("Whole sentences of 500 characters, both searches, five passages sent");
  });

  it("makes no new passages for an overlap that a cut by meaning does not read", () => {
    const by = (way: string, overlap: number) => having({ "cutting.by": way, "cutting.overlap": overlap });
    expect(samePassages(by("meaning", 50), by("meaning", 80))).toBe(true);
    expect(samePassages(by("length", 50), by("length", 80))).toBe(false);
  });

  it("says what it changes, and nothing of a change that does nothing", () => {
    expect(changesInWords(DEFAULTS, having({ "cutting.size": 300, "sent.neighbours": 1 }))).toEqual(["Whole sentences of 300 characters", "One neighbor on each side sent too"]);
    expect(changesInWords(DEFAULTS, having({ "cutting.jump": 90, "searching.scale": "spread" }))).toEqual([]);
    expect(changesInWords(DEFAULTS, DEFAULTS)).toEqual([]);
  });

  it("counts what a mode may search beside the first time, as the server does", () => {
    const by = (mode: string, rounds: number) => inWords(having({ "steps.mode": mode, "steps.rounds": rounds }));
    expect(by("step_by_step", 2)).toMatch(/one search, and up to two more, step by step$/);
    expect(by("step_by_step", 1)).toMatch(/up to one more, step by step$/);
    expect(by("model_decides", 2)).toMatch(/searches as the chat model decides, in up to two turns$/);
  });

  // A setting that no phrase speaks of would change a pipeline without a word on the page.
  it.each(STAGES.flatMap(({ settings }) => settings).filter(({ kind }) => kind !== "part").map(({ id }) => id))("speaks of %s where it does something", (id) => {
    const where: Record<string, Record<string, unknown>> = {
      "cutting.deepest_heading": { "cutting.by": "headings" }, "cutting.jump": { "cutting.by": "meaning" }, "cutting.large.size": { "cutting.large": { size: 1500, swap: "most" } },
      "cutting.large.swap": { "cutting.large": { size: 1500, swap: "most" } }, "searching.scale": { "searching.merge": "score" }, "second_reading.reads": { "second_reading.by": "reader" },
      "sent.variety_among": { "sent.variety": 0.7 }, "steps.files": { "steps.mode": "files_first" }, "steps.rounds": { "steps.mode": "step_by_step" },
      "steps.hops": { "steps.mode": "names" }, "steps.good_enough": { "steps.mode": "look_again" },
    };
    const before = having(where[id] ?? {});
    const { kind, choices, least = 0, most } = settingOf(id);
    const now = valueAt(before, id);
    const other = kind === "switch" ? !now : kind === "choice" ? choices!.find((one) => one !== now) : kind === "list" ? [choices?.[0] ?? "pdf"] : kind === "pairs" ? { PTO: "paid time off" } : kind === "text" ? "other"
      : typeof now === "number" && now !== (most ?? 1) ? most ?? 1 : least + 1;
    expect(changesInWords(before, withValue(before, id, other)).length, `${id}: ${JSON.stringify(now)} to ${JSON.stringify(other)}`).toBeGreaterThan(0);
  });

  it("has a line for every stage", () => {
    for (const { id } of STAGES) expect(atStage(DEFAULTS, id)).toMatch(/^\p{Lu}/u);
    expect(atStage(having({ "cutting.by": "headings", "cutting.size": 1000 }), "cutting")).toBe("By headings, 1,000");
  });
});

describe("the presets", () => {
  it("are four, the first of them the site itself", () => {
    expect(PRESETS.map(({ name }) => name)).toEqual(["As the site does it", "Facts", "Long documents", "Careful"]);
    expect(pipelineOf(PRESETS[0], DEFAULTS, { offered: EVERYTHING })).toEqual(DEFAULTS);
  });

  it.each(PRESETS.slice(1))("“$name” changes what it says, and only within the range", (preset) => {
    const made = pipelineOf(preset, DEFAULTS, { offered: EVERYTHING });
    expect(insideRange(made)).toBe(made);
    expect(Object.keys(made).sort()).toEqual(Object.keys(DEFAULTS).sort());
    for (const { id } of STAGES.flatMap(({ settings }) => settings)) expect(() => valueAt(made, id)).not.toThrow();
    expect(changesInWords(DEFAULTS, made).length).toBeGreaterThan(1);
    expect(mostHere(settingOf("second_reading.reads"), made, { offered: EVERYTHING, hosted: true })).toBeGreaterThanOrEqual(made.second_reading.reads);
  });

  it("leave a setting alone that the chat model does not take, and list no line for it", () => {
    const careful = PRESETS.find(({ id }) => id === "careful")!;
    const lines = (server: { offered: ReadonlySet<string> }) => changesInWords(DEFAULTS, pipelineOf(careful, DEFAULTS, server));
    expect(lines({ offered: EVERYTHING })).toContain("Room for chance 0.2");
    expect(lines(NEITHER)).toEqual(lines({ offered: EVERYTHING }).filter((line) => line !== "Room for chance 0.2"));
    expect(pipelineOf(careful, DEFAULTS, NEITHER).answer).toEqual({ ...DEFAULTS.answer, say_where_from: true });
  });

  it("name what this server lacks for them", () => {
    const without = { offered: new Set([...EVERYTHING].filter((id) => id !== "second_reading.reader")), hosted: true };
    expect(PRESETS.map((preset) => lacking(preset, DEFAULTS, without))).toEqual([[], ["A second reader"], [], ["A second reader"]]);
  });
});

describe("the text of a trial cut", () => {
  const passage = (index: number, text: string, start: number, more: Partial<TriedPassage> = {}): TriedPassage =>
    ({ index, text, chars: text.length, start, end: start + text.replace(/\s/g, "").length, page: null, headings: [], large: null, ...more });

  it("holds what two passages share once, in shade at the end of the first", () => {
    const [first, second] = stretchesOf([passage(0, "Penguins eat fish. They swim well.", 0), passage(1, "They swim well. Some eat krill.", 16)]);
    expect([first.own, first.shared]).toEqual(["Penguins eat fish.", "They swim well."]);
    expect([second.own, second.shared]).toEqual(["Some eat krill.", ""]);
  });

  it("claims nothing shared where the places do not fit the words, as when cleaning wrote something in", () => {
    const [first, second] = stretchesOf([passage(0, "name: Ada. age: 36.", 0), passage(1, "name: Bob. age: 41.", 10)]);
    expect([first.shared, first.own, second.own]).toEqual(["", "name: Ada. age: 36.", "name: Bob. age: 41."]);
  });

  it("begins anew on another page and under another heading", () => {
    const stretches = stretchesOf([passage(0, "One.", 0, { page: 1 }), passage(1, "Two.", 4, { page: 2 }), passage(2, "Three.", 8, { page: 2 }), passage(3, "Four.", 14, { page: 2, headings: ["Care"] })]);
    expect(stretches.map(({ apart }) => apart)).toEqual([false, true, false, true]);
  });
});

it("says lengths of time as roughly as they are known", () => {
  expect([3, 32, 62, 130, 3700, 20_000].map(roughly)).toEqual(["a few seconds", "about 30 seconds", "about a minute", "about 2 minutes", "about an hour", "about 6 hours"]);
  expect([0.4, 41.2, 100, 40_000].map(until)).toEqual(["1 second", "42 seconds", "about 2 minutes", "about 11 hours"]);
});
