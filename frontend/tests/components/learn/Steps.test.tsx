import { readFileSync } from "node:fs";
import path from "node:path";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { stepAnchor } from "@/components/learn/anchors";
import { rewordingName, rewordingsAdd } from "@/components/learn/ServerFacts";
import { Steps } from "@/components/learn/Steps";
import type { StudySetup } from "@/lib/api/study";
import type { UseSetup } from "@/lib/hooks/useSetup";
import { ANSWER_STEPS, FILE_STEPS, STEPS } from "@/lib/learn/steps";
import { NOWHERE, READERS, SETUP, at, isOpen, linkIn } from "./stage";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => READERS.member }));

const ALL = [...FILE_STEPS, ...ANSWER_STEPS];

function open(said: Partial<UseSetup> = {}) {
  const server: UseSetup = { setup: SETUP, loading: false, error: null, reload: () => {}, ...said };
  render(
    <>
      <Steps section="file" steps={FILE_STEPS} server={server} arrival={NOWHERE} />
      <Steps section="question" steps={ANSWER_STEPS} server={server} arrival={NOWHERE} />
    </>,
  );
}

const step = (id: string) => at(stepAnchor(id));
const fact = (id: string, label: string) => within(step(id)).getByText(label, { selector: "dt" }).nextElementSibling!.textContent;

describe("the pipeline", () => {
  it("tells both halves in the server's order, every step open", () => {
    open();
    for (const [part, steps] of [["file", FILE_STEPS], ["question", ANSWER_STEPS]] as const) {
      expect([...at(part).querySelectorAll("h3")].map((name) => name.textContent)).toEqual(steps.map((id) => STEPS[id].name));
    }
    expect(ALL.filter((id) => !isOpen(step(id)))).toEqual([]);
  });

  it("says of every step what it does, its setting, what to try and when it is left out, under the words of the rooms", () => {
    open();
    for (const id of ALL) {
      const { what, how, setting, look, leftOut } = STEPS[id];
      const texts = [what, how, `Setting${setting}`, `Try thisLook at ${look.charAt(0).toLowerCase()}${look.slice(1)}`, ...(leftOut ? [leftOut] : [])];
      for (const text of texts) expect(step(id)).toHaveTextContent(text.replaceAll("\u00a0", " ")); // as the matcher reads the page
    }
  });

  it("has no pill that repeats the name before it", () => {
    open();
    const pill = (id: string) => step(id).querySelector("h3")!.parentElement!.querySelector("button[aria-haspopup]")?.textContent;
    expect([pill("prompt"), pill("cut"), pill("word_search")]).toEqual([undefined, "chunking", "BM25"]);
  });

  it("keeps the server's numbers and the words to know in one block, so that neither pushes the text beside it apart", () => {
    open();
    for (const id of ["cut", "merge", "answer"] as const) {
      const beside = within(step(id)).getByText("Words to know").parentElement!.parentElement!;
      expect(within(beside).getByText("On this server")).toBeInTheDocument();
      expect(beside).not.toHaveTextContent(STEPS[id].setting);
    }
  });

  it("leads from every step to where the reader sees it happen to their own files", () => {
    open();
    const places = (id: string, name: string) => linkIn(step(id), name).getAttribute("href");
    for (const id of ["read", "cut", "store"]) expect(places(id, "See your passages")).toBe("/files");
    for (const id of ["embed", "question_vector"]) expect(places(id, "See your vectors")).toBe("/indexes");
    for (const id of ANSWER_STEPS.filter((one) => one !== "question_vector")) expect(places(id, "Ask and open the steps")).toBe("/ask");
  });

  it("draws the merge with the sums its explanation gives", () => {
    open();
    const example = within(step("merge")).getByRole("figure", { name: "How two made-up lists are merged" });
    for (const [passage, sum, score] of [["Passage A", "1/65 + 1/65", "0.031"], ["Passage B", "1/61", "0.016"]]) {
      expect(example).toHaveTextContent(`${passage}${sum} = ${score}`);
      expect(STEPS.merge.how).toContain(`(${score})`);
    }
  });
});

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
    open({ setup: { ...SETUP, search: { ...search, question_rewriting: { ...search.question_rewriting, methods: ["hyde", "step_back"] } } } });
    expect(fact("reworded", "It adds")).toBe("imagined answers and a way of rewording this page does not know yet");
  });

  it("have their places before the server has answered", () => {
    open({ setup: null, loading: true });
    expect(fact("cut", "Passage size")).toBe("");
    expect(step("cut").querySelectorAll(".waiting")).toHaveLength(2);
  });

  it("are not waited for once they failed to come", () => {
    open({ setup: null, error: new Error("The server is starting.") });
    expect(screen.queryByText("On this server")).toBeNull();
    expect(step("cut")).toHaveTextContent(STEPS.cut.how);
  });

  it("give way to the server's own reason where it leaves a step out", () => {
    const left_out: StudySetup["left_out"] = [
      { step: "text_in_pictures", reason: "not_installed", why: "The magnifying glass is broken." },
      { step: "question_rewriting", reason: "switched_off", why: "The admin prefers plain questions." },
      { step: "second_reading", reason: "switched_off", why: "One reading has to do." },
      { step: "answer", reason: "no_chat_model", why: "Nobody has chosen a chat model." },
    ];
    open({ setup: { ...SETUP, chat_model: null, left_out } });
    const LEFT_OUT = {
      reworded: "The admin prefers plain questions.", second_reading: "One reading has to do.",
      restated: "Nobody has chosen a chat model.", prompt: "Nobody has chosen a chat model.", answer: "Nobody has chosen a chat model.",
    };
    for (const [id, why] of Object.entries(LEFT_OUT)) {
      expect(within(step(id)).getByText("Left out").parentElement).toHaveTextContent(`Left out${why}`);
      expect(step(id).querySelector("dt")).toBeNull();
    }
    expect(screen.getAllByText("Left out")).toHaveLength(Object.keys(LEFT_OUT).length);
    // Files are still read, only not what is in pictures.
    expect(fact("read", "Text in image files")).toBe("not read");
    expect(step("read")).toHaveTextContent("The magnifying glass is broken.");
  });
});
