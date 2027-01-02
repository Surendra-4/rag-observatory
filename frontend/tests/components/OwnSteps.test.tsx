import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { countsOf, journeyOf, linesOf, summaryOf } from "@/components/ask/steps/making";
import { StepsThread } from "@/components/ask/steps/StepsThread";
import { withSources } from "@/components/ask/steps/throughAPipeline";
import type { ChosenStep, NarrowedStep, RoundsStep, SearchSteps, StepsSoFar } from "@/lib/api/steps";
import { NOT_RUN, STEPS } from "@/lib/learn/steps";
import { setWindow } from "../setup/window";
import { CAMELS, COLONIES, OTTERS, PENGUINS, everythingOn, followUp, followUpAnswer, followUpPrompt } from "../unit/penguins";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/ask" }));

const not = { ran: false, reason: "not_chosen" } as const;
const NONE = {
  narrowed: { ...not, by: [], searched: null, of: null } as NarrowedStep,
  chosen: { ...not, by: [], characters: 0, passages: [] } as ChosenStep,
  rounds: { ...not, mode: null, rounds: [], calls: 0, stopped: null } as RoundsStep,
};
const narrowed = (more: Partial<NarrowedStep> = {}): NarrowedStep => ({
  ran: true, reason: null, searched: 281, of: 412,
  by: [{ setting: "searching.only.kinds", count: 119 }, { setting: "copies.exact", count: 12 }, { setting: "question.route", count: 0 }], ...more,
});
const chosen: ChosenStep = {
  ran: true, reason: null, characters: 3140,
  by: [{ setting: "sent.variety", count: 1 }, { setting: "sent.neighbours", count: 1 }, { setting: "cutting.large", count: 1 }, { setting: "sent.order", count: 2 }],
  passages: [
    { chunk_id: PENGUINS, rank: 1, sent: "large", chars: 1500 }, { chunk_id: OTTERS, rank: 2, sent: "neighbours", chars: 1240 }, { chunk_id: COLONIES, rank: 3, sent: "passage", chars: 400 },
  ],
};
const rounds: RoundsStep = {
  ran: true, reason: null, mode: "step_by_step", calls: 2, stopped: "calls",
  rounds: [{ question: "What do penguins eat?", why: "It is the question itself.", new: 4 }, { question: "Where do krill live?", why: "The food is known, and not where it is from.", new: 0 }],
};
const through = (of: Partial<StepsSoFar>): StepsSoFar => ({ ...followUp, prompt: followUpPrompt, answer: followUpAnswer, ...NONE, ...of });
const show = (steps: StepsSoFar, searchOnly = false) => render(<StepsThread question="What do penguins eat?" steps={steps} standing="over" searchOnly={searchOnly} />).container;

const thread = () => screen.getByRole("list", { name: "Step by step" });
const rows = () => within(thread()).getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);
const row = (name: string) => within(thread()).getByText(name, { selector: "h3, h3 > button" }).closest("li")!;
const result = (name: string) => row(name).querySelector(".thread-result")?.textContent;
const look = (name: string) => {
  fireEvent.click(row(name).querySelector("h3 > button")!);
  return row(name).querySelector(".thread-panel")!;
};
const texts = (elements: Iterable<Element>) => [...elements].map((element) => element.textContent);
const FIVE = (["meaning_search", "word_search", "merge", "second_reading", "answer"] as const).map((id) => STEPS[id].name);

beforeAll(() => setWindow(1440));
beforeEach(() => window.localStorage.clear());

