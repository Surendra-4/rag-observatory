import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AskPage } from "@/components/ask/AskPage";
import { Notes } from "@/components/ask/steps/words";
import type { RetrievalResult } from "@/lib/api";
import type { SearchSteps } from "@/lib/api/steps";
import type { StudySetup } from "@/lib/api/study";
import { AskProvider } from "@/lib/ask/AskContext";
import { setToken } from "@/lib/auth/token";
import { DEFAULTS } from "@/lib/learn/defaults";
import { GLOSSARY } from "@/lib/learn/glossary";
import { NOT_RUN, STEPS, TIMINGS_WITHHELD } from "@/lib/learn/steps";
import { learnHref } from "@/lib/learn/terms";
import { count } from "@/lib/usage";
import { MODEL_NOT_IN_USE } from "../setup/serverSetup";
import { setWindow } from "../setup/window";
import { PENGUINS, everythingOn, followUp, followUpAnswer, followUpPrompt } from "../unit/penguins";
import { standInForFetch, type Sent } from "../unit/studyServer";

vi.mock("@/lib/usage", async (original) => ({ ...(await original<typeof import("@/lib/usage")>()), count: vi.fn() }));

const who = vi.hoisted(() => ({ id: "asha", is_admin: false }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: who }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/ask" }));

type Event = [name: string, data: object];

let sent: Sent[];
/** The person's files. */
let files: string[];
/** How the server says it is set up. */
let setup: StudySetup;
/** Sends the next events of the answer that is being written; without any, ends it. */
let say: (...events: Event[]) => Promise<void>;

const sourcesOf = (steps: SearchSteps): RetrievalResult[] => steps.sent_on.passages.map(({ chunk_id, rank }) => {
  const { text, doc_id, document_name, chunk_index } = steps.passages[chunk_id];
  return {
    text, chunk_id, doc_id: doc_id ?? "", document_name, source_path: null, page_number: null, chunk_index: chunk_index ?? 0,
    hybrid_score: 0.03, rrf_score: 0.03, vector_rank: rank, bm25_rank: rank, rerank_score: null, metadata: {},
  };
});

beforeAll(() => setWindow(1440));
beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  files = [PENGUINS.split(":")[0]];
  setup = DEFAULTS;
  who.is_admin = false;
  // What was read of the server is one account's, and goes with its sign-in.
  setToken("someone else");
  setToken(null);
  sent = standInForFetch((s) => {
    if (s.path === "/api/v1/search") return { results: sourcesOf(everythingOn), request_id: "r", steps: everythingOn };
    if (s.path === "/api/v1/documents") return { documents: files.map((doc_id) => ({ doc_id, document_name: "Penguins.txt", chunk_count: 4 })), total_documents: files.length, total_chunks: files.length, request_id: "r" };
    if (s.path === "/api/v1/lab/vectors") return new Promise(() => {}); // the map in meaning search has tests of its own
    if (s.path === "/api/v1/study/setup") return setup;
    if (s.path !== "/api/v1/ask") return { conversations: [], saved: {}, deleted: [], dropped: [], unreadable: false, more: false, request_id: "r" };
    return new Response(new ReadableStream<Uint8Array>({
      start(stream) {
        say = (...events) => act(async () => {
          for (const [event, data] of events) stream.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify({ request_id: "r", ...data })}\n\n`));
          if (!events.length) stream.close();
        });
      },
    }));
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ANSWER = "Penguins eat fish, krill and squid [1].";
const metrics = { retrieval_time_ms: 100, generation_time_ms: 150, total_time_ms: 250, num_context_docs: 2 };
const steps = (part: object): Event => ["steps", { steps: part }];
const searched = (of: SearchSteps = followUp): Event[] => [["sources", { sources: sourcesOf(of), search_query: of.question.searched }], steps(of)];
const prompted = steps({ prompt: followUpPrompt });
const written: Event[] = [["token", { token: ANSWER }], steps({ answer: followUpAnswer }), ["done", { answer: ANSWER, metrics }]];

const open = () => act(async () => { render(<AskProvider><AskPage /></AskProvider>); });
/** The page is loaded again: what is on it comes from this browser's storage. */
const reload = async () => { cleanup(); await open(); };
const ask = (question: string) => act(async () => {
  fireEvent.change(screen.getByLabelText("Question"), { target: { value: question } });
  fireEvent.click(screen.getByLabelText("Ask"));
});
const followOn = (question: string) => act(async () => {
  fireEvent.change(screen.getByLabelText("Ask a follow-up"), { target: { value: question } });
  fireEvent.click(screen.getByLabelText("Ask the follow-up"));
});
/** Asks, and gets the whole answer. */
const answered = async (question = "What do penguins eat?", of?: SearchSteps) => {
  await ask(question);
  await say(...searched(of), prompted, ...written);
  await say();
};
const asked = (path: string) => sent.filter((s) => s.path === path).map((s) => s.body);

// By their words. To find a role, the style of everything on the page is worked out, which takes a busy machine seconds each time.
const title = (name = "How this answer was made") => screen.getByText(name, { selector: "h2" });
const WITHOUT_ANSWER = "What happened to this question";
const press = (name: string) => fireEvent.click(screen.getByText(name, { selector: "button" }));
/** Of the last answer: those before it have such a line too. */
const showSteps = () => fireEvent.click(screen.getAllByText(/^(How this answer was made|How these passages were found|What happened to this question|Why\?)$/, { selector: "button" }).at(-1)!);
const passagesOnly = () => fireEvent.click(screen.getByText("Passages only"));
const TITLES = /^(How this answer was made|How these passages were found|What happened to this question)$/;
const thread = () => screen.getByLabelText(TITLES);
const everyStep = (to: "Expand" | "Collapse" = "Expand") => fireEvent.click(screen.getByRole("button", { name: `${to} all steps` }));
const row = (name: string) => within(thread()).getByText(name, { selector: "h3, h3 > button" }).closest("li")!;
const step = (name: string) => row(name).querySelector<HTMLElement>("h3 > button")!;
/** What a step says while it is closed, also when there is nothing in it to open. */
const line = (name: string) => row(name).querySelector(".thread-result")!.textContent;
/** What is told inside of the last step. */
const IN_ANSWER = ["Keep the best few", "The prompt", "Answer"];
/** The question is told above the steps. */
const question = () => screen.getByText("The question:").closest("details")!;
const inside = (name: string) => {
  const [own, part] = IN_ANSWER.includes(name) ? ["Answer", name] : [name];
  const panel = document.getElementById(step(own).getAttribute("aria-controls")!)!;
  return within(part ? within(panel).getByLabelText(part, { selector: "[role=group]" }) : panel);
};
/** Opens a step and looks inside it. */
const look = (name: string) => {
  if (name === "The question") {
    fireEvent.click(question().querySelector("summary")!);
    return within(question());
  }
  const button = step(IN_ANSWER.includes(name) ? "Answer" : name);
  if (button.getAttribute("aria-expanded") === "false") fireEvent.click(button);
  return inside(name);
};
const statuses = () => ([...thread().children] as HTMLElement[]).map((li) => li.dataset.status ?? "done");
const texts = (elements: HTMLElement[]) => elements.map((element) => element.textContent);

describe("how an answer was made", () => {
  const LINE = "Searched 4 passages: 4 by meaning + 3 by words, 4 after merging, sent 2 to the model, 1 cited in the answer";

  it("is one button under the answer until the steps are opened, and then they are beside every answer, under their counts", async () => {
    await open();
    await answered();
    // Counts are noise to whoever reads the answer: they stand with the steps.
    expect(screen.queryByText(LINE)).toBeNull();
    expect(screen.queryByLabelText(TITLES)).toBeNull();

    showSteps();
    expect(screen.getByRole("button", { name: "How this answer was made" })).toHaveAttribute("aria-current", "true");
    expect(title()).toBeInTheDocument();
    expect(screen.getByText(LINE)).toBeInTheDocument();
    expect(question()).toHaveTextContent("The question: What do penguins eat?");
    expect(texts(within(thread()).getAllByRole("heading", { level: 3 }))).toEqual((["meaning_search", "word_search", "merge", "second_reading", "answer"] as const).map((id) => STEPS[id].name));
    // The steps that belong to the answer are told in it.
    everyStep();
    expect(IN_ANSWER.map((name) => inside(name).getByText(name))).toHaveLength(3);

    await followOn("And where do they live?");
    expect(title()).toBeInTheDocument();
    await say(...searched(), prompted, ...written);
    await say();
    await reload();
    expect(title()).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Sources" }));
    await reload();
    expect(screen.queryByText("How this answer was made", { selector: "h2" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Sources" })).toHaveAttribute("aria-selected", "true");
  });

  it("is counted once for each answer that someone looks into, also where the steps are open already", async () => {
    vi.mocked(count).mockClear();
    await open();
    await answered();
    showSteps();
    fireEvent.click(step(STEPS.merge.name));
    fireEvent.click(screen.getByRole("tab", { name: "Sources" }));
    showSteps();
    expect(vi.mocked(count).mock.calls).toEqual([["steps_opened", { kind: "answer" }]]);

    await followOn("And where do they live?");
    await say(...searched(), prompted, ...written);
    await say();
    expect(count).toHaveBeenCalledTimes(1); // open, but not by a press
    fireEvent.click(step(STEPS.word_search.name));
    expect(count).toHaveBeenCalledTimes(2);
  });

  it("has two tabs beside the answer, which the arrow keys move between", async () => {
    await open();
    await answered();
    expect(screen.getByRole("tabpanel", { name: "Sources" })).toHaveTextContent("Cited passages");
    fireEvent.keyDown(screen.getByRole("tab", { name: "Sources" }), { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "How it was made" })).toHaveFocus();
    expect(screen.getByRole("tabpanel", { name: "How it was made" })).toHaveTextContent("How this answer was made");
  });

  it("opens at its first step, and each open step leads on to the next that opens", async () => {
    await open();
    await answered();
    showSteps();
    expect(step("Meaning search")).toHaveAttribute("aria-expanded", "true");
    expect(step("Word search")).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(inside("Meaning search").getByRole("button", { name: "Next step: Word search" }));
    expect(step("Word search")).toHaveAttribute("aria-expanded", "true");
    expect(step("Word search")).toHaveFocus();
    // The second reading did not run, so there is nothing to open in it: after the merge comes the answer.
    expect(look("Merge").getByRole("button", { name: "Next step: Answer" })).toBeInTheDocument();
    expect(look("Answer").queryByRole("button", { name: /^Next step/ })).toBeNull();
  });

  it("offers one thing to do after the steps: another cut of the file that is cited", async () => {
    await open();
    await answered();
    showSteps();
    const next = screen.getAllByRole("link", { name: /^Next: / });
    expect(next.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([["Next: try another cut of Penguins", `/files/${encodeURIComponent(files[0])}?cut=try`]]);
  });

  it("keeps which steps are open, in this browser", async () => {
    await open();
    await answered();
    showSteps();
    fireEvent.click(step("Merge"));
    expect(window.localStorage.getItem("rag_steps_answer")).toBe('{"merge":true}'); // named on the Privacy page
    await followOn("And where do they live?");
    await say(...searched());
    expect(step("Merge")).toHaveAttribute("aria-expanded", "true");
    everyStep();
    everyStep("Collapse");
    expect(step("Merge")).toHaveAttribute("aria-expanded", "false");
  });

  it("shows the work under way as the steps come in", async () => {
    await open();
    await ask("What do penguins eat?");
    expect(screen.getByText("Looking through your files")).toBeInTheDocument();
    showSteps();
    expect(statuses()).toEqual(Array(5).fill("waiting"));
    await say(...searched());
    expect(statuses()).toEqual(["done", "done", "done", "skipped", "running"]);
    await say(prompted);
    expect(statuses().at(-1)).toBe("running");
    expect(line("Answer")).toBe("Running. gpt-oss-120b is writing");
    expect(look("Answer").queryByText("How it ended")).toBeNull(); // it is told once there is something to tell
    await say(...written);
    await say();
    expect(statuses()).toEqual(["done", "done", "done", "skipped", "done"]);
    expect(step("Answer")).toHaveAccessibleDescription("2 passages sent to the model");
    expect(look("Answer").getByText("Finished. 64 tokens written")).toBeInTheDocument();
  });

  it("keeps the name of a file in one piece, in the lines of the steps", async () => {
    const [first, second, ...rest] = everythingOn.second_reading.passages;
    await open();
    await answered("What do penguins eat?", {
      ...everythingOn,
      passages: Object.fromEntries(Object.entries(everythingOn.passages).map(([id, passage]) => [id, { ...passage, document_name: "verne-moon-novel.txt" }])),
      second_reading: { ...everythingOn.second_reading, passages: [{ ...second, rank: 1 }, { ...first, rank: 2 }, ...rest] },
    });
    showSteps();
    for (const [name, said] of [
      ["Meaning search", "4 passages in 3 lists, best from verne-moon-novel"], ["Word search", "3 passages in 2 lists, best from verne-moon-novel"],
      ["Second reading", "4 passages read again: verne-moon-novel, passage 1 is now first · 71 ms"],
    ]) {
      look(name);
      const line = [...document.getElementById(step(name).getAttribute("aria-controls")!)!.querySelectorAll("p")].find((p) => p.textContent === said)!;
      expect(within(line).getByText("verne-moon-novel")).toHaveClass("inline-block"); // no line ends at its hyphens
    }
  });

  it("keeps what came before a stop", async () => {
    await open();
    await ask("What do penguins eat?");
    await say(...searched(), prompted, ["token", { token: "Penguins eat" }]);
    press("Stop");
    showSteps();
    expect(line("Answer")).toBe("You stopped it before it was finished");
    expect(look("The prompt").getByText("The rules (system message)")).toBeInTheDocument();
  });

  it("says where a broken connection left it", async () => {
    await open();
    await ask("What do penguins eat?");
    await say(...searched(), prompted, ["token", { token: "Penguins eat" }]);
    await say();
    showSteps();
    expect(line("Answer")).toBe("Failed. The connection broke before it was finished.");
  });

  it("is there when the chat model failed, too", async () => {
    await open();
    await ask("What do penguins eat?");
    await say(...searched(), prompted, steps({ answer: { ...followUpAnswer, ended: "failed", message: "Groq temporarily unavailable.", tokens: null } }), ["error", { code: "llm", message: "Groq temporarily unavailable." }], ["done", { answer: "", metrics }]);
    await say();
    // The cause comes first, and then what did work.
    expect(screen.getByRole("alert")).toHaveTextContent("The answer couldn’t be written.The chat model did not answer. Groq temporarily unavailable. Your files were searched, and the passages found are below.");
    // Nothing was written, so nobody is told how long writing took.
    expect(screen.getByText("Found 2 passages in 100 ms")).toBeInTheDocument();
    expect(screen.queryByText(/wrote in/)).toBeNull();
    // Nor is there talk of an answer.
    expect(screen.queryByText("Used")).toBeNull();
    expect(screen.getByText("Found")).toBeInTheDocument();
    expect(screen.getByText("Found 4 passages and gave the best 2 to gpt-oss-120b, but no answer came back.")).toBeInTheDocument();
    showSteps();
    expect(screen.queryByText("How this answer was made", { selector: "h2" })).toBeNull();
    expect(title(WITHOUT_ANSWER)).toBeInTheDocument();
    expect(step("Answer")).toHaveAccessibleDescription("Failed. Groq temporarily unavailable.");
    const answer = look("Answer");
    expect(answer.queryByText("How it ended")).toBeNull(); // its line has said it
    expect(answer.getByText("Waiting for the model").nextElementSibling).toHaveTextContent("time: 150 ms");
    expect(answer.queryByText("Writing the answer")).toBeNull();
    expect(look("Meaning search").getAllByRole("listitem")).toHaveLength(4);
  });
});

describe("an answer that failed before its first step", () => {
  it("has nothing to tell", async () => {
    await open();
    await ask("What do penguins eat?");
    await say(["error", { code: "too_many_requests", message: "Too many questions." }], ["done", { answer: "", metrics }]);
    await say();
    expect(screen.getByRole("alert")).toHaveTextContent("Too many questions.");
    for (const name of ["How this answer was made", "Why?", WITHOUT_ANSWER]) expect(screen.queryByText(name)).toBeNull();
  });
});

describe("why there is no answer", () => {
  const failing = async (answer: object, message: string) => {
    await open();
    await ask("What do penguins eat?");
    await say(...searched(), steps({ answer: { ...followUpAnswer, tokens: null, ...answer } }), ["error", { message }], ["done", { answer: "", metrics }]);
    await say();
    return screen.getByRole("alert");
  };
  const NOT_SET_UP = "Written answers aren’t switched on yet.";

  it("goes by the code of the step, in whatever words the server says it", async () => {
    const alert = await failing({ ran: false, reason: "no_chat_model", ended: null }, "Aucun modèle.");
    expect(alert).toHaveTextContent(`${NOT_SET_UP}Your files were searched, and the passages found are below.The admin can switch them on in Settings.`);
  });

  it("goes by how the server is set up, read anew, where the steps are gone", async () => {
    await failing({ ended: "failed", message: "Aucune réponse." }, "Aucune réponse.");
    expect(screen.queryByText(NOT_SET_UP)).toBeNull();
    setup = { ...DEFAULTS, left_out: [{ step: "answer", reason: "no_chat_model", why: "" }] };
    await reload();
    expect(screen.getByRole("alert")).toHaveTextContent(NOT_SET_UP);
  });

  describe("while the chosen chat model cannot be used", () => {
    const notInUse = () => failing({ ran: false, reason: "chat_model_not_in_use", ended: null }, MODEL_NOT_IN_USE);
    const SAID = `The answer couldn’t be written.${MODEL_NOT_IN_USE} Your files were searched, and the passages found are below.`;

    it("says that, and not that none is chosen", async () => {
      expect((await notInUse()).textContent).toBe(SAID);
      expect(screen.queryByRole("link", { name: "See why in Settings" })).toBeNull();
    });

    it("still says it once the steps are gone", async () => {
      await notInUse();
      setup = { ...DEFAULTS, left_out: [{ step: "answer", reason: "chat_model_not_in_use", why: MODEL_NOT_IN_USE }] };
      await reload();
      expect(screen.getByRole("alert")).toHaveTextContent(MODEL_NOT_IN_USE);
      expect(screen.queryByText(NOT_SET_UP)).toBeNull();
    });

    it("leads the admin to the reason", async () => {
      who.is_admin = true;
      expect((await notInUse()).textContent).toBe(`${SAID}See why in Settings`);
      expect(screen.getByRole("link", { name: "See why in Settings" })).toHaveAttribute("href", "/settings");
    });
  });

  it("does not take the provider's own words for a code", async () => {
    expect(await failing({ ended: "failed" }, "OpenAI: no chat model is set up yet")).toHaveTextContent("The answer couldn’t be written.The chat model did not answer. OpenAI: no chat model is set up yet");
  });
});

describe("what a step shows", () => {
  const followed = async (of?: SearchSteps) => {
    window.localStorage.setItem("rag_answer_steps", "open");
    await open();
    await answered("And what do they eat?", of);
  };

  it("The question: what was asked, what was searched for, and how one became the other", async () => {
    await followed();
    const question = look("The question");
    expect(question.getByText("You asked").nextElementSibling).toHaveTextContent("And what do they eat?");
    expect(question.getByText("Searched for").nextElementSibling).toHaveTextContent("What do penguins eat?");
    expect(question.getByText("What the chat model was given")).toBeInTheDocument();
    expect(question.getByText(/^Rewrite the last question/)).toBeInTheDocument();
    expect(question.getByText("Written by openai/gpt-oss-120b.")).toBeInTheDocument();
    expect(question.getByText(STEPS.reworded.name).parentElement).toHaveTextContent(NOT_RUN.switched_off);
  });

  it("The question: that the previous one was put in front when the chat model was no help", async () => {
    const restated = { ...followUp.question.restated, method: "previous_question", problem: "no_usable_question", reply: "" } as const;
    await followed({ ...followUp, question: { ...followUp.question, restated } });
    expect(look("The question").getByText(/couldn’t be used, so your previous question was added in front/)).toBeInTheDocument();
  });

  it("The question: that no call to the chat model was free to restate it", async () => {
    const restated = { ...followUp.question.restated, method: "previous_question" as const, problem: "no_call_left" as const, messages: [], reply: null };
    await followed({ ...followUp, question: { ...followUp.question, restated } });
    expect(look("The question").getByText(/was busy, so your previous question was added in front/)).toBeInTheDocument();
    expect(look("The question").queryByText("What the chat model was given")).toBeNull();
  });

  it("the two searches: their passages in order, each with its score", async () => {
    await followed();
    const rows = (name: string) => texts(look(name).getAllByRole("listitem"));
    expect(rows("Meaning search")).toEqual([
      expect.stringMatching(/^Place 1Penguins.*similarity: 0\.728$/), expect.stringMatching(/^Place 2Colonies.*similarity: 0\.588$/),
      expect.stringMatching(/^Place 3Camels.*similarity: 0\.303$/), expect.stringMatching(/^Place 4Otters.*similarity: 0\.248$/),
    ]);
    expect(rows("Word search")).toEqual([
      expect.stringMatching(/^Place 1Penguins.*score: 0\.794$/), expect.stringMatching(/^Place 2Camels.*score: 0\.339$/), expect.stringMatching(/^Place 3Colonies.*score: 0\.323$/),
    ]);
    expect(inside("Meaning search").getByText("Made by sentence-transformers/all-MiniLM-L6-v2.")).toBeInTheDocument();
    expect(inside("Meaning search").getByText("Compared with every passage you may search")).toBeInTheDocument();
  });

  it("shows of every passage row that it opens, with the sign beside where the passage is from", async () => {
    await followed();
    const rows = look("Meaning search").getAllByRole("listitem");
    expect(rows.map((row) => row.querySelector("button[aria-expanded] .onward svg") !== null)).toEqual(rows.map(() => true));
  });

  it("Merge: who rose and who fell, and the sum behind the passage that is pressed", async () => {
    const shown: string[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) { shown.push(this.textContent!); });
    await followed();
    const merge = look("Merge");
    expect(shown).toEqual([]);
    expect(merge.getByText("1 / (60 + place)", { exact: false })).toBeInTheDocument();
    const chart = within(merge.getByRole("figure", { name: "How the two searches were merged" }));
    fireEvent.click(chart.getByRole("button", { name: /^Colonies/ }));
    expect(merge.getByText("A penguin colony can hold thousands of birds. They huddle together to keep warm.")).toBeInTheDocument();
    expect(merge.getByText(/^Its score:/)).toHaveTextContent("Its score: 1/62 + 1/63 = 0.0320");
    expect(shown).toEqual([expect.stringMatching(/^A penguin colony/)]);
    fireEvent.click(chart.getByRole("button", { name: /^Colonies/ }));
    expect(merge.queryByText(/^Its score:/)).toBeNull();
  });

  it("Second reading: only a line that says why, with nothing to open, when it did not run", async () => {
    await followed();
    expect(line("Second reading")).toBe(`Did not run. ${NOT_RUN.switched_off}`);
    expect(step("Second reading")).toBeNull();
  });

  it.each(["question", "meaning_search", "word_search", "merge", "sent_on", "prompt", "answer"] as const)("%s: one sentence, what came out, and one press away a setting, something to try and the way to more", async (id) => {
    await followed();
    const { name, what, how, look: lookAt, inShort, tryThis } = STEPS[id];
    const told = look(name);
    expect(told.getByText(what)).toBeInTheDocument();
    const more = told.getByText("Its setting, and one thing to try").closest("details")!;
    expect(more).not.toHaveAttribute("open"); // help is one press away
    expect(more).toHaveTextContent(`Setting${inShort}Try this${tryThis}How it works`);
    expect(within(more).getByRole("link", { hidden: true })).toHaveAttribute("href", learnHref(`step-${id}`));
    const panel = more.parentElement!;
    for (const elsewhere of [how, lookAt]) expect(panel).not.toHaveTextContent(elsewhere);
  });

  it("has no pill that only repeats the name of its step", async () => {
    await followed();
    everyStep();
    const pills = within(thread()).getAllByRole("button", { name: /: what it means$/ }).map((pill) => pill.textContent);
    expect(pills).toEqual(expect.arrayContaining(["BM25", "RRF", "generation"]));
    expect(pills).not.toContain("prompt");
  });

  it("The prompt: says so when a passage is not found in it, and does not claim that all are marked", async () => {
    window.localStorage.setItem("rag_answer_steps", "open");
    await open();
    await ask("And what do they eat?");
    const [system, user] = followUpPrompt.messages;
    await say(...searched(), steps({ prompt: { ...followUpPrompt, messages: [system, { ...user, content: user.content.replace(sourcesOf(followUp)[1].text, "…") }] } }));
    expect(look("The prompt").getByText("1 of the 2 passages are marked")).toBeInTheDocument();
  });

  it("Second reading: the new order, and how far each passage moved", async () => {
    await followed(everythingOn);
    const rows = texts(look("Second reading").getAllByRole("listitem"));
    expect(rows).toEqual([
      expect.stringMatching(/^Place 1Penguins.*score: 6\.42$/), expect.stringMatching(/^Place 2Camels.*up 1.*score: −4\.87$/),
      expect.stringMatching(/^Place 3Colonies.*down 1.*score: −7\.15$/), expect.stringMatching(/^Place 4Otters.*score: −9\.30$/),
    ]);
  });

  it("Meaning search: a long name goes on in the next line, one that is far too long is cut after a word, and an open passage has it whole", async () => {
    const [long, longer] = ["From the Earth to the Moon, and a Trip Round It, by Verne", `Minutes of the general meeting of the society for plants, water and weather, with ${"all the corrections ".repeat(9)}asked for`];
    const [first, second, third] = everythingOn.meaning_search.lists[0].passages.map((passage) => passage.chunk_id);
    const passages = Object.fromEntries(Object.entries(everythingOn.passages).map(([id, passage]) => [id, { ...passage, document_name: id === first ? `${long}.txt` : id === second ? `${longer}.pdf` : id === third ? `${"x".repeat(120)}.txt` : passage.document_name }]));
    await open();
    await answered(undefined, { ...everythingOn, passages });
    showSteps();
    fireEvent.click(step("Meaning search"));
    const rows = within(row("Meaning search")).getByLabelText("Passages, most similar first").querySelectorAll<HTMLElement>(":scope > li > button");
    const names = () => [...rows].slice(0, 3).map((one) => one.querySelector("bdi")!);
    expect(names().map((name) => name.textContent)).toEqual([long, "Minutes of the general meeting of the society for plants…", `${"x".repeat(60)}…`]);
    for (const name of names()) expect(name.closest(".truncate, [class*=line-clamp]")).toBeNull();
    for (const one of [...rows].slice(1, 3)) fireEvent.click(one);
    expect(names().map((name) => name.textContent)).toEqual([long, longer, "x".repeat(120)]);
  });

  it("Keep the best few: the numbers the answer cites, and what was left out", async () => {
    await followed();
    const kept = look("Keep the best few");
    expect(texts(kept.getAllByRole("listitem"))).toEqual([
      expect.stringMatching(/^Place 1Penguins passage 1kept as passage 11/), expect.stringMatching(/^Place 2Colonies passage 1kept as passage 22/),
      expect.stringMatching(/^Place 3Camels passage 1Camels live/), expect.stringMatching(/^Place 4Otters passage 1Otters float/),
    ]);
    expect(kept.getByText("Left out")).toBeInTheDocument();
  });

  it("The prompt: every message as it was sent, with the passages marked", async () => {
    await followed();
    const prompt = look("The prompt");
    const marks = [...row("Answer").querySelectorAll("mark")];
    expect(marks.map((mark) => mark.textContent)).toEqual(sourcesOf(followUp).map((source) => source.text));
    const [rules, given] = followUpPrompt.messages.map(({ content }) => content);
    expect(marks[0].closest("pre")!.textContent).toBe(given);
    expect(prompt.getByText(/^Answer the question at the end/).closest("pre")!.textContent).toBe(rules);
    for (const label of ["The rules (system message)", "The passages and the question (user message)"]) expect(prompt.getByText(label)).toBeInTheDocument();
    for (const fact of ["Groq", "openai/gpt-oss-120b"]) expect(prompt.getByText(fact)).toBeInTheDocument();
  });

  it("The prompt: what was sent along, by a plain name, with the provider’s own beside it", async () => {
    const settings = { ...followUpPrompt.settings, output_config: { effort: "low" }, top_logprobs: null };
    window.localStorage.setItem("rag_answer_steps", "open");
    await open();
    await ask("And what do they eat?");
    await say(...searched(), steps({ prompt: { ...followUpPrompt, settings } }));
    const prompt = look("The prompt");
    const row = (name: string) => prompt.getByText(name).closest("dl > div");
    expect(row("Longest answer")).toHaveTextContent(/^Longest answermax_completion_tokens4,096 tokens$/);
    expect(row("Room for chance")).toHaveTextContent(/^Room for chancetemperature0\.7$/);
    expect(row("Sent word by word")).toHaveTextContent(/^Sent word by wordstreamYes$/);
    expect(row("How hard it thinks first")).toHaveTextContent(/^How hard it thinks firsteffortlow$/);
    expect(row("top_logprobs")).toHaveTextContent(/^top_logprobsnull$/); // one without a plain name yet
    for (const [name, id] of [["max_completion_tokens", "max-tokens"], ["stream", "stream"], ["effort", "reasoning-effort"]] as const) {
      fireEvent.click(prompt.getByRole("button", { name: `${name}: what it means` }));
      expect(screen.getByText(GLOSSARY[id].definition)).toBeInTheDocument();
    }
  });

  it.each([
    [1, "1 file was passed over, because another embedding model made its vectors and those cannot be compared with the question’s."],
    [2, "2 files were passed over, because another embedding model made their vectors and those cannot be compared with the question’s."],
  ])("Meaning search: that it passed %s over, and why", async (left_out, said) => {
    await followed({ ...followUp, meaning_search: { ...followUp.meaning_search, left_out, lists: [{ ...followUp.meaning_search.lists[0], passages: [] }] } });
    const search = look("Meaning search");
    expect(search.getByText(said)).toBeInTheDocument();
    expect(search.getByText("Nothing.")).toBeInTheDocument();
  });

  it("Meaning search: nothing of the kind when it looked in every file", async () => {
    await followed();
    expect(look("Meaning search").queryByText(/passed over/)).toBeNull();
  });

  it("The prompt: says so under a message that came only as its beginning", async () => {
    window.localStorage.setItem("rag_answer_steps", "open");
    await open();
    await ask("And what do they eat?");
    const [system, user] = followUpPrompt.messages;
    await say(...searched(), steps({ prompt: { ...followUpPrompt, messages: [system, { ...user, chars: 412_000 }] } }));
    expect(look("The prompt").getAllByText(/^This is the beginning of what was sent/).map((said) => said.textContent)).toEqual(["This is the beginning of what was sent: 412,000 characters in all."]);
  });

  it("Answer: how it ended, its tokens and its time", async () => {
    await followed();
    const answer = look("Answer");
    const fact = (name: string) => answer.getByText(name).nextElementSibling;
    expect(fact("How it ended")).toHaveTextContent("Finished");
    expect(fact("In the provider’s own word")).toHaveTextContent("stop");
    expect(fact("It read")).toHaveTextContent("187");
    expect(fact("It wrote")).toHaveTextContent("64 of at most 4,096");
    expect(fact("Of those, thinking first")).toHaveTextContent("41");
    expect([fact("Finding the passages"), fact("Writing the answer"), fact("In all")].map((time) => time!.textContent)).toEqual(["time: 100 ms", "time: 150 ms", "time: 250 ms"]);
  });

  it("Answer: the same times as under the answer, printed the same way", async () => {
    window.localStorage.setItem("rag_answer_steps", "open");
    await open();
    await ask("And what do they eat?");
    await say(...searched(), prompted, steps({ answer: followUpAnswer }), ["done", { answer: ANSWER, metrics: { retrieval_time_ms: 123.4, generation_time_ms: 1111, total_time_ms: 1234.4, num_context_docs: 2 } }]);
    await say();
    const answer = look("Answer");
    expect(["Finding the passages", "Writing the answer", "In all"].map((name) => answer.getByText(name).nextElementSibling!.textContent)).toEqual(["time: 120 ms", "time: 1.1 s", "time: 1.2 s"]);
    // Under the answer the whole time alone: what is in it takes a press.
    expect(screen.queryByText(/wrote in|found 2 passages/)).toBeNull();
    // What each of them is takes a press, so that a phone can say it too.
    fireEvent.click(screen.getByRole("button", { name: "1.2 s, what these times are" }));
    expect(screen.getByRole("dialog", { name: "How long it took" })).toHaveTextContent("Finding the passages120 msWriting the answer1.1 sIn all1.2 s");
  });

  it("only the way to how a step works, where there is nothing to set and nothing to try", () => {
    const { container } = render(<Notes id="meaning_search" example />);
    expect(container).toHaveTextContent(/^How it works$/);
    expect(screen.getByRole("link")).toHaveAttribute("href", learnHref("step-meaning_search"));
  });

  it("says once why there are no times, and gives them where there are", async () => {
    await followed();
    expect(screen.getAllByText(TIMINGS_WITHHELD)).toHaveLength(1);
    cleanup();
    window.localStorage.clear();
    await followed(everythingOn);
    expect(screen.queryByText(TIMINGS_WITHHELD)).toBeNull();
    expect(look("Meaning search").getByText("9.8 ms")).toBeInTheDocument();
  });

  it("the lists of each wording, when the question was reworded", async () => {
    await followed(everythingOn);
    const question = look("The question");
    expect(texts(question.getAllByRole("listitem"))).toEqual(["What do penguins eat?", "What is the diet of a penguin?"]);
    const meaning = look("Meaning search");
    fireEvent.change(meaning.getByLabelText("Searched for"), { target: { value: "1" } });
    expect(meaning.getAllByRole("listitem")[0]).toHaveTextContent("0.691");
    // An imagined answer is searched for by meaning only.
    const merge = look("Merge");
    fireEvent.change(merge.getByLabelText("Searched for"), { target: { value: "2" } });
    const chart = merge.getByRole("figure", { name: "How the two searches were merged" });
    expect(chart).toHaveTextContent("Meaning search");
    expect(chart).not.toHaveTextContent("Word search");
  });
});

describe("a passage in a step", () => {
  const passages = async (of?: SearchSteps) => {
    window.localStorage.setItem("rag_answer_steps", "open");
    await open();
    await ask("What do penguins eat?");
    await say(...searched(of));
    return look("Meaning search");
  };
  const finish = async () => { await say(prompted, ...written); await say(); };

  it("opens in place, says how it fared, and leads to its card when it was kept", async () => {
    const meaning = await passages();
    await finish();
    const colonies = meaning.getByRole("button", { name: /Colonies/ });
    fireEvent.click(colonies);
    expect(colonies).toHaveAttribute("aria-expanded", "true");
    expect(meaning.getByText("2nd in meaning search, 3rd in word search, 2nd after the merge, then kept as passage 2.")).toBeInTheDocument();
    expect(document.getElementById("passage-2")).toBeNull(); // one press away, as it holds no marked sentence
    fireEvent.click(meaning.getByRole("button", { name: "Go to passage 2" }));
    expect(document.getElementById("passage-2")).toHaveClass("bg-accent-soft");
  });

  it("leads nowhere when it was left out, or while there are no cards yet", async () => {
    const meaning = await passages();
    fireEvent.click(meaning.getByRole("button", { name: /Colonies/ }));
    expect(meaning.queryByRole("button", { name: /^Go to passage/ })).toBeNull();
    await finish();
    expect(meaning.getByRole("button", { name: "Go to passage 2" })).toBeInTheDocument();
    fireEvent.click(meaning.getByRole("button", { name: /Otters/ }));
    expect(meaning.getByText("4th in meaning search, no place in word search, 4th after the merge, then left out.")).toBeInTheDocument();
    expect(meaning.getAllByRole("button", { name: /^Go to passage/ })).toHaveLength(1);
  });

  it("says so when only its beginning came along", async () => {
    const long = { ...followUp.passages[PENGUINS], text: "Penguins dive. ".repeat(134).slice(0, 2000), chars: 5200 };
    const meaning = await passages({ ...followUp, passages: { ...followUp.passages, [PENGUINS]: long } });
    fireEvent.click(meaning.getByRole("button", { name: /Penguins/ }));
    expect(meaning.getByText("These are its first 2,000 characters, of 5,200 characters in all.")).toBeInTheDocument();
  });
});

describe("other scripts", () => {
  it("run in their own direction, whatever is around them", async () => {
    const arabic: SearchSteps = {
      ...everythingOn,
      question: { ...everythingOn.question, asked: "ماذا تأكل البطاريق؟", reworded: { ...everythingOn.question.reworded, phrasings: ["ما هو غذاء البطريق؟"] } },
      passages: { ...everythingOn.passages, [PENGUINS]: { ...everythingOn.passages[PENGUINS], document_name: "البطاريق.txt", text: "تأكل البطاريق الأسماك.", chars: 22 } },
    };
    window.localStorage.setItem("rag_answer_steps", "open");
    await open();
    await answered("ماذا تأكل البطاريق؟", arabic);
    const question = look("The question");
    for (const said of question.getAllByText("ماذا تأكل البطاريق؟")) expect(said).toHaveAttribute("dir", "auto");
    // The number of a wording stays where the reader of the page looks for it.
    expect(question.getByText("ما هو غذاء البطريق؟").tagName).toBe("BDI");
    const meaning = look("Meaning search");
    expect(within(meaning.getByRole("list")).getByText("البطاريق").tagName).toBe("BDI");
    fireEvent.click(meaning.getByRole("button", { name: /البطاريق/ }));
    expect(meaning.getByText("تأكل البطاريق الأسماك.")).toHaveAttribute("dir", "auto");
  });
});

describe("a search for passages only", () => {
  it("has the same steps, as far as they go", async () => {
    await open();
    passagesOnly();
    await ask("What do penguins eat?");
    expect(asked("/api/v1/search")).toMatchObject([{ query: "What do penguins eat?", return_steps: true }]);
    showSteps();
    expect(title("How these passages were found")).toBeInTheDocument();
    // The tab over it does not speak of an answer that was never asked for.
    expect(screen.getByRole("tab", { name: "How they were found" })).toBeInTheDocument();
    expect(screen.getByText("Searched 4 passages: 4 by meaning + 3 by words, 4 after merging, read 4 again, kept 2")).toBeInTheDocument();
    expect(texts(within(thread()).getAllByRole("heading", { level: 3 }))).toEqual(["Meaning search", "Word search", "Merge", "Second reading", "Keep the best few"]);
    everyStep();
    expect(within(thread()).queryByText("The prompt")).toBeNull();
  });
});

describe("an answer from before", () => {
  const NOT_KEPT = /^Steps aren’t saved\./;

  it("says that its steps were not kept, and can be asked again", async () => {
    await open();
    await answered();
    await reload();
    expect(screen.getByText("Steps weren’t saved.")).toBeInTheDocument();
    expect(asked("/api/v1/ask")).toHaveLength(1);
    showSteps();
    expect(screen.getByText(NOT_KEPT)).toBeInTheDocument();
    await act(async () => press("Ask again"));
    expect(asked("/api/v1/ask")).toMatchObject([{ query: "What do penguins eat?" }, { query: "What do penguins eat?" }]);
    expect(asked("/api/v1/ask")[1]).not.toHaveProperty("history");
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus(); // the button is gone, and the answer is written there
    await say(...searched());
    expect(statuses()[0]).toBe("done");
  });

  it("is asked again in the light of the answers before it, and of no others", async () => {
    await open();
    await answered();
    await followOn("And where do they live?");
    await say(...searched(), prompted, ...written);
    await say();
    await reload();
    showSteps();
    await act(async () => press("Ask again"));
    expect(asked("/api/v1/ask").at(-1)).toMatchObject({ query: "And where do they live?", history: [{ question: "What do penguins eat?" }] });
  });

  it("is searched for again when it was a search, in the file it was about", async () => {
    await open();
    passagesOnly();
    fireEvent.change(screen.getByLabelText("Look in"), { target: { value: files[0] } });
    await ask("penguins");
    await reload();
    showSteps();
    await act(async () => press("Ask again"));
    expect(asked("/api/v1/search")[1]).toMatchObject({ query: "penguins", document_ids: [files[0]] });
    expect(asked("/api/v1/ask")).toEqual([]);
  });

  it("cannot be asked again when the file it looked in is gone", async () => {
    await open();
    fireEvent.change(screen.getByLabelText("Look in"), { target: { value: files[0] } });
    await answered();
    files = ["another"];
    await reload();
    showSteps();
    expect(screen.getByText(NOT_KEPT)).toBeInTheDocument();
    expect(screen.queryByText("Ask again")).toBeNull();
  });

  it("says the same of an earlier question of the conversation, once it is opened", async () => {
    await open();
    await answered();
    await followOn("And where do they live?");
    await say(...searched(), prompted, ...written);
    await say();
    const earlier = within(screen.getByLabelText("Earlier in this conversation"));
    expect(earlier.getByText("Steps weren’t saved.")).toBeInTheDocument();
    expect(screen.queryByText(NOT_KEPT)).toBeNull();
    fireEvent.click(earlier.getByText("Why?"));
    expect(screen.getByText(NOT_KEPT)).toBeInTheDocument();
    await act(async () => press("Ask again"));
    expect(asked("/api/v1/ask")).toHaveLength(3);
    expect(asked("/api/v1/ask")[2]).toMatchObject({ query: "What do penguins eat?" });
    expect(asked("/api/v1/ask")[2]).not.toHaveProperty("history");
  });
});

describe("on a phone", () => {
  beforeEach(() => {
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: query.startsWith("(max-width"), addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
  });

  it("has the answer first, then the box for the next question, and under that what it goes by", async () => {
    await open();
    await answered();
    const [answer, followUp, count] = [screen.getByRole("heading", { level: 1 }), screen.getByLabelText("Ask a follow-up"), screen.getByLabelText("Passages to read")];
    const comesBefore = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect([comesBefore(answer, followUp), comesBefore(followUp, count)]).toEqual([true, true]);
  });

  it("has the sources and the steps over the answer, once one of them is asked for", async () => {
    await open();
    await answered();
    expect(screen.queryByText("Cited passages")).toBeNull();
    showSteps();
    const drawer = screen.getByRole("dialog", { name: "Sources and steps of the answer" });
    expect(within(drawer).getByText("How this answer was made", { selector: "h2" })).toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole("button", { name: "Close" }));
    expect(drawer).not.toHaveAttribute("open");
    fireEvent.click(screen.getByLabelText("Passage 1, from Penguins"));
    expect(drawer).toHaveAttribute("open");
    expect(document.getElementById("passage-1")).toHaveClass("bg-accent-soft");
  });

  it("has the conversations one press away", async () => {
    await open();
    await answered();
    press("New question");
    press("Your conversations");
    const drawer = screen.getByRole("dialog", { name: "Your conversations" });
    await act(async () => { fireEvent.click(within(drawer).getByRole("button", { name: /^What do penguins eat\?/ })); });
    expect(drawer).not.toHaveAttribute("open");
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  });

  it("has where to look at hand beside an answer, since the column that has it is out of sight", async () => {
    await open();
    await answered();
    fireEvent.change(screen.getByLabelText("Look in"), { target: { value: files[0] } });
    press("New question");
    expect(screen.getByLabelText("Look in")).toHaveDisplayValue("Penguins");
    await ask("What do penguins eat?");
    expect(asked("/api/v1/ask").at(-1)).toMatchObject({ document_ids: [files[0]] });
  });
});

it("leads to the files from both ends of the room", async () => {
  await open();
  expect(screen.getByRole("link", { name: "See all 1" })).toHaveAttribute("href", "/files");
  await answered();
  expect(screen.getByRole("link", { name: "See all 1" })).toHaveAttribute("href", "/files");
});
