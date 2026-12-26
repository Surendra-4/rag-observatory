import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AskPage } from "@/components/ask/AskPage";
import { DEFAULTS } from "@/content/pipelines";
import type { RetrievalResult, Spent } from "@/lib/api";
import type { Pipeline, SavedPipeline } from "@/lib/api/pipelines";
import type { SearchSteps } from "@/lib/api/steps";
import { AskProvider, useAsk } from "@/lib/ask/AskContext";
import { forgetConversations, readConversations } from "@/lib/ask/conversations";
import { noteWhatTheServerSays } from "@/lib/serverSays";
import { AccountServer, signInAs } from "../setup/accountServer";
import { setWindow } from "../setup/window";
import { followUp, followUpAnswer, followUpPrompt } from "../unit/penguins";
import { held, json } from "../unit/studyServer";

const auth = vi.hoisted(() => ({ user: { id: "asha", is_admin: false } }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/ask" }));

const AS_THE_SITE = "As the site does it";
const [TIDY, SHORT] = ["0f".repeat(16), "1e".repeat(16)];

const saved = (id: string, name: string, more: Partial<SavedPipeline> = {}, sent: Partial<Pipeline["sent"]> = {}): SavedPipeline => ({
  id, name, in_use: false, rev: 1, updated_at: 1_766_600_000, pipeline: { ...DEFAULTS, sent: { ...DEFAULTS.sent, ...sent } },
  set: { state: "library", made: 0, of: null, stale: 0 }, ...more,
});

/** The server's side of the account's pipelines (src/pipelines/store.py), and of the questions. */
let own: SavedPipeline[];
/** What is left of the chat model today, for this account. */
let left: number | null;
/** Everything that was asked of the server but the conversations, as it left the browser. */
let sent: Array<{ what: string; body: string | undefined }>;
/** What the next requests get in place of their usual answer, by "PUT /pipelines" and the like. */
let instead: Record<string, Array<Response | Promise<Response>>>;
let account: AccountServer;
/** Sends the next events of the answer that is being written; without any, ends it. */
let say: (...events: Said[]) => Promise<void>;

type Said = [name: string, data: object];

const refusal = (status: number, code: string, message: string, details: object | null = null) => json({ code, message, details, request_id: "r" }, status);
const NO_SUCH = () => refusal(404, "not_found", "There is no such pipeline.");
const notNow = (seconds: number) => ({ message: `The chat model answers only so many questions a minute, and this minute’s are used up. Try again in ${seconds} seconds.`, code: "not_now", details: { retry_after_s: seconds } });

function answerTo(method: string, path: string, body: string | undefined): Response | object {
  const id = path.split("/").at(-1)!;
  if (path === "/pipelines") return { pipelines: own, most: 5, server: DEFAULTS, offered: [], request_id: "r" };
  if (path === "/budget") return { calls: left === null ? null : { left: 90, of: 100, resets_at: null }, yours: left === null ? null : { questions: { left, of: 30, resets_at: null }, measuring: null }, passages: null, request_id: "r" };
  if (method === "PUT") {
    const [was, asked] = [own.find((one) => one.id === id), JSON.parse(body!)];
    if (!was) return NO_SUCH();
    if (was.rev !== asked.rev) return refusal(409, "changed_elsewhere", "This pipeline was changed in another tab or on another device. Load it again, then make your change.");
    own = own.map((one) => (one.id === id ? { ...one, in_use: asked.in_use, rev: one.rev + 1 } : asked.in_use ? { ...one, in_use: false } : one));
    return { entry: own.find((one) => one.id === id), request_id: "r" };
  }
  if (path === "/documents") return { documents: [{ doc_id: "doc_1", document_name: "Penguins.txt", chunk_count: 4 }], total_documents: 1, total_chunks: 4, request_id: "r" };
  if (path === "/search") return JSON.parse(body!).pipeline && !own.some((one) => one.id === JSON.parse(body!).pipeline) ? NO_SUCH() : { results: sources, request_id: "r", steps: followUp };
  if (path === "/ask") {
    const { pipeline } = JSON.parse(body!);
    if (pipeline && !own.some((one) => one.id === pipeline)) return NO_SUCH();
    return new Response(new ReadableStream<Uint8Array>({
      start(stream) {
        say = (...events) => act(async () => {
          for (const [event, data] of events) stream.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify({ request_id: "r", ...data })}\n\n`));
          if (!events.length) stream.close();
        });
      },
    }));
  }
  return new Promise(() => {}); // how the server is set up, which nothing here is about
}

const sources = followUp.sent_on.passages.map(({ chunk_id }): RetrievalResult => ({
  text: followUp.passages[chunk_id].text, chunk_id, doc_id: "doc_1", document_name: "Penguins.txt", page_number: null, chunk_index: 0, hybrid_score: 0.03, rrf_score: 0.03, metadata: {},
}));

beforeAll(() => setWindow(1440));
beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  forgetConversations("asha");
  signInAs("asha");
  account = new AccountServer(sources);
  own = [saved(TIDY, "Tidy notes"), saved(SHORT, "Short passages")];
  left = null;
  sent = [];
  instead = {};
  noteWhatTheServerSays({ pipelines: true });
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const [method, path, body] = [init.method ?? "GET", new URL(address).pathname.replace("/api/v1", ""), init.body as string | undefined];
    const what = `${method} ${path.startsWith("/pipelines/") ? "/pipelines" : path}`;
    sent.push({ what, body });
    const got = await (instead[what]?.shift() ?? answerTo(method, path, body));
    return got instanceof Response ? got : json(got);
  });
});
afterEach(() => {
  cleanup();
  noteWhatTheServerSays({});
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const metrics = { retrieval_time_ms: 100, generation_time_ms: 150, total_time_ms: 250, num_context_docs: 2 };
const ANSWER = "Penguins eat fish, krill and squid [1].";
const spent = (left_today: number | null): Spent => ({ calls: [], read: 0, wrote: 0, cost: null, stages: [], left_today, under_way: 0 });
const searched = (steps: SearchSteps = followUp): Said[] => [["sources", { sources, search_query: "q" }], ["steps", { steps }]];
const written = (more: object = {}): Said[] => [["steps", { steps: { prompt: followUpPrompt } }], ["token", { token: ANSWER }], ["steps", { steps: { answer: followUpAnswer } }], ["done", { answer: ANSWER, metrics, ...more }]];

const open = () => act(async () => { render(<AskProvider><AskPage /></AskProvider>); });
const reload = async () => { cleanup(); await open(); };
const ask = (question = "What do penguins eat?") => act(async () => {
  const [box] = screen.getAllByRole("textbox");
  fireEvent.change(box, { target: { value: question } });
  fireEvent.submit(box.closest("form")!);
});
const answered = async (question?: string, more?: object, steps?: SearchSteps) => {
  await ask(question);
  await say(...searched(steps), ...written(more));
  await say();
};
const choice = () => screen.queryByRole<HTMLSelectElement>("combobox", { name: "Pipeline" });
const choose = (name: string) => act(async () => { fireEvent.change(choice()!, { target: { value: own.find((one) => one.name === name)?.id ?? "" } }); });
/** What a list shows as chosen. The test browser keeps the first `selectedOptions` it was asked for. */
const shows = (list: HTMLSelectElement) => list.options[list.selectedIndex].textContent;
const chosen = () => shows(choice()!);
const toRead = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Passages to read" });
const bodies = (what = "POST /ask") => sent.filter((one) => one.what === what).map(({ body }) => body);
const asked = (what?: string) => bodies(what).map((body) => JSON.parse(body!));
/** What the box to ask in says under its choices. */
const note = () => choice()?.closest("form")!.querySelector("[role=status]")?.textContent ?? null;
const foot = () => screen.getByText(/^(Found in|Looked in)/).parentElement!.textContent;
const back = () => act(async () => { window.dispatchEvent(new Event("focus")); });

describe("without pipelines", () => {
  const FIRST = `{"query":"What do penguins eat?","k_docs":3,"return_sources":true,"return_steps":true,"stream":true}`;
  const SECOND = `{"query":"And camels?","k_docs":8,"return_sources":true,"history":[{"question":"What do penguins eat?","answer":"${ANSWER}"}],"return_steps":true,"stream":true}`;
  const SEARCH = `{"query":"Bins","k":5,"return_steps":true}`;
  const goThrough = async () => {
    await open();
    await answered();
    fireEvent.change(toRead(), { target: { value: "8" } });
    await answered("And camels?");
    fireEvent.click(screen.getByText("Passages only"));
    await ask("Bins");
    return document.querySelector("form")!.outerHTML;
  };

  it("asks byte for byte what it always did, whether the server has none or the person has none", async () => {
    own = [];
    const withNone = await goThrough();
    expect(bodies()).toEqual([FIRST, SECOND]);
    expect(bodies("POST /search")).toEqual([SEARCH]);
    expect(sent.some(({ what }) => what === "GET /budget")).toBe(false);
    expect(choice()).toBeNull();
    const kept = JSON.stringify(readConversations("asha").map(({ turns }) => turns.map(({ id: _, ...turn }) => turn)));
    expect(kept).not.toContain("pipeline");
    expect(JSON.stringify(account.asked)).not.toContain("pipeline");

    cleanup();
    window.localStorage.clear();
    window.sessionStorage.clear();
    forgetConversations("asha");
    noteWhatTheServerSays({});
    sent = [];
    const onAnother = await goThrough();
    expect(bodies()).toEqual([FIRST, SECOND]);
    expect(bodies("POST /search")).toEqual([SEARCH]);
    expect(sent.filter(({ what }) => /pipelines|budget/.test(what))).toEqual([]);
    expect(onAnother).toBe(withNone); // the box to ask in is the same, to the last class
  });

  it("goes as the site does it, byte for byte, while that is the choice", async () => {
    await open();
    await answered();
    expect(chosen()).toBe(AS_THE_SITE);
    expect(bodies()).toEqual([FIRST]);
    expect(foot()).toMatch(/Found in 1 file250 ms/);
  });
});

describe("the choice", () => {
  it("is one control with a name, whose first choice is the site’s own way", async () => {
    await open();
    expect(choice()!.tagName).toBe("SELECT"); // the browser's own: arrow keys, letters and a phone's picker come with it
    expect([...choice()!.options].map((option) => option.textContent)).toEqual([AS_THE_SITE, "Tidy notes", "Short passages"]);
    expect(choice()!.closest("form")!.querySelectorAll("button[type=submit]")).toHaveLength(1);
    expect(note()).toBeNull();
  });

  it("is the one that the server has in use, and is kept there alone", async () => {
    own[0].in_use = true;
    await open();
    expect(chosen()).toBe("Tidy notes");
    const before = Object.keys(window.localStorage).length;
    await choose("Short passages");
    expect(chosen()).toBe("Short passages");
    expect(asked("PUT /pipelines")).toEqual([{ rev: 1, in_use: true }]);
    expect(own.map((one) => one.in_use)).toEqual([false, true]);
    await choose(AS_THE_SITE);
    expect(asked("PUT /pipelines")[1]).toEqual({ rev: 2, in_use: false });
    expect(own.some((one) => one.in_use)).toBe(false);
    expect(Object.keys(window.localStorage)).toHaveLength(before);
    for (const storage of [window.localStorage, window.sessionStorage]) {
      for (let i = 0; i < storage.length; i++) expect(storage.getItem(storage.key(i)!)).not.toMatch(new RegExp(`${TIDY}|${SHORT}|Tidy|Short`));
    }
    await choose("Tidy notes");
    await reload();
    expect(chosen()).toBe("Tidy notes");
  });

  it("goes with the question, and how many passages only when the person says so", async () => {
    own[0] = saved(TIDY, "Tidy notes", { in_use: true }, { count: 4 });
    await open();
    expect(shows(toRead())).toBe("4");
    expect([...toRead().options].map((option) => option.textContent)).toEqual(["1", "2", "3", "4", "5", "8"]);
    await answered();
    expect(bodies()[0]).toBe(`{"query":"What do penguins eat?","return_sources":true,"pipeline":"${TIDY}","return_steps":true,"stream":true}`);
    fireEvent.change(toRead(), { target: { value: "8" } });
    await answered("And camels?");
    expect(asked()[1]).toMatchObject({ k_docs: 8, pipeline: TIDY, history: [{ question: "What do penguins eat?", answer: ANSWER }] });
    fireEvent.change(toRead(), { target: { value: "" } }); // its own number again
    fireEvent.click(screen.getByText("Passages only"));
    await ask("Bins");
    expect(asked("POST /search")).toEqual([{ query: "Bins", return_steps: true, pipeline: TIDY }]);
  });

  it("says that a pipeline goes by length where it does", async () => {
    own[0] = saved(TIDY, "Tidy notes", { in_use: true }, { characters: 3000 });
    await open();
    expect(shows(toRead())).toBe("By length");
    await ask();
    expect(asked()[0]).not.toHaveProperty("k_docs");
  });

  it("counts for a question asked in the same moment, before the server has heard of it", async () => {
    const answer = held<Response>();
    instead["PUT /pipelines"] = [answer.promise];
    await open();
    await choose("Tidy notes");
    await ask();
    expect(asked()[0].pipeline).toBe(TIDY);
  });

  it("is waited for by a question that comes before the list", async () => {
    own[0].in_use = true;
    const list = held<Response>();
    instead["GET /pipelines"] = [list.promise];
    await open();
    expect(choice()).toBeNull();
    await ask();
    expect(bodies()).toEqual([]);
    expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
    await act(async () => list.give(json({ pipelines: own, most: 5, server: DEFAULTS, offered: [], request_id: "r" })));
    expect(asked()[0].pipeline).toBe(TIDY);
    await say(...searched(), ...written());
    expect(foot()).toContain("Through “Tidy notes”");
    expect(readConversations("asha")[0].turns[0].pipeline).toEqual({ id: TIDY, name: "Tidy notes" });
  });

  it("is read again for a question asked from another room, which may have changed it", async () => {
    const Elsewhere = () => { const { ask: go } = useAsk(); return <button onClick={() => go("Bins?")}>Ask from here</button>; };
    const Rooms = ({ inAsk }: { inAsk: boolean }) => <AskProvider>{inAsk ? <AskPage /> : <Elsewhere />}</AskProvider>;
    let rerender!: ReturnType<typeof render>["rerender"];
    await act(async () => { ({ rerender } = render(<Rooms inAsk />)); });
    expect(chosen()).toBe(AS_THE_SITE);
    await act(async () => rerender(<Rooms inAsk={false} />));
    own[1] = { ...own[1], in_use: true, rev: 2 }; // "Use it in Ask", in the Build room
    await act(async () => { fireEvent.click(screen.getByText("Ask from here")); });
    expect(asked()[0].pipeline).toBe(SHORT);
  });

  it("cannot be changed while an answer is on its way", async () => {
    await open();
    await ask();
    expect(choice()).toBeDisabled();
  });

  it("says in words when few calls to the chat model are left, by what the last answer said", async () => {
    left = 5;
    await open();
    expect(note()).toBe("5 calls to the chat model left today.");
    await answered(undefined, { spent: spent(1) });
    expect(note()).toBe("1 call to the chat model left today.");
    await answered("And camels?", { spent: spent(0) });
    expect(note()).toBe("No calls to the chat model left today.");
    cleanup();
    left = 6;
    await open();
    expect(note()).toBeNull();
  });
});

describe("a saved turn", () => {
  it("says which pipeline it was asked through, on this device and on another", async () => {
    own[0].in_use = true;
    await open();
    await answered();
    expect(foot()).toMatch(/Found in 1 fileThrough “Tidy notes”250 ms/);
    await choose(AS_THE_SITE);
    await answered("And camels?");
    expect(foot()).not.toContain("Through");
    expect(screen.getByText(/^Through/)).toHaveTextContent("Through “Tidy notes”"); // the earlier one
    expect(account.asked.flatMap(({ changed }) => changed.flatMap(({ turns }) => turns)).map((turn) => (turn as { pipeline?: object }).pipeline)).toEqual([{ id: TIDY, name: "Tidy notes" }, undefined]);

    // Another device has nothing but what the account gives it.
    cleanup();
    window.localStorage.clear();
    window.sessionStorage.clear();
    forgetConversations("asha");
    await open();
    await act(async () => { fireEvent.click(screen.getByText("What do penguins eat?")); });
    expect(screen.getAllByText(/^Through/).map((line) => line.textContent)).toEqual(["Through “Tidy notes”"]);
  });

  it("goes by the name of today, and by the one of then once the pipeline is deleted", async () => {
    own[0].in_use = true;
    await open();
    await answered();
    own[0] = { ...own[0], name: "Tidier notes" };
    await reload();
    expect(foot()).toContain("Through “Tidier notes”");
    own = [own[1]];
    await reload();
    expect(foot()).toContain("Through “Tidy notes”, deleted since");
    // The next question goes as the site does it, which is said until it is asked, and not again.
    const LINE = "“Tidy notes” was deleted. Questions go as the site does it now.";
    expect([chosen(), note()]).toEqual([AS_THE_SITE, LINE]);
    expect(screen.queryByRole("dialog")).toBeNull();
    await answered("And camels?");
    expect(asked()[1]).not.toHaveProperty("pipeline");
    expect(asked()[1].k_docs).toBe(3);
    expect(note()).toBeNull();
  });

  it("from before there were pipelines opens as ever", async () => {
    noteWhatTheServerSays({});
    await open();
    await answered();
    const before = document.body.innerHTML;
    cleanup();
    own = [];
    noteWhatTheServerSays({ pipelines: true });
    await reload();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("What do penguins eat?");
    expect(before).toContain("Penguins eat fish");
    expect(screen.queryByText(/Through/)).toBeNull();
    expect(note()).toBeNull();
  });

  it("whose passages a pipeline made does not call their file deleted where their words are not here", async () => {
    const [first] = sources;
    first.chunk_id = "doc_1:0:0123abcd:89abcdef";
    try {
      own[0].in_use = true;
      await open();
      await answered();
      cleanup();
      window.localStorage.clear();
      window.sessionStorage.clear();
      forgetConversations("asha");
      account.forgetFile("doc_1"); // the library does not know this passage
      await open();
      await act(async () => { fireEvent.click(screen.getByText("What do penguins eat?")); });
      expect(document.body.textContent).toContain("Its words were not kept");
      expect(document.body.textContent).toContain("A pipeline made this passage, and its words were not kept with the answer. Ask again to see them.");
      expect(document.body.textContent).not.toMatch(/no longer in your files/i);
    } finally {
      first.chunk_id = followUp.sent_on.passages[0].chunk_id;
    }
  });
});

describe("when something is in the way", () => {
  it("falls back to the site’s way when the pipeline was deleted in another tab, and says so once", async () => {
    own[0].in_use = true;
    await open();
    own = [own[1]];
    await ask();
    expect(asked().map((body) => body.pipeline)).toEqual([TIDY, undefined]);
    expect(bodies()[1]).toBe(`{"query":"What do penguins eat?","k_docs":3,"return_sources":true,"return_steps":true,"stream":true}`);
    await say(...searched(), ...written());
    await say();
    expect(note()).toBe("“Tidy notes” was deleted. Questions go as the site does it now.");
    expect(chosen()).toBe(AS_THE_SITE);
    expect(foot()).not.toContain("Through");
    expect(readConversations("asha")[0].turns[0]).not.toHaveProperty("pipeline");
    await answered("And camels?");
    expect(note()).toBeNull();
  });

  it("says so too when it was the only one, and the choice goes with it", async () => {
    own = [saved(TIDY, "Tidy notes", { in_use: true })];
    await open();
    own = [];
    await answered();
    expect(asked().map((body) => body.pipeline)).toEqual([TIDY, undefined]);
    expect(choice()).toBeNull();
    expect(screen.getByText(/was deleted/)).toHaveTextContent("“Tidy notes” was deleted. Questions go as the site does it now.");
  });

  it("does the same for a search", async () => {
    own[0].in_use = true;
    await open();
    own = [own[1]];
    fireEvent.click(screen.getByText("Passages only"));
    await ask("Bins");
    expect(asked("POST /search")).toEqual([{ query: "Bins", return_steps: true, pipeline: TIDY }, { query: "Bins", k: 5, return_steps: true }]);
    expect(screen.getByText("2 passages matched.")).toBeInTheDocument();
    expect(note()).toContain("was deleted");
  });

  it("notices a deleted one when the person comes back to the page", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    own[0].in_use = true;
    await open();
    own = [own[1]];
    await back(); // a moment later: not asked again yet
    expect(chosen()).toBe("Tidy notes");
    vi.setSystemTime(Date.now() + 60_000);
    await back();
    expect([chosen(), note()]).toEqual([AS_THE_SITE, "“Tidy notes” was deleted. Questions go as the site does it now."]);
  });

  it("chooses again on what is there now when another tab changed the pipeline first", async () => {
    await open();
    own[0] = { ...own[0], rev: 7, name: "Tidier notes" };
    await choose("Tidier notes");
    expect(asked("PUT /pipelines")).toEqual([{ rev: 1, in_use: true }, { rev: 7, in_use: true }]);
    expect([chosen(), note(), own[0].in_use]).toEqual(["Tidier notes", null, true]);
  });

  it("falls back when the one that is chosen is gone, and says so", async () => {
    await open();
    const id = own[0].id;
    own = [own[1]];
    await act(async () => { fireEvent.change(choice()!, { target: { value: id } }); });
    expect([chosen(), note()]).toEqual([AS_THE_SITE, "“Tidy notes” was deleted. Questions go as the site does it now."]);
    expect([...choice()!.options]).toHaveLength(2);
  });

  it("keeps a choice for this page that the server did not keep, and says so", async () => {
    instead["PUT /pipelines"] = [refusal(429, "too_many_requests", "Too many changes. Try again in 20 seconds.")];
    await open();
    await choose("Tidy notes");
    expect(chosen()).toBe("Tidy notes");
    expect(note()).toBe("The server did not keep this choice, so it counts only until you load the page again. Too many changes. Try again in 20 seconds.");
    await ask();
    expect(asked()[0].pipeline).toBe(TIDY);
  });

  it("asks as the site does it when the pipelines could not be read, says so, and reads them again when told to", async () => {
    own[0].in_use = true;
    instead["GET /pipelines"] = [refusal(503, "service_unavailable", "The server is not ready.")];
    await open();
    expect(choice()).toBeNull();
    expect(screen.getByText(/^Your pipelines could not be loaded/)).toHaveTextContent("Your pipelines could not be loaded, so questions go as the site does it. Try again");
    await answered();
    expect(asked()[0]).not.toHaveProperty("pipeline");
    await act(async () => { fireEvent.click(screen.getByText("Try again")); });
    expect(chosen()).toBe("Tidy notes");
  });

  it("shows the sentence of a refusal, and the question can be asked again", async () => {
    own[0].in_use = true;
    await open();
    await ask();
    await say(["error", { message: "This pipeline cuts your files in its own way, and those passages are not made yet. Make them in Build first, then ask again." }], ["done", {}]);
    await say();
    expect(screen.getByRole("alert")).toHaveTextContent("those passages are not made yet");
    await act(async () => { fireEvent.click(screen.getByText("Ask again")); });
    expect(asked()).toHaveLength(2);
  });

  it.each([
    [{ state: "to_make", made: 0, of: null, stale: 0 }, "The passages that it searches are not made yet. Make them in Build first."],
    [{ state: "making", made: 232, of: 412, stale: 0 }, "232 of its 412 passages are made, the rest is not searched yet. Go on in Build."],
    [{ state: "making", made: 40, of: null, stale: 0 }, "40 passages are made, the rest is not searched yet. Go on in Build."],
    [{ state: "ready", made: 412, of: 412, stale: 2 }, "2 files are not searched yet, because the passages for them are not made. Make them in Build."],
    [{ state: "ready", made: 412, of: 412, stale: 1 }, "1 file is not searched yet, because the passages for it are not made. Make them in Build."],
    [{ state: "ready", made: 412, of: 412, stale: 0 }, null],
  ] as const)("says what is not made yet, and can be asked all the same: %o", async (set, line) => {
    own[0] = saved(TIDY, "Tidy notes", { in_use: true, set });
    await open();
    expect(note()).toBe(line);
    if (line) expect(within(choice()!.closest("form")!).getByRole("link")).toHaveAttribute("href", "/build");
    await ask();
    expect(asked()[0].pipeline).toBe(TIDY);
  });

  it("says beside each answer how many files were not searched, and then not in the box as well", async () => {
    own[0] = saved(TIDY, "Tidy notes", { in_use: true, set: { state: "ready", made: 412, of: 412, stale: 2 } });
    await open();
    expect(note()).toContain("2 files are not searched yet");
    const steps = { ...followUp, narrowed: { ran: true, reason: null, by: [], searched: 4, of: 4, not_made: 2 } } as SearchSteps;
    await answered(undefined, {}, steps);
    expect(screen.getByText(/were not searched/)).toHaveTextContent("2 files were not searched, because the passages of this pipeline are not made for them yet. Make them in Build.");
    expect(note()).toBeNull();
    await ask("And camels?"); // the box stays as it is from one question to the next
    expect(note()).toBeNull();
    await say(...searched(steps), ...written());
    await say();
    expect(screen.getAllByText(/were not searched/)).toHaveLength(1);
    await choose("Short passages");
    await choose("Tidy notes");
    expect(note()).toBeNull();
  });
});

describe("no call to the chat model for the moment", () => {
  const WAITS = /^The chat model has no call free right now\./;
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] }); });
  const pass = (seconds: number) => act(async () => { await vi.advanceTimersByTimeAsync(seconds * 1000); });

  it("waits, says how long, and asks again by itself", async () => {
    own[0].in_use = true;
    await open();
    await ask();
    await say(...searched(), ["error", notNow(38)], ["steps", { steps: { answer: { ...followUpAnswer, ran: false, reason: "not_sent", message: notNow(38).message } } }], ["done", { answer: "", metrics }]);
    await say();
    expect(screen.getByText(WAITS)).toHaveTextContent("Your question goes again by itself in 38 seconds");
    expect(screen.queryByRole("alert")).toBeNull();
    await pass(30);
    expect(screen.getByText(WAITS)).toHaveTextContent("in 8 seconds");
    expect(asked()).toHaveLength(1);
    await pass(9);
    expect(asked().map((body) => body.pipeline)).toEqual([TIDY, TIDY]);
    expect(screen.queryByText(WAITS)).toBeNull();
    await say(...searched(), ...written());
    await say();
    expect(foot()).toContain("Through “Tidy notes”");
    expect(readConversations("asha")[0].turns).toHaveLength(1);
  });

  it("says how long the answer waits for its turn, until the next event", async () => {
    await open();
    await ask();
    await say(...searched());
    expect(screen.getByText("Writing the answer")).toBeInTheDocument();
    await say(["waiting", { for: "answer", wait_s: 12.4 }]);
    expect(screen.getByText("Waiting for the chat model, about 12 s")).toBeInTheDocument();
    expect(screen.queryByText("Writing the answer")).toBeNull();
    await say(["waiting", { for: "answer", wait_s: 3 }]);
    expect(screen.getByText("Waiting for the chat model, about 3 s")).toBeInTheDocument();
    await say(["steps", { steps: { prompt: followUpPrompt } }]);
    expect(screen.getByText("Writing the answer")).toBeInTheDocument();
    await say(...written().slice(1));
    await say();
    expect(screen.queryByText(/^Waiting for the chat model/)).toBeNull();
  });

  it("can be stopped while it waits, and is not asked again", async () => {
    await open();
    instead["POST /ask"] = [refusal(429, "not_now", notNow(20).message, { retry_after_s: 20 })];
    await ask();
    expect(screen.getByText(WAITS)).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Stop" })); });
    expect(screen.getByText("Stopped.")).toBeInTheDocument();
    await pass(60);
    expect(asked()).toHaveLength(1);
    expect(screen.getByText("Ask again")).toBeInTheDocument();
  });

  it("says what the server says where the wait is long, or comes too often", async () => {
    await open();
    instead["POST /ask"] = [refusal(429, "not_now", "Today’s calls are used up. Try again in 5 hours.", { retry_after_s: 18_000 })];
    await ask();
    expect(screen.getByRole("alert")).toHaveTextContent("Today’s calls are used up. Try again in 5 hours.");
    instead["POST /ask"] = Array.from({ length: 9 }, () => refusal(429, "not_now", notNow(10).message, { retry_after_s: 10 }));
    await act(async () => { fireEvent.click(screen.getByText("Ask again")); });
    await pass(11);
    await pass(11);
    await pass(11);
    expect(screen.getByRole("alert")).toHaveTextContent("Try again in 10 seconds.");
    expect(asked()).toHaveLength(1 + 4);
  });

  it("is not told to wait by what any other refusal says", async () => {
    await open();
    instead["POST /ask"] = [refusal(429, "too_many_requests", "Too many questions. Try again in 20 seconds.", { retry_after_s: 20 })];
    await ask();
    expect(screen.getByRole("alert")).toHaveTextContent("Too many questions.");
    await pass(60);
    expect(asked()).toHaveLength(1);
  });
});
