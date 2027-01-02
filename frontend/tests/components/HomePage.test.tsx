import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import libraryFile from "@/content/example/library.json";
import questionsFile from "@/content/example/questions.json";
import { POSTS } from "@/content/findings";
import { PENDING_QUESTION } from "@/lib/ask/pendingQuestion";
import type { ExampleQuestion } from "@/lib/example/types";
import { GLOSSARY } from "@/lib/learn/glossary";
import { ANSWER_STEPS, STEPS } from "@/lib/learn/steps";
import { readable } from "@/lib/utils/evidence";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { inPrint } from "@/components/home/Example";
import { FOUND } from "@/components/home/found";
import { REMARKS } from "@/components/home/remarks";
import { REPO } from "@/components/layout/SiteFooter";

const mocks = vi.hoisted(() => ({ status: "anonymous", load: null as null | (() => Promise<unknown>) }));

vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ push: () => {}, replace: () => {} }) }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ status: mocks.status, ready: true, user: mocks.status === "authenticated" ? { id: "u", email: "sam@example.com", name: "Sam" } : null, accountDeleted: false }) }));
// The counting of pages has a test of its own, as has the note about it, and both would ask the server here.
vi.mock("@/components/layout/useCountedPages", () => ({ useCountedPages: () => {} }));
vi.mock("@/components/layout/UsageNotice", () => ({ UsageNotice: () => null }));
// The questions that do not come with the page. A test can keep them back, or make them fail.
vi.mock("@/components/home/answered", async (original) => {
  const real = await original<typeof import("@/components/home/answered")>();
  return { ...real, allAnswered: () => mocks.load?.() ?? real.allAnswered() };
});

import HomePage from "@/app/page";
import { AppFrame } from "@/components/layout/AppFrame";
import { setToken } from "@/lib/auth/token";
import { expectAccessible } from "../setup/accessible";

/** The page with what the frame puts around it: the header, the place it stands in, and its foot. */
const InFrame = () => <AppFrame><HomePage /></AppFrame>;

const questions = questionsFile as unknown as ExampleQuestion[];
const [food, sleep, voyager, water, stars] = questions;

/** Every request to a server, of any kind. */
let requests: string[];
let scrolledTo: Element[];

// So that no test waits for it to be read for the first time, which takes a busy machine a while.
beforeAll(async () => { await import("@/components/home/ExampleThread"); }, 60_000);

beforeEach(() => {
  mocks.status = "anonymous";
  mocks.load = null;
  window.sessionStorage.clear();
  window.localStorage.clear();
  requests = [];
  scrolledTo = [];
  vi.stubGlobal("fetch", (address: string) => { requests.push(address); return Promise.reject(new Error("no server")); });
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) { scrolledTo.push(this); });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// By id, label and text: a search by role goes through every element of this long page, and all of them together took
// seconds a test. That they have the right roles is what the first test looks at.
const example = () => within(document.getElementById("example") as HTMLElement);
const chip = ({ question }: ExampleQuestion) => example().getByLabelText(new RegExp(`: ${question.replace(/[?]/g, "\\?")}$`));
const numbers = () => example().getAllByLabelText(/^Passage \d, /, { selector: "button" });
const references = () => within(example().getByLabelText("Sources")).getAllByRole("button");
const passage = (n: number) => document.getElementById(`passage-${n}`);
/** What is marked in the passage that is open, without the stop at its end. */
const markedOn = (n: number) => passage(n)?.querySelector("mark")?.textContent?.replace(/[.\s]+$/, "");
const field = () => screen.getByLabelText<HTMLTextAreaElement>("Your question");
const choose = async (question: ExampleQuestion) => {
  fireEvent.click(chip(question));
  await waitFor(() => expect(answered(question)).not.toBeNull());
};
const type = (text: string) => {
  fireEvent.change(field(), { target: { value: text } });
  fireEvent.click(field().form?.querySelector("button") as HTMLElement);
};
/** The answer on the card, in print: with its numbers. */
const answered = ({ answer, steps }: ExampleQuestion) => {
  const words = inPrint(answer, steps.sent_on.passages.length).join("");
  return example().queryByText((_, element) => element?.tagName === "P" && element.getAttribute("dir") === "auto" && element.textContent === words);
};
/** Opens the steps, or closes them. Those that open come after the press, and take the place of the ones that the page is served with. */
const showSteps = async () => {
  fireEvent.click(example().getByText("How this answer was made", { selector: "button" }));
  await waitFor(() => expect(example().getByText(STEPS.merge.name, { selector: "button" })).toBeInTheDocument(), { timeout: 20_000 });
};
const thread = () => document.querySelector(".thread");
const step = (id: (typeof ANSWER_STEPS)[number]) => {
  const toggle = example().getByText(STEPS[id].name, { selector: "button" });
  return { toggle, whole: within(toggle.closest("li") as HTMLElement) };
};
const first = (search: "meaning" | "word") => example().getByLabelText(`First in ${search} search`);

const titleOf = (question: ExampleQuestion, id: string) => libraryFile.documents.find(({ doc_id }) => doc_id === question.steps.passages[id].doc_id)?.title;