describe("the steps of a question through a pipeline", () => {
  it("stand where their work is done, each only where it did something", () => {
    show(through({ narrowed: narrowed(), chosen, rounds }));
    expect(rows()).toEqual(["What is searched", "Step by step", ...FIVE.slice(0, 4), "What is sent", FIVE[4]]);
  });

  it("have no rows where the pipeline does not use them, and one line says what there is to turn on", () => {
    const page = show(through({ narrowed: narrowed() }));
    expect(rows()).toEqual(["What is searched", ...FIVE]);
    expect(page).toHaveTextContent("Not part of this pipeline: searching in several steps and choosing what is sent (variety, neighbors, order). Turn them on in Build.");
    expect(page).not.toHaveTextContent("undefined");
  });

  it("are not there without a pipeline, nor is a word of them", () => {
    const page = show({ ...followUp, prompt: followUpPrompt, answer: followUpAnswer });
    expect(rows()).toEqual(FIVE);
    expect(page).not.toHaveTextContent(/pipeline|Build/);
  });

  it("go before what was kept where there is no answer", () => {
    show({ ...followUp, ...NONE, chosen }, true);
    expect(rows()).toEqual([...FIVE.slice(0, 4), "What is sent", STEPS.sent_on.name]);
  });
});

describe("what is searched", () => {
  it("says how many passages were searched, and what each setting left out, by the server’s numbers", () => {
    show(through({ narrowed: narrowed() }));
    expect(result("What is searched")).toBe("281 of 412 passages");
    const open = look("What is searched");
    expect(open).toHaveTextContent("Searched 281 of the 412 passages that you may read.Leaves passages out before either search looks at them. metadata filtering");
    expect(texts(open.querySelectorAll("dt"))).toEqual(["Only these kinds of file", "Exact copiesexact de-duplication", "Only the files that the question is aboutquery routing"]);
    expect(texts(open.querySelectorAll("dd"))).toEqual(["119 passages left out", "12 passages left out", "none left out"]);
    expect(within(open as HTMLElement).getByText("Change it in Build")).toHaveAttribute("href", "/build");
  });

  it("says how many files the pipeline has no passages of yet", () => {
    show(through({ narrowed: narrowed({ by: [], not_made: 1 }) }));
    const open = look("What is searched");
    expect(open).toHaveTextContent("1 file was not searched, because the passages of this pipeline are not made for it yet. Make them in Build.");
    expect(open.querySelector("dl")).toBeNull();
  });

  it("shows a setting that this page does not know by its own name, with its number", () => {
    show(through({ narrowed: narrowed({ by: [{ setting: "searching.only.moods", count: 7 }] }) }));
    const open = look("What is searched");
    expect([texts(open.querySelectorAll("dt")), texts(open.querySelectorAll("dd"))]).toEqual([["searching.only.moods"], ["7"]]);
  });
});

describe("several steps", () => {
  it("shows each search with its reason and what it brought, the calls, and why it stopped", () => {
    show(through({ rounds }));
    expect(result("Step by step")).toBe("2 searches");
    const open = look("Step by step");
    expect(open).toHaveTextContent("2 searches, with 2 calls to the chat model for it. It stopped there, because one question may take no more calls to the chat model.");
    expect(open).toHaveTextContent("Searches, reads, and searches again for what is still missing. multi-hop retrieval");
    expect(texts(open.querySelectorAll("ol > li"))).toEqual([
      "1What do penguins eat?It is the question itself.4 new passages", "2Where do krill live?The food is known, and not where it is from.Nothing new",
    ]);
    expect(open).not.toHaveTextContent("Time"); // a member is not told
  });

  it.each([
    ["files_first", "Files first", "hierarchical retrieval"], ["names", "Follow the names", "graph-assisted retrieval"], ["look_again", "Look again if it was poor", "corrective RAG"],
    ["model_decides", "The model decides", "agentic RAG"], ["a_later_one", "Several steps", "advanced modes"],
  ])("calls the mode %s by the name it has in Build", (mode, name, term) => {
    show(through({ rounds: { ...rounds, mode, calls: 0, stopped: "done", rounds: rounds.rounds.slice(0, 1), latency_ms: 12 } }));
    expect(result(name)).toBe("1 search");
    const open = look(name);
    expect(open).toHaveTextContent("1 search, with no call to the chat model for it.");
    expect(open).toHaveTextContent(term);
    expect(open).not.toHaveTextContent("It stopped");
    expect(open).toHaveTextContent("Time12 ms");
  });

  it("shows why the last one was the last, and never that a mode is done which was cut off", () => {
    const why = "The chat model read what was found, and asked for this next. The chat model took too long to say what to look for.";
    show(through({ rounds: { ...rounds, stopped: "done", rounds: [rounds.rounds[0], { ...rounds.rounds[1], why }] } }));
    const open = look("Step by step");
    expect(open).toHaveTextContent(why);
    expect(open).not.toHaveTextContent(/\bdone\b/i);
  });

  it.each([["not_now", "because the chat model had no call free."], ["failed", "because the chat model did not answer."]] as const)("says why it stopped where that is %s", (stopped, why) => {
    show(through({ rounds: { ...rounds, stopped } }));
    expect(look("Step by step")).toHaveTextContent(`It stopped there, ${why}`);
  });

  it("claims no search where the server names none", () => {
    show(through({ rounds: { ...rounds, rounds: [], calls: 1, stopped: "no_fit" } }));
    expect(result("Step by step")).toBeUndefined();
    expect(look("Step by step")).toHaveTextContent("With 1 call to the chat model for it. It stopped there, because what the chat model wrote back could not be used.");
  });
});

