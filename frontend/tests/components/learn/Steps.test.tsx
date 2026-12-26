import { readFileSync } from "node:fs";
import path from "node:path";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { stepAnchor } from "@/components/learn/anchors";
import { ServerFacts, rewordingName, rewordingsAdd } from "@/components/learn/ServerFacts";
import { Steps } from "@/components/learn/Steps";
import type { StudySetup } from "@/lib/api/study";
import { pageWith } from "@/lib/learn/addresses";
import { ANSWER_STEPS, FILE_STEPS, STEPS } from "@/lib/learn/steps";
import { learnHref } from "@/lib/learn/terms";
import { SETUP, at } from "./stage";

const ALL = [...FILE_STEPS, ...ANSWER_STEPS];

describe("the pipeline", () => {
  it("is there step by step, in the server's order, each with what it does and the way to the chapter that tells it", () => {
    render(<><Steps section="file" steps={FILE_STEPS} /><Steps section="question" steps={ANSWER_STEPS} /></>);
    for (const [part, steps] of [["file", FILE_STEPS], ["question", ANSWER_STEPS]] as const) {
      expect([...at(part).querySelectorAll("h3")].map((name) => name.textContent)).toEqual(steps.map((id) => STEPS[id].name));
    }
    for (const id of ALL) {
      expect(at(stepAnchor(id))).toHaveTextContent(STEPS[id].what);
      expect(at(stepAnchor(id)).querySelector("a")).toHaveAttribute("href", learnHref(stepAnchor(id)));
    }
    expect(ALL.filter((id) => !pageWith(stepAnchor(id)))).toEqual([]);
  });
});

/** What the chapters show beside each step, all of it at once. */
const open = (setup: StudySetup = SETUP) => render(<>{ALL.map((id) => <div key={id} id={`facts-${id}`}><ServerFacts id={id} server={{ setup }} /></div>)}</>);
const fact = (id: string, label: string) => within(at(`facts-${id}`)).getByText(label, { selector: "dt" }).nextElementSibling!.textContent;

describe("the numbers of the reader's server", () => {
  it("stand with the steps they steer", () => {
    open();
    const FACTS = [
      ["read", "Largest file", "44 MB"], ["read", "Text in image files", "read"],
      ["cut", "Passage size", "640 characters"], ["cut", "Overlap", "90 characters"],
      ["embed", "Model", "small-reader-v9"], ["embed", "Numbers per vector", "512"], ["embed", "Scaled to length 1", "yes"],
      ["store", "Passages per person", "4,321"], ["store", "Passages in all", "no limit"],
      ["restated", "Chat model", "talker-2"], ["reworded", "It adds", "other wordings and imagined answers"], ["question_vector", "Model", "small-reader-v9"],
      ["meaning_search", "Passages it hands on", "23"], ["word_search", "Passages it hands on", "23"], ["merge", "Merging constant", "35"],
      ["second_reading", "Model", "second-reader"], ["sent_on", "Passages kept", "7"], ["prompt", "Passages in it", "7"],
      ["answer", "Chat model", "talker-2"], ["answer", "Provider", "Somebody"],
    ];
    expect(FACTS.map(([id, label]) => [id, label, fact(id, label)])).toEqual(FACTS);
    expect(screen.queryByText("Left out")).toBeNull();
  });

  it("name every way of rewording that the server knows, and say so of one that is newer than the page", () => {
    const known = readFileSync(path.resolve(__dirname, "../../../../src/config.py"), "utf8").match(/^ {4}strategies: List\[Literal\[(.+?)\]\]/m)![1].split(", ").map((name) => JSON.parse(name));
    expect(known.map(rewordingName)).toEqual(["Other wordings", "Imagined answer"]);
    expect(rewordingName("step_back")).toBe("A way of rewording this page does not know yet");
    expect(rewordingsAdd([])).toBe("");
    const { search } = SETUP;
    open({ ...SETUP, search: { ...search, question_rewriting: { ...search.question_rewriting, methods: ["hyde", "step_back"] } } });
    expect(fact("reworded", "It adds")).toBe("imagined answers and a way of rewording this page does not know yet");
  });

  it("give way to the server's own reason where it leaves a step out", () => {
    const left_out: StudySetup["left_out"] = [
      { step: "text_in_pictures", reason: "not_installed", why: "The magnifying glass is broken." },
      { step: "question_rewriting", reason: "switched_off", why: "The admin prefers plain questions." },
      { step: "second_reading", reason: "switched_off", why: "One reading has to do." },
      { step: "answer", reason: "no_chat_model", why: "Nobody has chosen a chat model." },
    ];
    open({ ...SETUP, chat_model: null, left_out });
    const LEFT_OUT = {
      reworded: "The admin prefers plain questions.", second_reading: "One reading has to do.",
      restated: "Nobody has chosen a chat model.", prompt: "Nobody has chosen a chat model.", answer: "Nobody has chosen a chat model.",
    };
    for (const [id, why] of Object.entries(LEFT_OUT)) {
      expect(within(at(`facts-${id}`)).getByText("Left out").parentElement).toHaveTextContent(`Left out${why}`);
      expect(at(`facts-${id}`).querySelector("dt")).toBeNull();
    }
    expect(screen.getAllByText("Left out")).toHaveLength(Object.keys(LEFT_OUT).length);
    // Files are still read, only not what is in pictures.
    expect(fact("read", "Text in image files")).toBe("not read");
    expect(at("facts-read")).toHaveTextContent("The magnifying glass is broken.");
  });
});
