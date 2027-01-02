import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AskPage } from "@/components/ask/AskPage";
import { ToastProvider } from "@/components/ui/Toast";
import { ApiError, askApi, documentsApi, searchApi, type AskRequest, type AskSseEvent, type RetrievalResult } from "@/lib/api";
import { AskProvider, useAsk } from "@/lib/ask/AskContext";
import {
  forgetConversations, keepOpenHere, markWriting, openHere, readConversations, saveTurn, type Conversation, type SavedTurn,
} from "@/lib/ask/conversations";
import { AccountServer, signInAs } from "../setup/accountServer";
import { setWindow } from "../setup/window";

const auth = vi.hoisted(() => ({ user: { id: "alice", is_admin: false } }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/ask" }));

function passage(n: number, text: string, file = `File ${n}.pdf`, docId = `doc_${n}`): RetrievalResult {
  return {
    text, chunk_id: `${docId}:0:aaaa000${n}`, doc_id: docId, document_name: file, source_path: null, page_number: null,
    chunk_index: 0, hybrid_score: 0.03, rrf_score: 0.03, vector_rank: n, bm25_rank: n, rerank_score: null, metadata: {},
  };
}

const SOURCES = [passage(1, "Guests may stay for up to three weeks in a row."), passage(2, "Pets need the landlord's written consent.")];
const METRICS = { retrieval_time_ms: 1, generation_time_ms: 1, total_time_ms: 2, num_context_docs: 2 };

type Script = (signal?: AbortSignal) => AsyncGenerator<AskSseEvent>;

const answers = (text: string, searchQuery = "q", cutShort = false): Script => async function* () {
  yield { type: "sources", request_id: "r", search_query: searchQuery, sources: SOURCES };
  yield { type: "token", token: text };
  yield { type: "done", request_id: "r", answer: text, cut_short: cutShort, metrics: METRICS };
};

/** Writes `text`, then waits until the person presses Stop. */
const stopsAfter = (text: string): Script => async function* (signal) {
  yield { type: "sources", request_id: "r", search_query: "q", sources: SOURCES };
  yield { type: "token", token: text };
  await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve()));
};

const fails = (partial: string, message: string): Script => async function* () {
  yield { type: "sources", request_id: "r", search_query: "q", sources: SOURCES };
  yield { type: "token", token: partial };
  yield { type: "error", message, request_id: "r" };
  yield { type: "done", request_id: "r", answer: partial, metrics: METRICS };
};

/** Writes `text`, then waits for `release()`: then finishes, or breaks the way a page being left breaks it. */
function gated(text: string, end: "done" | "cut" | "abort" = "done") {
  let open: () => void = () => {};
  const gate = new Promise<void>((resolve) => { open = resolve; });
  const script: Script = async function* () {
    yield { type: "sources", request_id: "r", search_query: "q", sources: SOURCES };
    yield { type: "token", token: text };
    await gate;
    if (end === "cut") throw new TypeError("network error"); // Chrome, as soon as a reload starts
    if (end === "abort") throw new DOMException("The user aborted a request.", "AbortError");
    yield { type: "done", request_id: "r", answer: text, metrics: METRICS };
  };
  return { script, release: () => act(async () => { open(); }) };
}

let made = 0;
const turn = (question: string, answer: string, extra: Partial<SavedTurn> = {}): SavedTurn => ({
  id: `turn-${++made}`, question, mode: "answer", answer, sources: SOURCES, searchQuery: question, state: "done", ...extra,
});

/** Saved as if asked before, a minute apart, the last one newest. */
function seed(userId: string, ...list: Array<Partial<Conversation> & { turns: SavedTurn[] }>): Conversation[] {
  return list.map((c) => {
    vi.setSystemTime(new Date(Date.UTC(2026, 11, 1, 9, made++)));
    const whole = { id: `seed-${made}`, at: 0, lookIn: null, ...c };
    return whole.turns.reduce<Conversation | null>((_, t) => saveTurn(userId, whole, t).conversation, null)!;
  });
}

/** What another tab of this browser hears after this one changed `key`. */
const heard = (key = "rag_conversations_alice") =>
  act(async () => { window.dispatchEvent(new StorageEvent("storage", { key, newValue: window.localStorage.getItem(key) })); });

const saved = (userId = "alice") => readConversations(userId);

/** Where "Look in" stands on the page: elsewhere it is in the bar at the top, which these pages come without. */
const onAPhone = () => vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: query.startsWith("(max-width"), addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);

beforeAll(() => setWindow(1440));

/** The answer as it is read, and not as it is told to a screen reader while it comes (ask/Heard). */
const ON_THE_PAGE = { ignore: "[role=log] *" };