describe("what is sent", () => {
  it("shows what each setting did, and every passage as it stands in the prompt", () => {
    show(through({ chosen }));
    expect(result("What is sent")).toBe("3,140 characters");
    const open = look("What is sent");
    expect(open).toHaveTextContent("3 passages sent, 3,140 characters in all.");
    expect(texts(open.querySelectorAll("dt"))).toEqual(["Not the same thing twiceMMR", "Send the neighbors toosentence window", "Search small, send largeparent-child retrieval", "In what ordercontext ordering"]);
    expect(texts(open.querySelectorAll("dd"))).toEqual(["1 passage from further down", "1 with the text around it", "1 as the larger piece", "2 in another place"]);
    expect(texts(open.querySelectorAll("ol > li"))).toEqual([
      "1Penguins, passage 1the larger piece it was cut from, 1,500 characters", "2Otters, passage 1with the text around it, 1,240 characters", "3Colonies, passage 1as it was found, 400 characters",
    ]);
  });

  it("holds a passage that neither search had found, by what the sources say of it", () => {
    const { [OTTERS]: otters, ...passages } = followUp.passages;
    const steps = through({ chosen, passages, merge: { ...followUp.merge, passages: followUp.merge.passages.slice(0, 3) }, meaning_search: followUp.word_search as never, sent_on: { ...followUp.sent_on, passages: chosen.passages } });
    const source = { chunk_id: OTTERS, doc_id: otters.doc_id, document_name: "Otters.txt", chunk_index: 0, text: otters.text, hybrid_score: 0, rrf_score: 0, metadata: {} };
    expect(withSources(steps, [source]).passages[OTTERS]).toEqual(otters);
    expect(withSources(followUp, [{ ...source, chunk_id: "other" }])).toBe(followUp); // as the site does it, nothing is put in
  });
});