describe("the title page", () => {
  it("says what one learns here, and has one thing to do first: the example, on this page and without an account", () => {
    render(<HomePage />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Learn how AI finds its answers.");
    expect(screen.getByRole("link", { name: "Start with the example" })).toHaveAttribute("href", "#example");
    expect(screen.getByRole("region", { name: "The built-in example" })).toHaveAttribute("id", "example");
  });

  it("gives someone who is not signed in the whole example: it is built into the site and asks no server for any file", () => {
    render(<HomePage />);
    expect(mocks.status).toBe("anonymous");
    const region = within(screen.getByRole("region", { name: "The built-in example" }));
    expect(region.getByRole("heading", { name: food.question })).toBeInTheDocument();
    expect(region.getAllByRole("button", { name: /^Passage \d, / })).toHaveLength(3);
    expect(references()).toHaveLength(3);
    expect(requests.filter((address) => /\/(documents|files|ask|search)\b/.test(address))).toEqual([]);
  });

  it("has a question already asked, its answer with numbers, and its sources as references", () => {
    render(<HomePage />);
    const region = within(screen.getByRole("region", { name: "The built-in example" }));
    expect(region.getByRole("heading", { name: food.question })).toBeInTheDocument();
    expect(answered(food)).not.toBeNull();
    expect(within(region.getByRole("group", { name: "Questions to try" })).getAllByRole("button")).toEqual(questions.map(chip));
    expect(questions.map((question) => chip(question).textContent)).toEqual(["Food", "Sleep", "Voyager", "Water", "Stars"]);
    expect(region.getAllByRole("button", { name: /^Passage \d, / })).toEqual(numbers());
    expect(numbers().map((number) => number.textContent)).toEqual(["1", "2", "3"]);
    expect(references().map((reference) => reference.textContent)).toEqual(["Source 11From the Earth to the Moonpassage 58", "Source 22From the Earth to the Moonpassage 59", "Source 33Apollo 11 Mission Reportpassage 6"]);
  });

  it("says of the example only what is so", () => {
    render(<HomePage />);
    expect(libraryFile.documents).toHaveLength(4);
    expect(example().getByText((_, element) => element?.tagName === "P" && element.textContent === `From the built-in example: four files, ${libraryFile.count} passages.`)).toBeInTheDocument();
    expect(screen.getByText(/with four files in place: Galileo’s notes, a Jules Verne novel, the Apollo 11 report and a table of launches\./)).toBeInTheDocument();
    expect(screen.getByText("Ten passages by meaning, ten by words, the two lists merged, ten read again, three sent on.")).toBeInTheDocument();
    // Of every question, not of the first alone: the two lists share passages, so the merge holds twenty for one question and fewer for the others.
    const merged: number[] = [];
    for (const { steps: { meaning_search, word_search, merge, second_reading, sent_on } } of questions) {
      expect([meaning_search.lists[0], word_search.lists[0], second_reading, sent_on].map(({ passages }) => passages.length)).toEqual([10, 10, 10, 3]);
      merged.push(merge.passages.length);
    }
    expect(merged).toEqual([20, 17, 18, 18, 17]);
  });

  it("explains the word in its name in the words of the glossary, and leads there", () => {
    render(<HomePage />);
    expect(screen.getByRole("heading", { name: "What is RAG?" }).nextElementSibling).toHaveTextContent(GLOSSARY.rag.definition);
    expect(screen.getByRole("link", { name: "RAG in the glossary" })).toHaveAttribute("href", "/learn/glossary#rag");
  });
});

describe("an answer in print", () => {
  it("has its numbers before the stop, and an apostrophe for a straight one", () => {
    expect(inPrint("It's small [1]. Two ran on [2][3], and one [1].", 3)).toEqual(["It’s small", 1, ". Two ran on", 2, 3, ", and one", 1, "."]);
    expect(inPrint("Nothing to cite here.", 3)).toEqual(["Nothing to cite here."]);
  });

  it.each(questions)("loses no word and no number: $question", ({ answer }) => {
    const flat = (text: string) => text.replace(/[\s[\]]+/g, "").replace(/'/g, "’");
    expect(flat(inPrint(answer, 3).join(""))).toBe(flat(answer));
  });
});

describe("another of the five questions", () => {
  it.each(questions.slice(1))("changes everything: $question", async (question) => {
    render(<HomePage />);
    await showSteps();
    fireEvent.click(step("merge").toggle);
    await choose(question);
    expect(example().getByText(question.question, { selector: "h2" })).toBeInTheDocument();
    expect(answered(food)).toBeNull();
    expect(chip(question)).toHaveAttribute("aria-pressed", "true");
    expect(chip(food)).toHaveAttribute("aria-pressed", "false");
    const { sent_on, passages, merge, meaning_search } = question.steps;
    expect(references().map((reference) => reference.querySelector("cite")?.textContent)).toEqual(sent_on.passages.map(({ chunk_id }) => titleOf(question, chunk_id)));
    sent_on.passages.forEach(({ chunk_id }, i) => expect(references()[i]).toHaveTextContent(new RegExp(`passage ${(passages[chunk_id].chunk_index ?? 0) + 1}$`)));
    expect(step("merge").toggle).toHaveAccessibleDescription(new RegExp(`^${merge.passages.length} passages, `));
    expect(within(first("meaning")).getAllByRole("listitem")[0]).toHaveTextContent(titleOf(question, meaning_search.lists[0].passages[0].chunk_id) as string);
    expect(step("merge").whole.getByText(REMARKS[question.id])).toBeVisible();
    expect(step("merge").whole.queryByText(REMARKS.food)).toBeNull();
  });

  it.each(questions)("shows in each passage the words the answer rests on, and marks none that it does not name: $question", async (question) => {
    render(<HomePage />);
    if (question !== food) await choose(question);
    for (const n of [1, 2, 3]) {
      fireEvent.click(references()[n - 1]);
      const quotes = question.citations.filter((citation) => citation.rank === n).map(({ quote }) => quote);
      const marked = markedOn(n);
      if (!quotes.length) {
        expect(marked).toBeUndefined();
        expect(passage(n)).toHaveTextContent("The answer does not cite this one.");
        expect(references()[n - 1]).toHaveTextContent(`Source ${n}, not cited`);
      } else expect(quotes.filter((quote) => marked && (marked.includes(quote) || quote.includes(marked))), `${n}: ${marked}`).not.toEqual([]);
    }
  });

  it.each(questions)("marks the same whole sentence in the lists of the searches as in the passage: $question", async (question) => {
    render(<HomePage />);
    if (question !== food) await choose(question);
    await showSteps();
    fireEvent.click(step("merge").toggle);
    const { sent_on, passages } = question.steps;
    for (const [search, { lists: [list] }] of [["meaning", question.steps.meaning_search], ["word", question.steps.word_search]] as const) {
      within(first(search)).getAllByRole("listitem").forEach((item, i) => {
        const id = list.passages[i].chunk_id;
        const cited = question.citations.some(({ chunk_id }) => chunk_id === id);
        const marked = item.querySelector("mark")?.textContent;
        if (!cited) return expect(marked, passages[id].text).toBeUndefined();
        const n = sent_on.passages.findIndex(({ chunk_id }) => chunk_id === id) + 1;
        if (!passage(n)) fireEvent.click(references()[n - 1]);
        expect(marked).toBe(passage(n)?.querySelector("mark")?.textContent);
        expect(marked).toMatch(/^[A-Z].*(?:[.!?]|\| [^|]+)$/); // a sentence, or a row of the table
      });
    }
  });

  it("is on its way before anyone asks for it", async () => {
    const load = vi.fn(() => Promise.resolve(questions));
    mocks.load = load;
    render(<HomePage />);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  });

  it("arrives in the order it was made, anew each time, while the first look stands still", async () => {
    render(<HomePage />);
    await showSteps();
    const arrivals = () => [...document.querySelectorAll<HTMLElement>("#example .rise")];
    const steps = () => [...(thread()?.querySelectorAll<HTMLElement>(".rise") ?? [])].map((part) => parseInt(part.style.animationDelay));
    expect(arrivals()).toEqual([]);
    await choose(voyager);
    expect(steps()).toHaveLength(8);
    expect(steps()).toEqual([...steps()].sort((a, b) => a - b));
    const before = arrivals();
    await choose(sleep);
    expect(arrivals().length).toBeGreaterThan(0);
    expect(arrivals().filter((part) => before.includes(part))).toEqual([]);
  });

  it("leaves open what was open, on the new question", async () => {
    render(<HomePage />);
    await showSteps();
    fireEvent.click(step("word_search").toggle);
    const best = () => step("word_search").whole.getByLabelText("Passages, best score first").children[0];
    expect(best()).toHaveTextContent("Apollo 11 Mission Report");
    await choose(voyager);
    expect(step("word_search").toggle).toHaveAttribute("aria-expanded", "true");
    expect(best()).toHaveTextContent("Space missions, 1957 to 2026");
  });

  it("says of a passage that both searches put among their first where the other one has it", async () => {
    render(<HomePage />);
    await showSteps();
    fireEvent.click(step("merge").toggle);
    await choose(voyager);
    expect(within(first("meaning")).getAllByRole("listitem")[1]).toHaveTextContent("3rd by words too");
    expect(within(first("word")).getAllByRole("listitem")[2]).toHaveTextContent("2nd by meaning too");
    expect(first("word")).not.toHaveTextContent(/by words too/);
  });

  it("is the last one chosen, when two were chosen quickly", async () => {
    const waiting: Array<(all: unknown) => void> = [];
    mocks.load = () => new Promise((answer) => waiting.push(answer));
    render(<HomePage />);
    fireEvent.click(chip(sleep));
    fireEvent.click(chip(water));
    expect(document.querySelector("#example [aria-busy]")).not.toBeNull();
    expect(chip(water)).toHaveAttribute("aria-pressed", "true");
    await act(async () => { waiting.reverse().forEach((answer) => answer(questions)); });
    expect(answered(water)).not.toBeNull();
    expect(chip(sleep)).toHaveAttribute("aria-pressed", "false");
    expect(document.querySelector("#example [aria-busy]")).toBeNull();
  });

  it("that does not load says so, keeps the answer on the page, and can be chosen again", async () => {
    const [logged, offline] = [vi.spyOn(console, "error").mockImplementation(() => {}), new Error("offline")];
    mocks.load = () => Promise.reject(offline);
    render(<HomePage />);
    fireEvent.click(chip(sleep));
    expect(await screen.findByText("That answer did not load. Check your connection and choose it again. If that does not help, load the page again.")).toHaveAttribute("role", "alert");
    expect(logged.mock.calls).toEqual([[expect.any(String), offline]]);
    expect(answered(food)).not.toBeNull();
    expect(chip(food)).toHaveAttribute("aria-pressed", "true");
    mocks.load = null;
    await choose(sleep);
    expect(screen.queryByText(/That answer did not load/)).toBeNull();
  });
});

describe("a source", () => {
  it("opens at the foot of the card from its number and from its reference, one at a time, and closes again", async () => {
    render(<HomePage />);
    expect(document.querySelector("#example article")).toBeNull();
    fireEvent.click(numbers()[1]);
    await waitFor(() => expect(scrolledTo).toEqual([passage(2)]));
    expect(markedOn(2)).toContain("supplied with brandy, and took water enough for two months");
    expect(passage(2)).toHaveTextContent("From the Earth to the MoonJules Verne, 1865passage 59");
    expect(numbers()[1]).toHaveAttribute("aria-pressed", "true");
    expect(references()[1]).toHaveAttribute("aria-expanded", "true");
    expect(references()[1]).toHaveAttribute("aria-controls", "passage-2");
    fireEvent.click(references()[0]);
    expect(passage(2)).toBeNull();
    expect(passage(1)).toHaveTextContent("Placed 1st for your meaning.");
    fireEvent.click(numbers()[0]);
    expect(document.querySelector("#example article")).toBeNull();
    fireEvent.click(references()[2]);
    fireEvent.click(within(passage(3) as HTMLElement).getByText("Close"));
    expect(document.querySelector("#example article")).toBeNull();
  });

  it("gives the keyboard back to what opened it when it is closed", async () => {
    render(<HomePage />);
    for (const opener of [references()[2], numbers()[0]]) {
      opener.focus();
      fireEvent.click(opener);
      const close = within(document.querySelector("#example article") as HTMLElement).getByRole("button", { name: "Close" });
      close.focus();
      fireEvent.click(close);
      expect(opener).toHaveFocus();
    }
  });

  it("closes, and nothing scrolls, when something else is asked", async () => {
    render(<HomePage />);
    fireEvent.click(numbers()[0]);
    await waitFor(() => expect(scrolledTo).toHaveLength(1));
    await choose(sleep);
    await act(async () => { await new Promise((done) => window.requestAnimationFrame(() => done(null))); });
    expect(scrolledTo).toHaveLength(1);
    expect(document.querySelector("#example article")).toBeNull();
  });

  it("opens from a passage in a step too, also when the answer does not cite it", async () => {
    render(<HomePage />);
    await choose(sleep);
    expect(sleep.answer).not.toContain("[3]");
    await showSteps();
    fireEvent.click(step("second_reading").toggle);
    fireEvent.click(step("second_reading").whole.getByRole("button", { name: /^Place 3 / }));
    fireEvent.click(step("second_reading").whole.getByRole("button", { name: "Go to passage 3" }));
    await waitFor(() => expect(scrolledTo).toEqual([passage(3)]));
    expect(passage(3)).not.toBeNull();
  });
});

describe("how the answer was made", () => {
  it("is one press away: a plain list of the steps, all closed, each with what it produced", async () => {
    render(<HomePage />);
    expect(thread()).not.toBeVisible();
    await showSteps();
    const button = example().getByText("How this answer was made", { selector: "button" });
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(button.getAttribute("aria-controls") ?? "")).toContainElement(thread() as HTMLElement);
    const all = ["question", "meaning_search", "word_search", "merge", "second_reading", "sent_on", "prompt", "answer"] as const;
    expect(all.filter((id) => step(id).toggle.getAttribute("aria-expanded") !== "false")).toEqual([]);
    expect(step("meaning_search").toggle).toHaveAccessibleDescription(/^10 passages, best from From the Earth to the Moon/);
    await showSteps();
    expect(thread()).not.toBeVisible();
  });

  it("shows what the two searches put first: word search went by the words, and the passages with the answer never say “food”", async () => {
    render(<HomePage />);
    await showSteps();
    fireEvent.click(step("merge").toggle);
    for (const [search, { lists: [list] }] of [["meaning", food.steps.meaning_search], ["word", food.steps.word_search]] as const) {
      const shown = within(first(search)).getAllByRole("listitem").map((item) => item.querySelector("bdi")?.textContent);
      expect(shown).toEqual(list.passages.slice(0, 3).map(({ chunk_id }) => titleOf(food, chunk_id)));
    }
    const [best] = within(first("word")).getAllByRole("listitem");
    expect(step("merge").whole.getByText(REMARKS.food)).toBeVisible();
    expect([...best.querySelectorAll("b")].map((word) => word.textContent)).toEqual(["food", "take", "moon"]);
    expect(first("word").querySelector("mark")).toBeNull();
    expect(first("meaning").querySelectorAll("mark")).toHaveLength(2); // the third passage with the answer is in place 5
    expect(first("meaning")).not.toHaveTextContent(/food/i);
    for (const { chunk_id } of food.steps.sent_on.passages) expect(food.steps.passages[chunk_id].text).not.toMatch(/food/i);
  });

  it("explains the terms where they stand", async () => {
    render(<HomePage />);
    await showSteps();
    fireEvent.click(screen.getByRole("button", { name: "query: what it means" }));
    expect(screen.getByRole("link", { name: "Read more" })).toHaveAttribute("href", "/learn/glossary#query");
  });

  it.each(questions)("calls the files by their titles in every step, as the card does, and never by the names they are kept under: $question", async (question) => {
    render(<HomePage />);
    if (question !== food) await choose(question);
    await showSteps();
    const line = document.getElementById(step("meaning_search").toggle.getAttribute("aria-describedby") ?? "") as HTMLElement;
    expect(line.querySelector("cite")).toHaveTextContent(titleOf(question, question.steps.meaning_search.lists[0].passages[0].chunk_id) as string);
    fireEvent.click(example().getByText("Open every step"));
    fireEvent.click(step("merge").whole.getByRole("button", { name: /^See how all/ }));
    for (const { document_name } of libraryFile.documents) expect(document.querySelector("#example")).not.toHaveTextContent(document_name.replace(/\.\w+$/, ""));
  });

  it("says what differs from the product, speaks to someone who asked nothing, and names nothing that is not on this page", async () => {
    render(<HomePage />);
    await showSteps();
    expect(step("answer").toggle).toHaveAccessibleDescription("Written in advance, for this example");
    expect(step("question").toggle).toHaveAccessibleDescription("Searched for as it was asked");
    expect(step("prompt").toggle).toHaveAccessibleDescription(/^3 passages and the question, [\d,]+ characters in all$/);
    fireEvent.click(example().getByText("Open every step"));
    expect(step("answer").whole.getByText(/Here no model wrote it/)).toBeVisible();
    expect(step("second_reading").whole.getByText("It is on in this example. On a server it is off until the admin turns it on.")).toBeVisible();
    fireEvent.click(step("merge").whole.getByRole("button", { name: "See how all 20 were merged" }));
    expect(thread()).toHaveTextContent("It is switched off in this example, as it is on a new server.");
    expect(thread()).not.toHaveTextContent(/What steers it|Try this|Settings|“Look in”|“Passages to read”|This server/);
  });

  it("opens every step, on what it holds in the product", async () => {
    render(<HomePage />);
    await showSteps();
    fireEvent.click(example().getByText("Open every step"));
    // A long list shows its first five until someone asks for all of it.
    for (const more of example().getAllByText(/^Show all \d+$/, { selector: "button" })) fireEvent.click(more);
    const { meaning_search, word_search, second_reading } = food.steps;
    const list = (id: "meaning_search" | "word_search" | "second_reading", name: string) => step(id).whole.getByLabelText(name);
    expect(step("question").whole.getByText("You asked")).toBeVisible();
    expect(list("meaning_search", "Passages, most similar first").children).toHaveLength(meaning_search.lists[0].passages.length);
    expect(list("word_search", "Passages, best score first").children).toHaveLength(word_search.lists[0].passages.length);
    expect(step("second_reading").whole.getByText("The new order")).toBeVisible();
    expect(within(list("second_reading", "Passages, best score first")).getAllByText(/^passage \d+$/)).toHaveLength(second_reading.passages.length);
    expect(step("sent_on").whole.getByText("What was kept, and what was left out")).toBeVisible();
    expect(step("prompt").whole.getByText(/^Answer the question at the end of the message, using only the numbered passages in it/)).toBeVisible();
    expect(step("prompt").whole.getByText("What a chat model would be given")).toBeVisible();
  });

  it("shows the whole merge when asked to, and leaves it open for the next question", async () => {
    render(<HomePage />);
    await showSteps();
    fireEvent.click(step("merge").toggle);
    const chart = () => step("merge").whole.queryByRole("figure", { name: "How the two searches were merged" });
    const said = () => step("merge").whole.getByText(/after the merge\.$/, { ignore: ".sr-only" }).textContent; // the one under the chart, and not the names of its buttons
    expect(chart()).toBeNull();
    fireEvent.click(step("merge").whole.getByRole("button", { name: "See how all 20 were merged" }));
    expect(chart()).toBeVisible();
    expect(said()).toMatch(/^From the Earth to the Moon, passage 58: 1st in meaning search, no place in word search/);
    await choose(sleep);
    expect(chart()).toBeVisible();
    expect(said()).toMatch(/^Apollo 11 Mission Report, passage 73: 1st in meaning search, 3rd in word search/);
    fireEvent.click(step("merge").whole.getByRole("button", { name: "Hide how they were merged" }));
    expect(chart()).toBeNull();
  });
});

describe("the page that the server sends", () => {
  const served = () => {
    const page = document.createElement("div");
    page.innerHTML = renderToString(<HomePage />);
    return page;
  };
  const spaced = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();

  it("has the question, the answer, the passages it rests on, and what each step did and brought", () => {
    const card = served().querySelector("#example")!;
    const said = spaced(card.textContent);
    expect(said).toContain(spaced(food.question));
    expect(said).toContain(spaced(inPrint(food.answer, 3).slice(0, 1).join("")));
    for (const { chunk_id } of food.steps.sent_on.passages) expect(said).toContain(spaced(readable(food.steps.passages[chunk_id]).text));
    const steps = [...card.querySelectorAll(".thread-step")];
    expect(steps.map((one) => one.querySelector("h3")!.textContent)).toEqual(["question", "meaning_search", "word_search", "merge", "second_reading", "sent_on", "prompt", "answer"].map((id) => STEPS[id as keyof typeof STEPS].name));
    for (const one of steps) expect(one.querySelector(".opens p")!.textContent!.length).toBeGreaterThan(20);
    expect(said).toContain(REMARKS.food);
  });

  it("says of each step what the one that opens says", async () => {
    const steps = [...served().querySelectorAll(".thread-step")].map((one) => ({ result: spaced(one.querySelector(".thread-result")!.textContent), about: spaced(one.querySelector(".opens > div")!.textContent) }));
    render(<HomePage />);
    await showSteps();
    fireEvent.click(example().getByText("Open every step"));
    const open = [...document.querySelectorAll("#example .thread-step")];
    expect(open).toHaveLength(steps.length);
    open.forEach((one, i) => {
      expect(spaced(one.querySelector(".thread-result")!.textContent)).toBe(steps[i].result);
      if (STEPS.merge.name !== one.querySelector("h3")!.textContent) expect(spaced(one.textContent)).toContain(steps[i].about);
    });
  });

  it("is the page that the scripts find, and they have nothing to put right", async () => {
    const wrong: unknown[] = [];
    vi.spyOn(console, "error").mockImplementation((...said) => { wrong.push(said); });
    const place = document.body.appendChild(served());
    const root = await act(async () => hydrateRoot(place, <HomePage />, { onRecoverableError: (error) => { wrong.push(error); } }));
    expect(wrong).toEqual([]);
    act(() => root.unmount());
    place.remove();
  });
});

describe("a question of one's own", () => {
  it("is not answered here: the page says so, shows the way in, and keeps it for the search bar", () => {
    render(<HomePage />);
    type("How long is my lease?");
    expect(screen.getByText(/^Only the example’s five questions/)).toHaveTextContent("Only the example’s five questions are answered here. Press one:");
    // The five, each as it is asked, and what an account adds.
    expect(within(screen.getByRole("group", { name: "Questions that work here" })).getAllByRole("button").map((button) => button.textContent)).toEqual(questions.map(({ question }) => question));
    const way = screen.getByRole("link", { name: "Load your own files" });
    expect(way).toHaveAttribute("href", "/signup?next=%2Fask"); // where it then stands in the box
    expect(way.closest("p")).toHaveTextContent("Load your own files to ask yours. That takes an account, which costs nothing. Your question is kept for you until then.");
    expect(window.sessionStorage.getItem(PENDING_QUESTION)).toBe("How long is my lease?");
    expect(answered(food)).not.toBeNull();
  });

  it("is not kept when it is longer than the server takes, and the field says why", () => {
    window.sessionStorage.clear();
    render(<HomePage />);
    type("a".repeat(2001));
    // One line around the box, on its edge as on every field, and in the colour of an error.
    expect(field()).toHaveClass("outline-offset-0", "!outline-danger");
    expect(field().parentElement).toHaveClass("field", "!border-danger");
    expect(field()).toHaveAccessibleDescription("A question can have at most 2,000 characters. Shorten it to ask it. 2,001 of 2,000 characters");
    expect(window.sessionStorage.getItem(PENDING_QUESTION)).toBeNull();
    expect(screen.queryByText(/Only the example’s five questions/)).toBeNull();
  });

  it("is asked with Enter too, and Enter makes no new line", () => {
    render(<HomePage />);
    fireEvent.change(field(), { target: { value: "How long is my lease?" } });
    expect(fireEvent.keyDown(field(), { key: "Enter" })).toBe(false);
    expect(window.sessionStorage.getItem(PENDING_QUESTION)).toBe("How long is my lease?");
  });

  it("is not asked by the Enter that chooses a word, which Safari sends as an ordinary key", () => {
    window.sessionStorage.clear();
    render(<HomePage />);
    fireEvent.change(field(), { target: { value: "潮汐是什么" } });
    expect(fireEvent.keyDown(field(), { key: "Enter", keyCode: 229 })).toBe(true);
    expect(window.sessionStorage.getItem(PENDING_QUESTION)).toBeNull();
  });

  it("is not promised to be kept where the browser keeps nothing", () => {
    vi.spyOn(window, "sessionStorage", "get").mockReturnValue({ setItem: () => { throw new Error("blocked"); } } as unknown as Storage);
    render(<HomePage />);
    type("How long is my lease?");
    expect(screen.getByRole("link", { name: "Load your own files" }).closest("p")).toHaveTextContent(/That takes an account, which costs nothing\.$/);
  });

  it("is waited for when the field is empty", () => {
    render(<HomePage />);
    type("   ");
    expect(field()).toHaveFocus();
    expect(screen.queryByText(/Only the example’s five questions/)).toBeNull();
  });

  it("is answered on the card when it is one of the example's, with or without its question mark, and the reader is taken there", async () => {
    render(<HomePage />);
    type("  what is the milky way MADE of ");
    await waitFor(() => expect(answered(stars)).not.toBeNull());
    expect(screen.queryByText(/Only the example’s five questions/)).toBeNull();
    expect(window.sessionStorage.getItem(PENDING_QUESTION)).toBeNull();
    expect(document.getElementById("example")).toHaveFocus();
    expect(scrolledTo).toEqual([document.getElementById("example")]);
  });
});

describe("the course of study", () => {
  const units = () => within(screen.getByRole("region", { name: "Where to start" })).getAllByRole("listitem").map((unit) => within(unit).getByRole("link"));

  it("has five parts in order, the first marked as the place to begin and open to everyone, those that need an account by way of signing up", () => {
    render(<HomePage />);
    expect(units().map((unit) => unit.getAttribute("href"))).toEqual(["#example", "/learn", "/signup?next=%2Ffiles", "/signup?next=%2Findexes", "/findings"]);
    expect(units().map((unit) => /Begin here/.test(unit.textContent ?? ""))).toEqual([true, false, false, false, false]);
    expect(units()[2]).toHaveTextContent("PDF, Word, Excel, CSV, JSON, SQLite, Markdown or plain text.");
  });

  it("leads someone who is signed in straight to their rooms", () => {
    mocks.status = "authenticated";
    render(<HomePage />);
    expect(units().map((unit) => unit.getAttribute("href"))).toEqual(["#example", "/learn", "/files", "/indexes", "/findings"]);
  });
});

describe("the experiments", () => {
  it("are three posts that exist, each with its result in numbers and a chart that says the same", () => {
    render(<HomePage />);
    const region = within(screen.getByRole("region", { name: "From the experiments" }));
    expect(region.getByRole("link", { name: "All findings" })).toHaveAttribute("href", "/findings");
    const [entries, others] = region.getAllByRole("list").map((list) => within(list).getAllByRole("listitem"));
    expect(entries).toHaveLength(3);
    // The rest of the posts, so that all of them can be reached from here.
    const linked = [...entries, ...others].map((entry) => within(entry).getByRole("link").getAttribute("href"));
    expect(linked.sort()).toEqual(POSTS.map(({ slug }) => `/findings/${slug}`).sort());
    const said = [["500 characters", "60.5%", "34.6%"], ["84.8%", "37.7%"], ["100,000", "95%"]];
    const drawn = [["60.5%", "34.6%"], ["37.7%", "84.8%"], ["53 ms", "0.88 ms"]];
    entries.forEach((entry, i) => {
      const link = within(entry).getByRole("link");
      expect(POSTS.map(({ slug, title }) => [`/findings/${slug}`, title])).toContainEqual([link.getAttribute("href"), link.textContent]);
      for (const number of said[i]) expect(entry.querySelector("p")).toHaveTextContent(number);
      for (const number of drawn[i]) expect(within(entry).getByRole("img")).toHaveAccessibleName(expect.stringContaining(number));
    });
  });
});

describe("the way in", () => {
  it("is to bring one's own files, at the top and at the end, and goes on to Files", () => {
    render(<HomePage />);
    const ways = screen.getAllByRole("link", { name: "Use your own files" });
    expect(ways.map((way) => way.getAttribute("href"))).toEqual(["/signup?next=%2Ffiles", "/signup?next=%2Ffiles"]);
    const [card, end] = [document.getElementById("example") as HTMLElement, screen.getByRole("region", { name: "Now ask your own files" })];
    expect(ways[0].compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(ways[0].className).not.toMatch(/hidden/); // on no screen, a phone included: jsdom has no sizes to try
    expect(end).toContainElement(ways[1]);
  });

  it("is to their rooms for someone who is signed in", async () => {
    mocks.status = "authenticated";
    await act(async () => { render(<InFrame />); });
    expect(within(screen.getByRole("navigation", { name: "Main" })).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/ask", "/files", "/indexes", "/learn", "/findings"]);
    expect(new Set(screen.getAllByRole("link", { name: "Go to your files" }).map((way) => way.getAttribute("href")))).toEqual(new Set(["/files"]));
    expect(screen.queryByRole("link", { name: /^(Sign in|Sign up|Use your own files|Load your own files)$/ })).toBeNull();
    expect(screen.queryByText(/sign(ing)? (up|in)/i)).toBeNull();
    expect([...document.querySelectorAll("a")].filter((link) => /^\/(login|signup)/.test(link.getAttribute("href") ?? ""))).toEqual([]);
    // The header of the rooms, with the question and the account in it, and like theirs it stays in sight.
    const header = within(screen.getByRole("banner"));
    expect(header.getByRole("button", { name: "Ask your files" })).toHaveAttribute("aria-haspopup", "dialog");
    expect(header.getByRole("button", { name: "Account: Sam" })).toBeInTheDocument();
    expect(header.getByRole("link", { name: "The RAG Observatory home" })).toHaveAttribute("href", "/"); // the name leads here
    expect(screen.getByRole("banner")).toHaveClass("sticky");
    type("How long is my lease?");
    expect(screen.getByRole("link", { name: "Ask your own files" })).toHaveAttribute("href", "/ask");
    expect(window.sessionStorage.getItem(PENDING_QUESTION)).toBeNull();
  });

  it("is to their rooms already while the server is asked who they are, in a browser that holds a sign-in", () => {
    mocks.status = "loading";
    const { unmount } = render(<HomePage />);
    expect(screen.getAllByRole("link", { name: "Use your own files" })[0]).toHaveAttribute("href", "/signup?next=%2Ffiles");
    unmount();
    setToken(["any", "thing"].join("."));
    render(<HomePage />);
    expect(screen.getAllByRole("link", { name: "Go to your files" })[0]).toHaveAttribute("href", "/files");
    setToken(null);
  });

  it.each(["anonymous", "authenticated"])("can be skipped to from the first link, as on every page, and has the one foot (%s)", async (status) => {
    mocks.status = status;
    await act(async () => { render(<InFrame />); });
    const [first] = document.querySelectorAll("a");
    expect(first).toHaveTextContent("Skip to the page");
    expect(document.querySelectorAll("main")).toHaveLength(1);
    expect(document.querySelector(first.getAttribute("href")!)).toBe(document.querySelector("main"));
    expect(document.querySelector("main")).not.toContainElement(screen.getByRole("banner"));
    expect(document.querySelectorAll("footer")).toHaveLength(1);
  });

  it("is the same page, not made anew, once the server has said who they are: what was typed is still there", async () => {
    mocks.status = "loading";
    const page = render(<InFrame />);
    fireEvent.change(field(), { target: { value: "How long is" } });
    const box = field();
    mocks.status = "authenticated";
    await act(async () => { page.rerender(<InFrame />); });
    expect(within(screen.getByRole("banner")).getByRole("button", { name: "Account: Sam" })).toBeInTheDocument();
    expect(field()).toBe(box);
    expect(box).toHaveValue("How long is");
  });

  it("promises no more than is true, and says where to read the rest", () => {
    render(<HomePage />);
    const section = screen.getByRole("region", { name: "Now ask your own files" });
    expect(section).toHaveTextContent("Signing up costs nothing.");
    expect(section).toHaveTextContent("Only you can search, list and delete what you load.");
    expect(section).toHaveTextContent("Whoever runs the server can read or delete what is stored on it, and your questions go to the chat model that whoever runs it chose, with the passages found.");
    expect(within(section).getByRole("link", { name: "See what it keeps" })).toHaveAttribute("href", "/privacy");
    expect(within(section).getByRole("link", { name: "Read it on GitHub" })).toHaveAttribute("href", REPO);
  });
});

describe("the way to give something", () => {
  const SPONSORS = "https://github.com/sponsors/someone";
  const section = (page: ParentNode) => page.querySelector<HTMLElement>('main section[aria-labelledby="support-the-site"]');
  const served = () => {
    const page = document.createElement("div");
    page.innerHTML = renderToString(<InFrame />);
    return page;
  };
  afterEach(() => { vi.unstubAllEnvs(); });

  it("is the last thing before the foot, as the server sends it too: what the site costs, and where the way is", () => {
    vi.stubEnv("NEXT_PUBLIC_GITHUB_SPONSORS_URL", SPONSORS);
    const page = served();
    const sections = [...page.querySelectorAll("main section")];
    expect(sections.at(-1)).toBe(section(page));
    expect(sections.at(-2)!.querySelector("h2")).toHaveTextContent("Now ask your own files");
    expect(page.querySelector("main")!.nextElementSibling!.tagName).toBe("FOOTER");
    expect([...section(page)!.querySelectorAll("h2, p, a")].map((part) => part.textContent)).toEqual([
      "Support the site",
      "The RAG Observatory is free to use, and running it costs money. If you want to give something, the Support page says how.",
      "How to give",
    ]);
    expect(section(page)!.textContent).toBe([...section(page)!.querySelectorAll("h2, p, a")].map((part) => part.textContent).join("")); // and not a word more
    expect([...section(page)!.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual(["/support"]);
  });

  it("is at the top as well, before the way in", () => {
    vi.stubEnv("NEXT_PUBLIC_GITHUB_SPONSORS_URL", SPONSORS);
    const top = [...served().querySelectorAll("header a")].map((link) => [link.textContent, link.getAttribute("href")]);
    expect(top.slice(-2)).toEqual([["Support", "/support"], ["Sign in", "/login"]]);
  });

  it("is the same for a member, and the scripts have nothing to put right", async () => {
    vi.stubEnv("NEXT_PUBLIC_GITHUB_SPONSORS_URL", SPONSORS);
    const wrong: unknown[] = [];
    vi.spyOn(console, "error").mockImplementation((...said) => { wrong.push(said); });
    const place = document.body.appendChild(served());
    const root = await act(async () => hydrateRoot(place, <InFrame />, { onRecoverableError: (error) => { wrong.push(error); } }));
    expect(wrong).toEqual([]);
    const words = section(place)!.textContent;
    act(() => root.unmount());
    place.remove();
    mocks.status = "authenticated";
    await act(async () => { render(<InFrame />); });
    expect(section(document)!.textContent).toBe(words);
    expect(within(screen.getByRole("banner")).getByRole("link", { name: "Support" })).toHaveAttribute("href", "/support");
  });

  it("is not there where none is set, and neither is a word about it", () => {
    vi.stubEnv("NEXT_PUBLIC_GITHUB_SPONSORS_URL", "");
    const page = served();
    expect(section(page)).toBeNull();
    expect([...page.querySelectorAll("main section")].at(-1)!.querySelector("h2")).toHaveTextContent("Now ask your own files");
    expect(page.innerHTML).not.toMatch(/\/support|support the site|how to give/i);
  });
});

it("shows how much five kinds of index find to whoever asks", () => {
  render(<HomePage />);
  const chart = () => screen.queryByRole("figure", { name: "How much five kinds of index find" });
  expect(chart()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "How much five kinds of index find" }));
  const found = within(chart()!).getAllByRole("listitem").map((kind) => kind.textContent);
  expect(found).toEqual(["Exact scan100%", "Graph98%", "Compressed68%", "Clusters52%", "Clusters + compressed50%"]);
  expect(Object.keys(FOUND)).toHaveLength(found.length);
});

it("asks for nothing but the vectors of the example, for the map in one of the steps", async () => {
  render(<HomePage />);
  await choose(stars);
  await showSteps();
  expect(requests).toEqual([]);
  fireEvent.click(example().getByText("Open every step"));
  fireEvent.click(numbers()[0]);
  type("How long is my lease?");
  await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
  expect(requests).toEqual([]); // the steps are open, and the map waits to be asked for
  fireEvent.click(example().getByText("Show the map"));
  await waitFor(() => expect(requests).toEqual([libraryFile.vectors]));
  await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
  expect(requests).toHaveLength(1);
});

it("breaks none of the rules of accessibility that a program can tell", async () => {
  await act(async () => { render(<InFrame />); });
  await expectAccessible();
});