describe("saved conversations", () => {
  const sent: AskRequest[] = [];
  let scripts: Script[] = [];
  let ctx: ReturnType<typeof useAsk>;
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  let server: AccountServer;

  function Harness() {
    ctx = useAsk();
    return <AskPage />;
  }

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["Date"] });
    auth.user = { id: "alice", is_admin: false };
    signInAs("alice");
    forgetConversations("alice"); // what the page itself still held
    server = new AccountServer(SOURCES);
    sent.length = 0;
    scripts = [];
    fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in tests"));
    vi.spyOn(documentsApi, "listDocuments").mockResolvedValue({
      documents: [
        { doc_id: "doc_1", document_name: "File 1.pdf", chunk_count: 1 },
        { doc_id: "doc_2", document_name: "File 2.pdf", chunk_count: 1 },
      ],
      total_documents: 2, total_chunks: 2, request_id: "r",
    });
    vi.spyOn(searchApi, "searchDocuments").mockResolvedValue({ results: SOURCES, request_id: "r" });
    vi.spyOn(askApi, "streamAsk").mockImplementation((req: AskRequest, signal?: AbortSignal) => {
      sent.push(req);
      const next = scripts.shift();
      if (!next) throw new Error("nothing scripted");
      return next(signal);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function open() {
    await act(async () => { render(<AskProvider><Harness /></AskProvider>); });
  }

  it("does not send on the Enter that chooses a word, which Safari sends as an ordinary key", async () => {
    await open();
    const box = screen.getByRole("textbox", { name: "Question" });
    fireEvent.change(box, { target: { value: "潮汐是什么" } });
    await act(async () => { expect(fireEvent.keyDown(box, { key: "Enter", keyCode: 229 })).toBe(true); });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter", isComposing: true }); });
    expect(sent).toEqual([]);
  });

  describe("a question that is longer than the server takes", () => {
    const REFUSAL = "A question can have at most 2,000 characters. Shorten it to ask it.";
    const field = () => screen.getByRole("textbox", { name: /^(Question|Ask a follow-up)$/ });
    const type = (text: string) => fireEvent.change(field(), { target: { value: text } });
    const send = () => act(async () => { fireEvent.keyDown(field(), { key: "Enter" }); });

    it("is not sent, and the box says why and by how much", async () => {
      await open();
      type("a".repeat(1800));
      expect(screen.queryByText(/ of 2,000 characters$/)).toBeNull();
      type("a".repeat(1801));
      expect(screen.getByText("1,801 of 2,000 characters")).toBeInTheDocument();
      expect(screen.queryByRole("alert")).toBeNull();

      type("é".repeat(2001));
      expect(screen.getByRole("alert")).toHaveTextContent(REFUSAL);
      expect(field()).toHaveAccessibleDescription(`${REFUSAL} 2,001 of 2,000 characters`);
      expect(field()).toBeInvalid();
      await send();
      expect(sent).toEqual([]);
      expect([field().textContent!.length, saved()]).toEqual([2001, []]); // nothing is cut off or lost

      type(`  ${"😀".repeat(2000)} `); // as the server counts, and without what is blank around it
      expect(screen.queryByRole("alert")).toBeNull();
      scripts.push(answers("Yes."));
      await send();
      expect(sent.map(({ query }) => query)).toEqual(["😀".repeat(2000)]);
    });

    it("is not sent as a follow-up either", async () => {
      await open();
      await ask("How long can guests stay?", answers("Three weeks."));
      type("a".repeat(2001));
      await send();
      expect(screen.getByRole("alert")).toHaveTextContent(REFUSAL);
      expect(sent).toHaveLength(1);
    });

    it("is not offered to be asked again, where an earlier version of the page let it through", async () => {
      const [c] = seed("alice", { turns: [turn("a".repeat(2001), "", { state: "failed", error: "Request validation failed", sources: [] })] });
      keepOpenHere("alice", c.id);
      await open();
      expect(screen.queryByRole("button", { name: "Ask again" })).toBeNull();
      expect(screen.getByText("A question can have at most 2,000 characters, so this one can’t be asked again as it is.")).toBeInTheDocument();
    });
  });

  async function ask(question: string, script: Script) {
    scripts.push(script);
    await act(async () => { ctx.ask(question); });
  }

  describe("saving as it happens", () => {
    it("saves the question when it is asked, and the answer when it is in", async () => {
      await open();
      await ask("How long can guests stay?", stopsAfter("Three weeks"));
      expect(saved()).toHaveLength(1);
      expect(saved()[0].turns).toEqual([expect.objectContaining({ question: "How long can guests stay?", answer: "", state: "asking" })]);

      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Stop" })); });
      expect(saved()[0].turns[0]).toMatchObject({ answer: "Three weeks", state: "done", searchQuery: "q" });
      expect(saved()[0].turns[0].sources.map((s) => s.text)).toEqual(SOURCES.map((s) => s.text));
    });

    it("saves a finished answer and each follow-up in the same conversation", async () => {
      await open();
      await ask("How long can guests stay?", answers("Three weeks at most [1]."));
      await waitFor(() => expect(saved()[0].turns[0].state).toBe("done"));
      scripts.push(answers("Only with written consent [2].", "Can pets stay in the flat?"));
      await act(async () => { ctx.followUp("And pets?"); });
      await waitFor(() => expect(saved()[0].turns[1]?.state).toBe("done"));

      expect(saved()).toHaveLength(1);
      expect(saved()[0].turns).toEqual([
        expect.objectContaining({ question: "How long can guests stay?", answer: "Three weeks at most [1].", state: "done" }),
        expect.objectContaining({ question: "And pets?", answer: "Only with written consent [2].", searchQuery: "Can pets stay in the flat?", state: "done" }),
      ]);
    });

    it("keeps the question and passages of a failed answer, and what was shown, not the error as an answer", async () => {
      await open();
      await ask("How long can guests stay?", fails("Guests may", "Ollama is unreachable at localhost:11434"));
      await waitFor(() => expect(saved()[0].turns[0].state).toBe("failed"));
      expect(saved()[0].turns[0]).toMatchObject({ question: "How long can guests stay?", answer: "", error: "Ollama is unreachable at localhost:11434" });
      expect(saved()[0].turns[0].sources).toHaveLength(2);
    });

    it("saves a passages-only search with its passages", async () => {
      await open();
      await act(async () => { ctx.setMode("passages"); });
      await act(async () => { ctx.ask("Guest rules"); });
      await waitFor(() => expect(saved()[0].turns[0].state).toBe("done"));
      expect(saved()[0].turns[0]).toMatchObject({ question: "Guest rules", mode: "passages", answer: "" });
      expect(saved()[0].turns[0].sources.map((s) => s.text)).toEqual(SOURCES.map((s) => s.text));
    });
  });

  describe("after a reload", () => {
    it("brings back the open conversation as it was left, without asking anything", async () => {
      const [c] = seed("alice", {
        lookIn: { id: "doc_1", name: "File 1.pdf" },
        turns: [turn("How long can guests stay?", "Three weeks at most [1]."), turn("And pets?", "Only with written consent [2].", { searchQuery: "Can pets stay in the flat?" })],
      });
      keepOpenHere("alice", c.id);
      await open();

      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("And pets?");
      expect(screen.getByText("Searched for “Can pets stay in the flat?”")).toBeInTheDocument();
      expect(screen.getByText("Looked in File 1 only")).toBeInTheDocument();
      expect(screen.getByRole("region", { name: "Earlier in this conversation" })).toHaveTextContent("How long can guests stay?");
      expect(screen.getByRole("button", { name: "Passage 2, from File 2" })).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "Where it says so" })).toBeInTheDocument();
      expect(screen.getByText("Pets need the landlord's written consent.")).toBeInTheDocument();
      expect(screen.getByLabelText("Ask a follow-up")).toBeInTheDocument();

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(askApi.streamAsk).not.toHaveBeenCalled();
      expect(searchApi.searchDocuments).not.toHaveBeenCalled();
    });

    it("brings back a failed answer as it was shown", async () => {
      const [c] = seed("alice", { turns: [turn("How long can guests stay?", "", { state: "failed", error: "The model took too long." })] });
      keepOpenHere("alice", c.id);
      await open();
      expect(screen.getByText("The answer couldn’t be written.")).toBeInTheDocument();
      expect(screen.getByText("The model took too long.")).toBeInTheDocument();
      expect(screen.getByText("Guests may stay for up to three weeks in a row.")).toBeInTheDocument();
      expect(askApi.streamAsk).not.toHaveBeenCalled();
    });

    it("brings back a passages-only search with its passages", async () => {
      const [c] = seed("alice", { turns: [turn("Guest rules", "", { mode: "passages", searchQuery: null })] });
      keepOpenHere("alice", c.id);
      await open();
      expect(screen.getByText("2 passages matched.")).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "Passages" })).toBeInTheDocument();
      expect(searchApi.searchDocuments).not.toHaveBeenCalled();
    });

    it("says an answer was cut off, and asks it again with the same history", async () => {
      const [c] = seed("alice", { turns: [turn("How long can guests stay?", "Three weeks at most [1]."), turn("And pets?", "", { state: "asking", sources: [], searchQuery: null })] });
      keepOpenHere("alice", c.id);
      await open();

      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("And pets?");
      expect(screen.getByText("The page was reloaded or closed before the answer was finished.")).toBeInTheDocument();
      expect(screen.queryByLabelText("Ask a follow-up")).toBeNull();
      expect(askApi.streamAsk).not.toHaveBeenCalled();

      scripts.push(answers("Only with written consent [2]."));
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Ask again" })); });
      await waitFor(() => expect(saved()[0].turns[1].state).toBe("done"));
      expect(sent[0]).toMatchObject({ query: "And pets?", history: [{ question: "How long can guests stay?", answer: "Three weeks at most [1]." }] });
      expect(saved()).toHaveLength(1);
      expect(saved()[0].turns.map((t) => t.answer)).toEqual(["Three weeks at most [1].", "Only with written consent [2]."]);
      expect(screen.queryByText(/before the answer was finished/)).toBeNull();
    });

    it("looks in all files for the next new question, says where the conversation on screen looks, and keeps its follow-ups there", async () => {
      onAPhone();
      const lookIn = () => screen.getAllByLabelText("Look in").at(-1)!; // under the box to ask in: the column of conversations has one too
      const [, c] = seed("alice",
        { turns: [turn("Can I paint the walls?", "Ask first.")] }, { lookIn: { id: "doc_1", name: "File 1.pdf" }, turns: [turn("How long can guests stay?", "Three weeks at most [1].")] });
      keepOpenHere("alice", c.id);
      await open();
      expect(lookIn()).toHaveDisplayValue("All files");
      expect(screen.getAllByText(/^For your next new question\./).at(-1)).toHaveTextContent("For your next new question. This conversation looks in File 1.");
      scripts.push(answers("The tenant."));
      await act(async () => { ctx.followUp("Who pays for damage?"); });
      expect(sent[0]).toMatchObject({ query: "Who pays for damage?", document_ids: ["doc_1"] });
      expect(lookIn()).toHaveDisplayValue("All files");

      fireEvent.click(screen.getByRole("button", { name: "Your conversations" }));
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Can I paint the walls\?/ })); });
      expect(lookIn()).toHaveDisplayValue("All files");
      // A follow-up looks where its conversation does, whatever was chosen for a new question.
      fireEvent.change(lookIn(), { target: { value: "doc_2" } });
      scripts.push(answers("Small ones are fine."));
      await act(async () => { ctx.followUp("And shelves?"); });
      expect(sent[1].document_ids).toBeUndefined();
      // And that choice stands, for every new question from now on.
      for (const question of ["Which colours?", "Which nights?"]) {
        expect(lookIn()).toHaveDisplayValue("File 2");
        await ask(question, answers("Any."));
        expect(sent.at(-1)).toMatchObject({ query: question, document_ids: ["doc_2"] });
      }
    });

    it("looks in a file that was asked about for that conversation only, then where the person chose last", async () => {
      const lookIn = () => screen.getByLabelText("Look in");
      await open();
      fireEvent.change(lookIn(), { target: { value: "doc_2" } });
      fireEvent.click(screen.getByRole("button", { name: /^Ask about File 1/ }));
      expect(lookIn()).toHaveDisplayValue("File 1");
      await ask("How long can guests stay?", answers("Three weeks at most."));
      expect(sent[0].document_ids).toEqual(["doc_1"]);
      expect(lookIn()).toHaveDisplayValue("File 2");
      scripts.push(answers("With consent."));
      await act(async () => { ctx.followUp("And pets?"); });
      expect(sent[1].document_ids).toEqual(["doc_1"]);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "New question" })); });
      expect(lookIn()).toHaveDisplayValue("File 2");
      await ask("Which night are the bins?", answers("Tuesday."));
      expect(sent[2].document_ids).toEqual(["doc_2"]);
    });

    it("goes on looking where the person chose after a reload of the tab, by its name before the list of files is there", async () => {
      const lookIn = () => screen.getByLabelText("Look in");
      const reload = async () => { cleanup(); await open(); };
      await open();
      fireEvent.change(lookIn(), { target: { value: "doc_2" } });
      const list = vi.mocked(documentsApi.listDocuments);
      const files = await list.mock.results[0].value;
      let arrives = (_: typeof files) => {};
      list.mockReturnValueOnce(new Promise((resolve) => { arrives = resolve; }));
      await reload();
      expect(lookIn()).toHaveDisplayValue("File 2");
      await ask("Which night are the bins?", answers("Tuesday."));
      expect(sent[0].document_ids).toEqual(["doc_2"]);
      expect(saved()[0].lookIn).toEqual({ id: "doc_2", name: "File 2.pdf" });
      await act(async () => arrives(files));
      expect(lookIn()).toHaveDisplayValue("File 2");

      fireEvent.change(lookIn(), { target: { value: "all" } });
      await reload();
      expect(lookIn()).toHaveDisplayValue("All files");
      expect(window.sessionStorage.getItem("rag_look_in_alice")).toBeNull();

      // Nothing is kept of a file that was deleted meanwhile.
      fireEvent.change(lookIn(), { target: { value: "doc_2" } });
      list.mockResolvedValue({ ...files, documents: files.documents.slice(0, 1) });
      await reload();
      expect(lookIn()).toHaveDisplayValue("All files");
      expect(window.sessionStorage.getItem("rag_look_in_alice")).toBeNull();
    });

    it("starts a new question when a file is asked about from another room, but not in the middle of an answer", async () => {
      const [c] = seed("alice", { lookIn: { id: "doc_1", name: "File 1.pdf" }, turns: [turn("How long can guests stay?", "Three weeks at most [1].")] });
      keepOpenHere("alice", c.id);
      await open();
      await act(async () => { ctx.setLookIn("doc_2"); }); // as Files does
      expect(ctx.asked).toBeNull();
      expect(screen.getByLabelText("Look in")).toHaveDisplayValue("File 2");
      expect(saved()).toHaveLength(1);

      const slow = gated("The tenant.");
      await ask("Who pays for damage?", slow.script);
      await act(async () => { ctx.setLookIn("doc_1"); });
      await slow.release();
      expect(saved()[0].turns[0]).toMatchObject({ question: "Who pays for damage?", answer: "The tenant." });
      expect(screen.getByText(/^For your next new question\./)).toHaveTextContent("This conversation looks in File 2.");
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "New question" })); });
      expect(screen.getByLabelText("Look in")).toHaveDisplayValue("File 1"); // it was not asked yet
    });

    it("starts a new tab at the empty start page", async () => {
      seed("alice", { turns: [turn("How long can guests stay?", "Three weeks.")] });
      await open();
      expect(screen.getByRole("heading", { name: "What would you like to know?" })).toBeInTheDocument();
      expect(ctx.asked).toBeNull();
    });
  });

  describe("where an answer comes from", () => {
    const passages = (name: string) => within(screen.getByRole("region", { name }));
    const marked = () => [...document.querySelectorAll("mark")].map((mark) => mark.closest("li")?.id);
    /** The files that are said to have been used. */
    const used = () => screen.queryAllByText("Used").map((chip) => chip.closest("li")?.querySelector("bdi")?.textContent);

    it("is what it cites: another passage is not shown as a source because it is worded like the answer", async () => {
      await open();
      await ask("How long can guests stay?", answers("Up to three weeks in a row, and pets need the landlord's consent [2]."));
      const from = passages("Where it says so");
      expect(from.getByText("The answer cites these. A marked sentence is the closest in wording to the question and the answer.")).toBeInTheDocument();
      expect(marked()).toEqual(["passage-2"]);
      expect(document.getElementById("passage-1")).toBeNull();
      expect(screen.getByText("Found in 1 file")).toBeInTheDocument();
      expect(used()).toEqual(["File 2"]);
      fireEvent.click(from.getByRole("button", { name: "Show 1 other passage" }));
      expect(from.getByText("The answer does not cite this one.")).toBeInTheDocument();
      expect(marked()).toEqual(["passage-2"]);
    });

    it("is not known when it cites nothing, as answers from before may: then wording decides, and the page says so", async () => {
      const [c] = seed("alice", { turns: [turn("How long can guests stay?", "Up to three weeks in a row.")] });
      keepOpenHere("alice", c.id);
      await open();
      expect(passages("Closest passages").getByText(/^This answer does not say which passages it rests on\. A marked sentence is the closest in wording/)).toBeInTheDocument();
      expect(marked()).toEqual(["passage-1"]);
      expect(screen.getByText("Found in 2 files")).toBeInTheDocument();
      expect(used()).toEqual(["File 1", "File 2"]);
    });

    it("is no question where nothing was written: those are the passages that were found", async () => {
      const said = "A marked sentence is the closest in wording to your question.";
      await open();
      await ask("How long can guests stay?", fails("Three weeks [1", "The model stopped answering."));
      expect(passages("Passages").getByText(said)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("radio", { name: "Passages only" }));
      await act(async () => { ctx.ask("Pets and the landlord's consent"); });
      expect(passages("Passages").getByText(said)).toBeInTheDocument();
      expect(marked()).toEqual(["passage-2"]);
    });
  });

  describe("asking an answered question again", () => {
    const GUESTS = "How long can guests stay?";
    const again = () => act(async () => { fireEvent.click(screen.getByRole("button", { name: "Ask again" })); });
    const earlier = () => screen.getByRole("region", { name: "Earlier in this conversation" });

    it("goes on in the same conversation, beside the answer from before, and on its own when it was the first", async () => {
      const [c] = seed("alice", { lookIn: { id: "doc_1", name: "File 1.pdf" }, turns: [turn(GUESTS, "Three weeks at most [1].")] });
      keepOpenHere("alice", c.id);
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Why?" }));
      scripts.push(answers("For up to three weeks [1]."));
      await again();

      expect(saved()).toHaveLength(1);
      expect(saved()[0]).toMatchObject({ id: c.id, turns: [{ question: GUESTS, answer: "Three weeks at most [1]." }, { question: GUESTS, answer: "For up to three weeks [1]." }] });
      expect(sent).toMatchObject([{ query: GUESTS, document_ids: ["doc_1"] }]);
      expect(sent[0].history).toBeUndefined();
      expect(earlier()).toHaveTextContent("Three weeks at most.");
    });

    it("says to a screen reader where a cited passage is shown, and tells of a wait only once", async () => {
      await act(async () => { render(<ToastProvider><AskProvider><Harness /></AskProvider></ToastProvider>); });
      const held = gated("Three weeks at most [1].");
      await ask(GUESTS, held.script);
      // The voice of the answer says that it is being looked for (`Heard`): the panel beside it is silent.
      expect(screen.getByText("Found. They stand here once the answer is written").closest("[role=status], [role=log]")).toBeNull();
      await held.release();
      fireEvent.click(screen.getByRole("button", { name: "Passage 1, from File 1" }));
      expect(screen.getByText("Passage 1 is shown under Sources.").closest("[role=status]")).not.toBeNull();
    });

    it("does not go to the passage that was last pressed in the answer from before", async () => {
      await open();
      await ask(GUESTS, answers("Three weeks at most [1]."));
      fireEvent.click(screen.getByRole("button", { name: "Passage 1, from File 1" }));
      expect(document.getElementById("passage-1")).toHaveClass("bg-accent-soft");
      scripts.push(answers("For up to three weeks [1]."));
      await act(async () => { ctx.askAgain(0); });
      expect(screen.getAllByRole("button", { name: "Passage 1, from File 1" })).toHaveLength(2); // in the answer from before, and in this one
      expect(document.getElementById("passage-1")).not.toHaveClass("bg-accent-soft");
    });

    it("says of an earlier question that it has no answer, instead of leaving a gap", async () => {
      const failed = turn("Who pays for the water?", "", { state: "failed", error: "The model stopped answering.", sources: [] });
      const [c] = seed("alice", { turns: [failed, turn(GUESTS, "Three weeks at most [1].")] });
      keepOpenHere("alice", c.id);
      await open();
      expect(earlier()).toHaveTextContent("Who pays for the water?No answer was written.");
    });

    it("asks a follow-up in the light of what came before it then, not of its own answer and what came after", async () => {
      const [c] = seed("alice", { turns: [turn(GUESTS, "Three weeks at most [1]."), turn("And pets?", "Only with consent [2]."), turn("Who pays for damage?", "The tenant.")] });
      keepOpenHere("alice", c.id);
      await open();
      scripts.push(answers("With written consent [2]."), answers("Three weeks [1]."));
      await act(async () => { ctx.askAgain(1); });
      expect(sent[0]).toMatchObject({ query: "And pets?", history: [{ question: GUESTS, answer: "Three weeks at most [1]." }] });
      expect(saved()[0].turns.map((t) => t.answer)).toEqual(["Three weeks at most [1].", "Only with consent [2].", "The tenant.", "With written consent [2]."]);

      // Typed once more instead, it is a follow-up like any other: "Why?" asks about the answer above it.
      await act(async () => { ctx.followUp(GUESTS); });
      expect(sent[1].history!.map((t) => t.question)).toEqual([GUESTS, "And pets?", "Who pays for damage?", "And pets?"]);
    });

    it("asks a repeat the same way when the page went away in the middle of it, and when it is repeated itself", async () => {
      const [c] = seed("alice", { turns: [turn(GUESTS, "Three weeks at most [1]."), turn("And pets?", "Only with consent [2]."), turn("Who pays for damage?", "The tenant.")] });
      keepOpenHere("alice", c.id);
      const page = render(<AskProvider><Harness /></AskProvider>);
      scripts.push(gated("With").script);
      await act(async () => { ctx.askAgain(1); });
      await act(async () => { window.dispatchEvent(new Event("pagehide")); });
      page.unmount();

      await open(); // the reloaded page
      scripts.push(answers("With written consent [2]."), answers("With consent [2]."));
      await again();
      const before = [{ question: GUESTS, answer: "Three weeks at most [1]." }];
      expect(sent[1]).toMatchObject({ query: "And pets?", history: before });
      await act(async () => { ctx.askAgain(3); });
      expect(sent[2]).toMatchObject({ query: "And pets?", history: before });
    });

    it("goes on its own when what it repeats is no longer kept, nor anything before that", async () => {
      const [c] = seed("alice", { turns: [turn(GUESTS, "Three weeks at most [1]."), turn("And pets?", "Only with consent [2].")] });
      keepOpenHere("alice", c.id);
      await open();
      // Another tab needed the room.
      const store = JSON.parse(window.localStorage.getItem("rag_conversations_alice")!);
      store.conversations[0].turns.shift();
      window.localStorage.setItem("rag_conversations_alice", JSON.stringify(store));
      scripts.push(answers("For up to three weeks [1]."));
      await act(async () => { ctx.askAgain(0); });
      expect(sent[0]).toMatchObject({ query: GUESTS });
      expect(sent[0].history).toBeUndefined();
    });

    it("searches again for a question that was a search, whatever the switch says", async () => {
      const [c] = seed("alice", { turns: [turn("Guest rules", "", { mode: "passages", searchQuery: null })] });
      keepOpenHere("alice", c.id);
      await open();
      fireEvent.click(screen.getByRole("radio", { name: "Answer" }));
      fireEvent.click(screen.getByRole("button", { name: "Why?" }));
      await again();

      expect(sent).toEqual([]);
      expect(searchApi.searchDocuments).toHaveBeenCalledTimes(1);
      expect(saved()).toHaveLength(1);
      expect(saved()[0].turns).toMatchObject([{ mode: "passages", state: "done" }, { mode: "passages", state: "done" }]);
      expect(screen.getByRole("radio", { name: "Passages only" })).toBeChecked();
      expect(earlier()).toHaveTextContent("Guest rulesA search for passages, without an answer.");
    });
  });

  describe("a question that nothing came of", () => {
    const GUESTS = "How long can guests stay?";
    const TOO_LONG = "The model took too long.";
    const offered = () => screen.queryByRole("button", { name: "Ask again" });
    const again = () => act(async () => { fireEvent.click(offered()!); });

    it("can be asked again where it failed, in the light of what came before it", async () => {
      await open();
      await ask(GUESTS, answers("Three weeks at most [1]."));
      expect(offered()).toBeNull(); // it has its answer
      scripts.push(fails("Only", TOO_LONG), answers("With written consent [2]."));
      await act(async () => { ctx.followUp("And pets?"); });
      expect(screen.getByText(TOO_LONG)).toBeInTheDocument();
      await again();

      expect(sent[2]).toMatchObject({ query: "And pets?", history: [{ question: GUESTS, answer: "Three weeks at most [1]." }] });
      expect(saved()[0].turns.map((t) => t.state)).toEqual(["done", "failed", "done"]);
      expect(screen.queryByText(TOO_LONG)).toBeNull();
      expect(offered()).toBeNull();
      expect(screen.getByRole("heading", { level: 1 })).toHaveFocus(); // what was pressed is gone
    });

    it("can be asked again after a reload", async () => {
      const [c] = seed("alice", { turns: [turn(GUESTS, "", { state: "failed", error: TOO_LONG })] });
      keepOpenHere("alice", c.id);
      await open();
      scripts.push(answers("Three weeks at most [1]."));
      await again();
      expect(sent).toMatchObject([{ query: GUESTS }]);
      expect(sent[0].history).toBeUndefined();
      expect(screen.getByText(/Three weeks at most/, ON_THE_PAGE)).toBeInTheDocument();
    });

    it("can be asked again when it was stopped before the first word", async () => {
      await open();
      await ask(GUESTS, stopsAfter(""));
      expect(offered()).toBeNull(); // still being written
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Stop" })); });
      scripts.push(answers("Three weeks at most [1]."));
      await again();
      expect(sent).toHaveLength(2);
      expect(offered()).toBeNull();
    });

    it("can be searched for again when the search failed, not when it found nothing", async () => {
      const refusal = new ApiError({ status: 503, code: "service_unavailable", message: "The server is starting. Try again in a minute." });
      vi.mocked(searchApi.searchDocuments).mockRejectedValueOnce(refusal).mockResolvedValueOnce({ results: [], request_id: "r" });
      await open();
      await act(async () => { ctx.setMode("passages"); });
      await act(async () => { ctx.ask("Guest rules"); });
      expect(screen.getByText(refusal.message)).toBeInTheDocument();
      await again();
      expect(searchApi.searchDocuments).toHaveBeenCalledTimes(2);
      expect(screen.getByText("Nothing matched. Try other words.")).toBeInTheDocument();
      expect(offered()).toBeNull();
    });
  });

  describe("the switch between an answer and passages", () => {
    const chosen = () => screen.getAllByRole("radio").filter((radio) => radio.getAttribute("aria-checked") === "true").map((radio) => radio.textContent);

    it("stands as the conversation on screen was asked, after a reload and when an older one is opened", async () => {
      const [, c] = seed("alice", { turns: [turn("Can I paint the walls?", "Ask first.")] }, { turns: [turn("Guest rules", "", { mode: "passages", searchQuery: null })] });
      keepOpenHere("alice", c.id);
      await open();
      expect(chosen()).toEqual(["Passages only"]);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Can I paint the walls\?/ })); });
      expect(chosen()).toEqual(["Answer"]);
    });

    it("is one stop for the Tab key, and the arrow keys choose", async () => {
      await open();
      const [answer, passagesOnly] = screen.getAllByRole("radio");
      expect([answer.tabIndex, passagesOnly.tabIndex]).toEqual([0, -1]);
      answer.focus();
      fireEvent.keyDown(answer, { key: "ArrowRight" });
      expect(chosen()).toEqual(["Passages only"]);
      expect(passagesOnly).toHaveFocus();
    });
  });

  describe("an answer that stops early", () => {
    const ROOM = "The model ran out of room, so this answer stops early.";
    const HINT = " Ask about the part you still need.";
    const STOPPED = "This answer was stopped before it was finished.";
    const earlier = () => screen.getByRole("region", { name: "Earlier in this conversation" });

    it("says so when the model ran out of room, after a reload and further up the conversation too", async () => {
      const first = render(<AskProvider><Harness /></AskProvider>);
      await ask("How long can guests stay?", answers("Three weeks, and after that", "q", true));
      expect(screen.getByText(ROOM + HINT)).toBeInTheDocument();
      expect(saved()[0].turns[0]).toMatchObject({ state: "done", cutShort: "room" });

      first.unmount();
      await open();
      expect(screen.getByText(ROOM + HINT)).toBeInTheDocument();

      scripts.push(answers("They need to ask."));
      await act(async () => { ctx.followUp("And after that?"); });
      expect(earlier()).toHaveTextContent(ROOM);
      expect(sent[1].history).toEqual([{ question: "How long can guests stay?", answer: "Three weeks, and after that" }]);
      expect(screen.queryByText(ROOM + HINT)).toBeNull(); // the answer on screen is whole
    });

    it("says so for one the person stopped, but not when nothing had been written", async () => {
      await open();
      await ask("How long can guests stay?", stopsAfter("Three weeks"));
      expect(screen.queryByText(STOPPED)).toBeNull(); // still being written
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Stop" })); });
      expect(screen.getByText(STOPPED)).toBeInTheDocument();
      expect(saved()[0].turns[0]).toMatchObject({ answer: "Three weeks", cutShort: "stopped" });

      await ask("Which night are the bins?", stopsAfter(""));
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Stop" })); });
      expect(screen.getByText("Stopped.")).toBeInTheDocument();
      expect(screen.queryByText(STOPPED)).toBeNull();
      expect(saved()[0].turns[0].cutShort).toBeUndefined();
    });

    it("does not suggest asking on when the file is gone", async () => {
      const [c] = seed("alice", { lookIn: { id: "doc_9", name: "Old lease.pdf" }, turns: [turn("When is rent due?", "On the first, unless", { cutShort: "room" })] });
      keepOpenHere("alice", c.id);
      await open();
      expect(screen.getByText(ROOM)).toBeInTheDocument();
      expect(screen.queryByText(ROOM + HINT)).toBeNull();
    });
  });

  describe("coming back", () => {
    it("lists conversations with their first question, how many questions, when, and the file", async () => {
      seed("alice",
        { lookIn: { id: "doc_9", name: "old-lease.pdf" }, turns: [turn("Can I paint the walls?", "Ask first."), turn("And shelves?", "Yes.")] },
        { turns: [turn("How long can guests stay?", "Three weeks.")] },
      );
      await open();
      const list = within(screen.getByRole("region", { name: "Your conversations" }));
      const entries = list.getAllByRole("listitem");
      expect(entries.map((e) => within(e).getAllByRole("button")[0].textContent)).toEqual([
        expect.stringMatching(/^How long can guests stay\?1 question · today, /),
        expect.stringMatching(/^Can I paint the walls\?2 questions · today, .* · in old-lease$/),
      ]);
      expect(list.getByText("old-lease")).toHaveClass("inline-block"); // no line ends at its hyphen
      expect(list.getByText("Kept with your account, so they’re on every device you sign in to.")).toBeInTheDocument();
      expect(screen.queryByText("Recent")).toBeNull();
    });

    it("opens an older one, and a follow-up carries on with its history", async () => {
      seed("alice",
        { turns: [turn("Can I paint the walls?", "Ask the landlord first [1]."), turn("And shelves?", "Small ones are fine [2].")] },
        { turns: [turn("How long can guests stay?", "Three weeks.")] },
      );
      await open();
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Can I paint the walls\?/ })); });

      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("And shelves?");
      expect(screen.getByRole("region", { name: "Earlier in this conversation" })).toHaveTextContent("Can I paint the walls?");
      const aside = within(screen.getByRole("region", { name: "Your conversations" }));
      expect(aside.getAllByRole("button", { current: true }).map((entry) => entry.textContent)).toEqual([expect.stringMatching(/^Can I paint the walls\?/)]); // the one on screen is marked
      expect(askApi.streamAsk).not.toHaveBeenCalled();

      scripts.push(answers("Use the rails [1]."));
      fireEvent.change(screen.getByLabelText("Ask a follow-up"), { target: { value: "What about heavy mirrors?" } });
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Ask the follow-up" })); });
      await waitFor(() => expect(saved()[0].turns).toHaveLength(3));

      expect(sent[0].history).toEqual([
        { question: "Can I paint the walls?", answer: "Ask the landlord first [1]." },
        { question: "And shelves?", answer: "Small ones are fine [2]." },
      ]);
      expect(saved()[0].turns[0].question).toBe("Can I paint the walls?"); // it moves to the top of the list
      expect(saved()).toHaveLength(2);
    });

    it("starts a new conversation for a new question, and keeps the old one", async () => {
      await open();
      await ask("How long can guests stay?", answers("Three weeks."));
      await waitFor(() => expect(saved()[0].turns[0].state).toBe("done"));
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "New question" })); });

      expect(screen.getByRole("heading", { name: "What would you like to know?" })).toBeInTheDocument();
      expect(within(screen.getByRole("region", { name: "Your conversations" })).getByText("How long can guests stay?")).toBeInTheDocument();
      await ask("Which night are the bins?", answers("Tuesday."));
      await waitFor(() => expect(saved()).toHaveLength(2));
      expect(sent[1].history).toBeUndefined();
    });

    it("shows all of them, in a list that scrolls on its own", async () => {
      seed("alice", ...Array.from({ length: 7 }, (_, i) => ({ turns: [turn(`Question ${i + 1}?`, "Yes.")] })));
      await open();
      const list = within(screen.getByRole("region", { name: "Your conversations" }));
      expect(list.getAllByRole("listitem")).toHaveLength(7);
    });

    it.each([
      [24, null], [25, "The latest 30 are kept, and you have 25."], [30, "The latest 30 are kept. The next new question deletes the oldest."],
    ])("says with %i of them how many are kept, once that is near", async (n, said) => {
      seed("alice", ...Array.from({ length: n }, (_, i) => ({ turns: [turn(`Question ${i + 1}?`, "Yes.")] })));
      await open();
      const list = within(screen.getByRole("region", { name: "Your conversations" }));
      expect(list.queryByText(/^The latest 30 are kept/)?.textContent ?? null).toBe(said);
      if (n < 30) return;
      expect(list.getByText("Question 1?")).toBeInTheDocument();
      await ask("One more?", answers("Yes."));
      expect(list.queryByText("Question 1?")).toBeNull();
      expect(list.getByText("Question 2?")).toBeInTheDocument();
      expect(list.getByText(said!)).toBeInTheDocument(); // beside a conversation too
    });

    it("deletes one after a second press", async () => {
      seed("alice", { turns: [turn("Can I paint the walls?", "Ask first.")] }, { turns: [turn("How long can guests stay?", "Three weeks.")] });
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Delete “Can I paint the walls?”" }));
      expect(saved()).toHaveLength(2);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Delete conversation “Can I paint the walls?”" })); });

      expect(saved().map((c) => c.turns[0].question)).toEqual(["How long can guests stay?"]);
      expect(screen.queryByRole("button", { name: /^Can I paint the walls\?/ })).toBeNull();
    });

    it("deletes all after a confirm, and can be backed out of", async () => {
      seed("alice", { turns: [turn("Can I paint the walls?", "Ask first.")] }, { turns: [turn("How long can guests stay?", "Three weeks.")] });
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Delete all" }));
      fireEvent.click(screen.getByRole("button", { name: "Keep them" }));
      expect(saved()).toHaveLength(2);

      fireEvent.click(screen.getByRole("button", { name: "Delete all" }));
      expect(screen.getByText("Delete all your conversations, on every device? They can’t be brought back.")).toBeInTheDocument();
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Delete all conversations" })); });
      expect(saved()).toEqual([]);
      expect(screen.queryByRole("region", { name: "Your conversations" })).toBeNull();
    });

    it("still shows the passages of a conversation about a file since deleted", async () => {
      const gone = [passage(1, "Rent is due on the first of the month.", "Old lease.pdf", "doc_9")];
      const [c] = seed("alice", { lookIn: { id: "doc_9", name: "Old lease.pdf" }, turns: [turn("When is rent due?", "On the first [1].", { sources: gone })] });
      keepOpenHere("alice", c.id);
      await open();

      expect(screen.getByText("Rent is due on the first of the month.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Passage 1, from Old lease" })).toBeInTheDocument();
      const looked = within(screen.getByRole("region", { name: "Files it looked in" }));
      expect(looked.getAllByRole("listitem")).toHaveLength(1);
      expect(looked.getByText("Old lease")).toBeInTheDocument();
      expect(looked.getByText("No longer in your files")).toBeInTheDocument();
    });
  });

  describe("accounts", () => {
    it("shows another account nothing of the first", async () => {
      const view = render(<AskProvider><Harness /></AskProvider>);
      await ask("How long can guests stay?", answers("Three weeks."));
      await waitFor(() => expect(saved("alice")[0].turns[0].state).toBe("done"));

      auth.user = { id: "bob", is_admin: false };
      await act(async () => { view.rerender(<AskProvider><Harness /></AskProvider>); });
      expect(ctx.asked).toBeNull();
      expect(ctx.conversations).toEqual([]);
      expect(screen.queryByText("How long can guests stay?")).toBeNull();
      expect(screen.queryByRole("region", { name: "Your conversations" })).toBeNull();
      expect(saved("bob")).toEqual([]);
    });

    it("does not reopen the first account's conversation for the second in the same tab", async () => {
      const [c] = seed("alice", { turns: [turn("How long can guests stay?", "Three weeks.")] });
      keepOpenHere("alice", c.id);
      auth.user = { id: "bob", is_admin: false };
      await open();
      expect(ctx.asked).toBeNull();
      expect(screen.queryByText("How long can guests stay?")).toBeNull();
    });
  });

  describe("in a browser that stores nothing", () => {
    const LOST = /^This browser could not store this conversation, and it has not reached your account yet\./;
    const refuse = () => vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); });
    const inStorage = () => window.localStorage.getItem("rag_conversations_alice");

    it("hands the answer in to the account, lists it, and has no loss to speak of", async () => {
      await open();
      refuse();
      await ask("How long can guests stay?", answers("Three weeks at most [1]."));
      await waitFor(() => expect(server.questions("alice")).toEqual([["How long can guests stay?"]]));
      expect(inStorage()).toBeNull();
      expect(screen.queryByText(LOST)).toBeNull();

      scripts.push(answers("Only with written consent [2]."));
      await act(async () => { ctx.followUp("And pets?"); });
      await waitFor(() => expect(server.questions("alice")).toEqual([["How long can guests stay?", "And pets?"]]));
      await act(async () => { ctx.clear(); });
      expect(screen.getByRole("button", { name: /^How long can guests stay\?/ })).toBeInTheDocument();
    });

    it("says that it will not last while the account cannot be reached either, and no longer once it has it", async () => {
      server.down = true;
      await open();
      refuse();
      await ask("How long can guests stay?", answers("Three weeks at most [1]."));
      expect(await screen.findByText(LOST)).toHaveTextContent("Until it does, it is gone when you reload or close the page. Copy the answer if you need it.");
      expect(screen.getByText(/Three weeks at most/, ON_THE_PAGE)).toBeInTheDocument();

      server.down = false;
      await act(async () => { await ctx.syncConversations(); });
      expect(server.questions("alice")).toEqual([["How long can guests stay?"]]);
      expect(screen.queryByText(LOST)).toBeNull();
    });
  });

  describe("leaving the page", () => {
    it("keeps an answer that finishes after the person chose to stay, and sends it along with a follow-up", async () => {
      await open();
      const first = gated("Three weeks at most [1].");
      await ask("How long can guests stay?", first.script);
      // Another part of the app asks "Leave site?" and the person stays: nothing is cut off.
      await act(async () => { window.dispatchEvent(new Event("beforeunload")); });
      await first.release();
      await waitFor(() => expect(saved()[0].turns[0].state).toBe("done"));
      expect(saved()[0].turns[0].answer).toBe("Three weeks at most [1].");

      scripts.push(answers("Only with written consent [2]."));
      await act(async () => { ctx.followUp("And pets?"); });
      expect(sent[1].history).toEqual([{ question: "How long can guests stay?", answer: "Three weeks at most [1]." }]);
    });

    it("leaves an answer cut off by a reload unanswered, so it comes back as interrupted, not failed", async () => {
      const view = render(<AskProvider><Harness /></AskProvider>);
      const first = gated("Three weeks", "cut");
      await ask("How long can guests stay?", first.script);
      expect(window.localStorage.getItem("rag_writing_alice")).not.toBeNull();
      await act(async () => { window.dispatchEvent(new Event("beforeunload")); });
      await first.release();
      await waitFor(() => expect(ctx.answer.state).toBe("error"));
      await act(async () => { window.dispatchEvent(new Event("pagehide")); });
      expect(saved()[0].turns[0]).toMatchObject({ state: "asking", answer: "" });
      expect(window.localStorage.getItem("rag_writing_alice")).toBeNull(); // nobody is writing it

      view.unmount();
      await open(); // the reloaded page
      expect(screen.getByText("The page was reloaded or closed before the answer was finished.")).toBeInTheDocument();
      expect(screen.queryByText("The answer couldn’t be written.")).toBeNull();
      expect(screen.getByRole("button", { name: "Ask again" })).toBeInTheDocument();
    });

    it("stops saying it is writing the moment the page goes, so a reload is not told to wait for it", async () => {
      await open();
      const first = gated("Three weeks");
      await ask("How long can guests stay?", first.script);
      expect(window.localStorage.getItem("rag_writing_alice")).not.toBeNull();
      await act(async () => { window.dispatchEvent(new Event("pagehide")); }); // Safari can say this before cutting the answer off
      expect(window.localStorage.getItem("rag_writing_alice")).toBeNull();
      expect(saved()[0].turns[0].state).toBe("asking");
    });

    it("keeps an answer cut off as the page began to go, once the person carries on instead", async () => {
      await open();
      const first = gated("Three weeks at", "abort"); // shown as stopped where it was cut
      await ask("How long can guests stay?", first.script);
      await act(async () => { window.dispatchEvent(new Event("beforeunload")); });
      await first.release();
      await waitFor(() => expect(ctx.answer.state).toBe("done"));
      expect(saved()[0].turns[0].state).toBe("asking"); // held back: the page may yet go

      scripts.push(answers("Only with written consent."));
      await act(async () => { ctx.followUp("And pets?"); });
      expect(sent[1].history).toEqual([{ question: "How long can guests stay?", answer: "Three weeks at" }]);
      await waitFor(() => expect(saved()[0].turns[1]?.state).toBe("done"));
      expect(saved()[0].turns[0]).toMatchObject({ state: "done", answer: "Three weeks at" });
    });

    it("saves a cut-off answer as failed when the person stays and asks something new", async () => {
      await open();
      const first = gated("Three weeks", "cut");
      await ask("How long can guests stay?", first.script);
      await act(async () => { window.dispatchEvent(new Event("beforeunload")); });
      await first.release();
      await waitFor(() => expect(ctx.answer.state).toBe("error"));

      await ask("Which night are the bins?", answers("Tuesday."));
      await waitFor(() => expect(saved()).toHaveLength(2));
      expect(saved()[1].turns[0]).toMatchObject({ question: "How long can guests stay?", state: "failed", answer: "", error: "The server could not be reached. Check your connection and try again." });
    });
  });

  describe("two tabs with one conversation", () => {
    const tabs: Record<string, ReturnType<typeof useAsk>> = {};
    function Tab({ name }: { name: string }) {
      tabs[name] = useAsk();
      return <AskPage />;
    }
    const tab = async (name: string) => {
      let view!: ReturnType<typeof render>;
      await act(async () => { view = render(<AskProvider><Tab name={name} /></AskProvider>); });
      return view;
    };

    it("follows the other tab's follow-up, and keeps both tabs' questions", async () => {
      const one = await tab("one");
      scripts.push(answers("Three weeks [1]."));
      await act(async () => { tabs.one.ask("How long can guests stay?"); });
      await waitFor(() => expect(saved()[0].turns[0].state).toBe("done"));
      const two = await tab("two"); // a duplicated tab: same conversation open

      scripts.push(answers("Only with consent [2]."));
      await act(async () => { tabs.one.followUp("Asked in tab one?"); });
      await waitFor(() => expect(saved()[0].turns[1]?.state).toBe("done"));
      await heard();
      expect(within(two.container).getByRole("heading", { level: 1 })).toHaveTextContent("Asked in tab one?");

      scripts.push(answers("Yes."));
      await act(async () => { tabs.two.followUp("Asked in tab two?"); });
      await waitFor(() => expect(saved()[0].turns[2]?.state).toBe("done"));
      expect(sent[2].history?.map((h) => h.question)).toEqual(["How long can guests stay?", "Asked in tab one?"]);
      expect(saved()[0].turns.map((t) => [t.question, t.answer])).toEqual([
        ["How long can guests stay?", "Three weeks [1]."], ["Asked in tab one?", "Only with consent [2]."], ["Asked in tab two?", "Yes."],
      ]);
      await heard();
      expect(within(one.container).getByRole("heading", { level: 1 })).toHaveTextContent("Asked in tab two?");
    });

    it("keeps both questions when both tabs ask at the same time, in the order asked", async () => {
      const [c] = seed("alice", { turns: [turn("How long can guests stay?", "Three weeks.")] });
      keepOpenHere("alice", c.id);
      await tab("one");
      await tab("two");
      const slow = gated("One.");
      scripts.push(slow.script);
      await act(async () => { tabs.one.followUp("Asked in tab one?"); });
      scripts.push(answers("Two."));
      await act(async () => { tabs.two.followUp("Asked in tab two?"); }); // before tab two heard of tab one's
      await waitFor(() => expect(saved()[0].turns[2]?.state).toBe("done"));
      await slow.release();
      await waitFor(() => expect(saved()[0].turns[1].state).toBe("done"));

      expect(saved()[0].turns.map((t) => [t.question, t.answer])).toEqual([
        ["How long can guests stay?", "Three weeks."], ["Asked in tab one?", "One."], ["Asked in tab two?", "Two."],
      ]);
    });

    it("closes a conversation deleted in another tab, and never writes it back", async () => {
      const [x] = seed("alice", { turns: [turn("Can I paint the walls?", "Ask first.")] }, { turns: [turn("How long can guests stay?", "Three weeks.")] });
      const one = await tab("one"); // the start page, with both listed
      keepOpenHere("alice", x.id);
      const two = await tab("two"); // has the first one open, and asks in it
      const slow = gated("Small ones are fine.");
      scripts.push(slow.script);
      await act(async () => { tabs.two.followUp("And shelves?"); });

      fireEvent.click(within(one.container).getByRole("button", { name: "Delete “Can I paint the walls?”" }));
      await act(async () => { fireEvent.click(within(one.container).getByRole("button", { name: "Delete conversation “Can I paint the walls?”" })); });
      await heard();
      await slow.release();
      await waitFor(() => expect(tabs.two.asked).toBeNull());

      expect(saved().map((c) => c.turns[0].question)).toEqual(["How long can guests stay?"]);
      expect(within(two.container).getByRole("heading", { name: "What would you like to know?" })).toBeInTheDocument();
    });
  });

  describe("an answer being written in another tab", () => {
    it("says so without offering to ask again, then shows the answer when it is in", async () => {
      await open();
      const slow = gated("Three weeks at most [1].");
      await ask("How long can guests stay?", slow.script);
      const other = render(<AskProvider><AskPage /></AskProvider>); // a duplicated tab
      const view = within(other.container);
      expect(view.getByText("This answer is being written in another tab. It will show here when it’s done.")).toBeInTheDocument();
      expect(view.queryByRole("button", { name: "Ask again" })).toBeNull();

      await slow.release();
      await waitFor(() => expect(saved()[0].turns[0].state).toBe("done"));
      await heard();
      expect(view.getByText(/Three weeks at most/, ON_THE_PAGE)).toBeInTheDocument();
      expect(view.queryByText(/in another tab/)).toBeNull();
    });

    it("says it was interrupted once the tab writing it has gone quiet", async () => {
      const [c] = seed("alice", { turns: [turn("How long can guests stay?", "", { id: "lost", state: "asking", sources: [], searchQuery: null })] });
      keepOpenHere("alice", c.id);
      markWriting("alice", "lost");
      await open();
      expect(screen.getByText(/being written in another tab/)).toBeInTheDocument();

      vi.setSystemTime(Date.now() + 11_000); // and it never said so again: it crashed or was closed
      await heard("rag_writing_alice");
      expect(screen.getByText("The page was reloaded or closed before the answer was finished.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Ask again" })).toBeInTheDocument();
    });
  });

  describe("a conversation about a file since deleted", () => {
    const gone = [passage(1, "Rent is due on the first of the month.", "Old lease.pdf", "doc_9")];

    it("does not offer a follow-up, and says why", async () => {
      const [c] = seed("alice", { lookIn: { id: "doc_9", name: "Old lease.pdf" }, turns: [turn("When is rent due?", "On the first [1].", { sources: gone })] });
      keepOpenHere("alice", c.id);
      await open();
      expect(screen.getByText("Looked in Old lease only")).toBeInTheDocument();
      expect(screen.getByText("The file it looked in has been deleted, so it can’t be followed up.")).toBeInTheDocument();
      expect(screen.queryByLabelText("Ask a follow-up")).toBeNull();
      expect(screen.getByRole("button", { name: "New question" })).toBeInTheDocument();
      await act(async () => { ctx.followUp("And the deposit?"); });
      expect(askApi.streamAsk).not.toHaveBeenCalled();
    });

    it("does not offer to ask an interrupted question again", async () => {
      const [c] = seed("alice", { lookIn: { id: "doc_9", name: "Old lease.pdf" }, turns: [turn("When is rent due?", "", { state: "asking", sources: [], searchQuery: null })] });
      keepOpenHere("alice", c.id);
      await open();
      expect(screen.getByText("The file it looked in has been deleted, so it can’t be asked again.")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Ask again" })).toBeNull();
      await act(async () => { ctx.askAgain(); });
      expect(askApi.streamAsk).not.toHaveBeenCalled();
    });

    it("does not offer to ask a failed one again either, and says why", async () => {
      const [c] = seed("alice", { lookIn: { id: "doc_9", name: "Old lease.pdf" }, turns: [turn("When is rent due?", "", { state: "failed", error: "The model took too long.", sources: [] })] });
      keepOpenHere("alice", c.id);
      await open();
      expect(screen.getByText("The file it looked in has been deleted, so it can’t be asked again.")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Ask again" })).toBeNull();
    });

    it("looks in all files for the next question", async () => {
      onAPhone();
      const [c] = seed("alice", { lookIn: { id: "doc_9", name: "Old lease.pdf" }, turns: [turn("When is rent due?", "On the first [1].", { sources: gone })] });
      keepOpenHere("alice", c.id);
      await open();
      expect(screen.getByLabelText("Look in")).toHaveDisplayValue("All files");
      await ask("Who pays for damage?", answers("The tenant."));
      expect(sent[0].document_ids).toBeUndefined();
    });
  });

  describe("where the keyboard carries on", () => {
    const focused = () => document.activeElement;

    it("from the question of a conversation opened from the list", async () => {
      seed("alice", { turns: [turn("Can I paint the walls?", "Ask first.")] }, { turns: [turn("How long can guests stay?", "Three weeks.")] });
      await open();
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Can I paint the walls\?/ })); });
      expect(focused()).toBe(screen.getByRole("heading", { level: 1 }));
      expect(focused()).toHaveTextContent("Can I paint the walls?");
    });

    it("from the list's heading after a delete, and from the page's when the list is gone, the conversation on screen with it", async () => {
      const [, , newest] = seed("alice",
        { turns: [turn("Can I paint the walls?", "Ask first.")] }, { turns: [turn("Where is the fuse box?", "In the hall.")] }, { turns: [turn("How long can guests stay?", "Three weeks.")] });
      keepOpenHere("alice", newest.id);
      await open(); // the newest is open, and marked in the list
      const remove = async (q: string) => {
        fireEvent.click(screen.getByRole("button", { name: `Delete “${q}”` }));
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: `Delete conversation “${q}”` })); });
      };
      await remove("Can I paint the walls?");
      expect(focused()).toBe(screen.getByRole("heading", { name: "Your conversations" }));
      await remove("Where is the fuse box?");
      expect(focused()).toBe(screen.getByRole("heading", { name: "Your conversations" }));
      await remove("How long can guests stay?");
      expect(screen.queryByRole("heading", { name: "Your conversations" })).toBeNull();
      expect(focused()).toBe(screen.getByRole("heading", { level: 1 }));
      expect(focused()).toHaveTextContent("What would you like to know?");
    });

    it("from the start page's heading after deleting all", async () => {
      seed("alice", { turns: [turn("Can I paint the walls?", "Ask first.")] });
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Delete all" }));
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Delete all conversations" })); });
      expect(focused()).toBe(screen.getByRole("heading", { name: "What would you like to know?" }));
    });

    it("from the question after asking again", async () => {
      const [c] = seed("alice", { turns: [turn("How long can guests stay?", "", { state: "asking", sources: [], searchQuery: null })] });
      keepOpenHere("alice", c.id);
      await open();
      scripts.push(answers("Three weeks."));
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Ask again" })); });
      expect(focused()).toBe(screen.getByRole("heading", { level: 1 }));
      expect(focused()).toHaveTextContent("How long can guests stay?");
    });
  });

  describe("signing out", () => {
    const keysOf = (store: Storage) => Array.from({ length: store.length }, (_, i) => store.key(i)).filter((k) => k?.includes("alice"));

    it("drops everything in every tab when forgotten in this one, and nothing is written back", async () => {
      const [c] = seed("alice", { turns: [turn("How long can guests stay?", "Three weeks.")] });
      keepOpenHere("alice", c.id);
      await open();
      const slow = gated("Only with consent.");
      scripts.push(slow.script);
      await act(async () => { ctx.followUp("And pets?"); });

      await act(async () => { forgetConversations("alice"); });
      await slow.release();
      expect(ctx.asked).toBeNull();
      expect(ctx.conversations).toEqual([]);
      expect(keysOf(window.localStorage)).toEqual([]);
      expect(keysOf(window.sessionStorage)).toEqual([]);
    });

    it("drops everything when another tab forgot it, and nothing is written back", async () => {
      const [c] = seed("alice", { turns: [turn("How long can guests stay?", "Three weeks.")] });
      keepOpenHere("alice", c.id);
      await open();
      const slow = gated("Only with consent.");
      scripts.push(slow.script);
      await act(async () => { ctx.followUp("And pets?"); });

      // What the other tab's sign-out leaves behind, and tells this one.
      window.localStorage.removeItem("rag_conversations_alice");
      window.localStorage.removeItem("rag_writing_alice");
      await heard();
      expect(ctx.asked).toBeNull();
      expect(openHere("alice")).toBeNull();
      expect(screen.queryByText("How long can guests stay?")).toBeNull();

      await slow.release();
      await act(async () => { ctx.ask("Anything else?"); }); // even if it were asked to keep something
      expect(keysOf(window.localStorage)).toEqual([]);
      expect(keysOf(window.sessionStorage)).toEqual([]);
    });
  });
});