describe("the usual steps, where a pipeline takes them another way", () => {
  it("say that it is the pipeline’s choice what does not run, and not the admin’s", () => {
    const page = show(through({}));
    expect(result(STEPS.second_reading.name)).toBe("Did not run. This pipeline does not use it.");
    fireEvent.click(page.querySelector("summary")!);
    expect(page).toHaveTextContent("Reword the question: did not run. This pipeline does not use it.");
    expect(page).not.toHaveTextContent("The admin can turn it on");
  });

  it("name the searches of a mode, and tell only of the one that was merged", () => {
    const later = (step: typeof followUp.meaning_search | typeof followUp.word_search, kind: string) => ({ ...step.lists[0], label: `${kind}:round_2`, query: "Where do krill live?", passages: step.lists[0].passages.slice(0, 2) });
    show(through({
      rounds,
      meaning_search: { ...followUp.meaning_search, lists: [followUp.meaning_search.lists[0], later(followUp.meaning_search, "vector"), { ...later(followUp.meaning_search, "vector"), label: "vector:round_2_variant_1", query: "Krill, where?" }] },
      word_search: { ...followUp.word_search, lists: [followUp.word_search.lists[0], later(followUp.word_search, "bm25")] },
      merge: { ...followUp.merge, of_search: 2 },
      second_reading: { ...followUp.second_reading, ran: true, reason: null, of_search: 2, problem: "The chat model had no call left for the first search.", model: "talker", passages: followUp.merge.passages.slice(0, 2), kept: 2 },
    }));
    const options = (open: Element) => texts(within(open as HTMLElement).getByLabelText<HTMLSelectElement>("Searched for").options);
    expect(options(look(STEPS.meaning_search.name))).toEqual(["First search: What do penguins eat?", "Second search: Where do krill live?", "Second search, other wording: Krill, where?"]);
    const merge = look(STEPS.merge.name);
    expect(options(merge)).toEqual(["Second search: Where do krill live?", "Second search, other wording: Krill, where?"]);
    expect(merge).toHaveTextContent("Of the second search, the last that found something.");
    expect(merge).toHaveTextContent("Two of the 3 lists, and what all of them made");
    const second = look(STEPS.second_reading.name);
    expect(second).toHaveTextContent("Of the second search, the last that found something.");
    expect(second).toHaveTextContent("The chat model had no call left for the first search.");
  });

  it("say of a search and of other wordings that the pipeline does without them", () => {
    const without = { ran: false, reason: "not_chosen" } as const;
    const page = show(through({
      word_search: { ...followUp.word_search, ...without, lists: [] }, question: { ...followUp.question, reworded: { ...followUp.question.reworded, ...without } },
      meaning_search: { ...followUp.meaning_search, ...without, lists: [] }, merge: { ...followUp.merge, ran: false, reason: "nothing_found", passages: [] },
    }));
    expect(result(STEPS.meaning_search.name)).toBe("Did not run. This pipeline does not use it.");
    fireEvent.click(page.querySelector("summary")!);
    expect(page).toHaveTextContent("Reword the question: did not run. This pipeline does not use it.");
  });

  it("say why the chat model did not sort the passages, in the server’s sentence", () => {
    show(through({ second_reading: { ...followUp.second_reading, ran: false, reason: "not_sent", problem: "The chat model’s reply did not fit, so the order stayed as it was." } }));
    expect(result(STEPS.second_reading.name)).toBe("Did not run. The chat model’s reply did not fit, so the order stayed as it was.");
  });

  it("hold two searches for the same words apart, though they have one name", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const second = (step: typeof followUp.meaning_search | typeof followUp.word_search) => ({ ...step.lists[0], query: "What do penguins eat?", passages: step.lists[0].passages.slice(-1).map((one) => ({ ...one, rank: 1 })) });
    const page = show(through({
      meaning_search: { ...followUp.meaning_search, lists: [followUp.meaning_search.lists[0], second(followUp.meaning_search)] },
      word_search: { ...followUp.word_search, lists: [followUp.word_search.lists[0], second(followUp.word_search)] },
      question: { ...followUp.question, reworded: { ...followUp.question.reworded, ran: true, reason: null, phrasings: ["The same.", "The same."], errors: ["The reply did not fit.", "The model failed."] } },
    }));
    const pick = (name: string) => {
      const open = within(look(name) as HTMLElement);
      const list = open.getByLabelText<HTMLSelectElement>("Searched for");
      expect([...list.options].map(({ value }) => value)).toEqual(["0", "1"]);
      fireEvent.change(list, { target: { value: "1" } });
      return open;
    };
    expect(pick(STEPS.meaning_search.name).getAllByRole("listitem")).toHaveLength(1);
    expect(pick(STEPS.word_search.name).getAllByRole("listitem")).toHaveLength(1);
    expect(pick(STEPS.merge.name).getByRole("figure", { name: "How the two searches were merged" })).toHaveTextContent("Word search");
    fireEvent.click(page.querySelector("summary")!);
    expect(page).toHaveTextContent("What did not work: The reply did not fit; The model failed.");
    expect(errors.mock.calls.filter(([said]) => String(said).includes("same key"))).toEqual([]);
    errors.mockRestore();
  });

  it("say which search a pipeline has alone, and that there was nothing to merge", () => {
    const steps = through({
      meaning_search: { ...followUp.meaning_search, ran: false, reason: "nothing_to_read", lists: [] },
      merge: { ...followUp.merge, passages: followUp.merge.passages.slice(0, 3).map((one) => ({ ...one, ranks: { "bm25:original": one.rank } })) },
    });
    show(steps);
    expect(result(STEPS.meaning_search.name)).toBe("Did not run. This pipeline searches by words alone.");
    expect(result(STEPS.merge.name)).toBe("Did not run. Only one search ran, so there was nothing to merge.");
    expect(countsOf(steps, { among: 4, cited: 1 })).toBe("Searched 4 passages: 3 by words, sent 2 to the model, 1 cited in the answer");
    expect(journeyOf(PENGUINS, steps)).toBe("1st in word search, then kept as passage 1.");
  });

  it("do not work out a score from places where the lists were merged by score", () => {
    const steps = through({ merge: { ...followUp.merge, passages: followUp.merge.passages.map((one, i) => ({ ...one, score: 0.91 - i / 10 })) } });
    show(steps);
    const open = look(STEPS.merge.name);
    expect(open).toHaveTextContent("from their scores brought to one scale. weighted score fusion");
    expect(open).not.toHaveTextContent("1 / (60 + place)");
    expect(open).not.toHaveTextContent("RRF");
  });

  it("explain the merge by places as ever where it was one", () => {
    show(through({}));
    const open = look(STEPS.merge.name);
    expect(open).toHaveTextContent(STEPS.merge.what);
    expect(open).toHaveTextContent("1 / (60 + place)");
    expect(open).toHaveTextContent("This pipeline has its own. Change it in Build.");
    expect(open).not.toHaveTextContent("which the admin can change");
  });

  it("offer no map for passages that are not the library’s", () => {
    const own = (id: string) => `${id}:89abcdef`;
    const renamed = JSON.parse([PENGUINS, COLONIES, CAMELS, OTTERS].reduce((text, id) => text.replaceAll(id, own(id)), JSON.stringify(followUp))) as SearchSteps;
    const { unmount } = render(<StepsThread question="q" steps={{ ...renamed, ...NONE }} standing="over" />);
    expect(look(STEPS.meaning_search.name)).not.toHaveTextContent("Show the map");
    unmount();
    show(through({}));
    expect(look(STEPS.meaning_search.name)).toHaveTextContent("Show the map");
  });

  it("say that the pipeline left nothing, where it did", () => {
    const nothing = { ran: false, reason: "nothing_to_read" } as const;
    const steps = through({ narrowed: narrowed({ searched: 0, of: 412 }), meaning_search: { ...followUp.meaning_search, ...nothing, lists: [] }, word_search: { ...followUp.word_search, ...nothing, lists: [] }, merge: { ...followUp.merge, ...nothing, passages: [] } });
    expect(linesOf({ question: "q", steps, standing: "over" }).meaning_search).toEqual({ status: "skipped", said: "This pipeline left no passage to search." });
    expect(summaryOf({ question: "q", steps, standing: "over" })).toBe("This pipeline left no passage to search.");
  });

  it("are word for word what they were without a pipeline", () => {
    for (const steps of [followUp, everythingOn]) {
      const making = { question: "q", steps, standing: "over" } as const;
      expect(JSON.stringify([linesOf(making), summaryOf(making), countsOf(steps, { among: 4, cited: 0 })])).not.toMatch(/pipeline/);
    }
    expect(linesOf({ question: "q", steps: followUp, standing: "over" }).second_reading).toEqual({ status: "skipped", said: NOT_RUN.switched_off });
  });
});
