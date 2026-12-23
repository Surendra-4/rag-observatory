import * as React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AskPage } from "@/components/ask/AskPage";
import { askApi, documentsApi, searchApi, type AskRequest, type AskSseEvent, type RetrievalResult } from "@/lib/api";
import { AskProvider, useAsk } from "@/lib/ask/AskContext";
import {
  forgetConversations, keepOpenHere, markWriting, openHere, readConversations, saveTurn, type Conversation, type SavedTurn,
} from "@/lib/ask/conversations";
import { AccountServer, signInAs } from "../setup/accountServer";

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
const heard = (key = "vf_conversations_alice") =>
  act(async () => { window.dispatchEvent(new StorageEvent("storage", { key, newValue: window.localStorage.getItem(key) })); });

const saved = (userId = "alice") => readConversations(userId);

describe("saved conversations", () => {
  const sent: AskRequest[] = [];
  let scripts: Script[] = [];
  let ctx: ReturnType<typeof useAsk>;
  let fetchSpy: ReturnType<typeof vi.spyOn>;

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
    new AccountServer(SOURCES);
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

    it("starts a new tab at the empty start page", async () => {
      seed("alice", { turns: [turn("How long can guests stay?", "Three weeks.")] });
      await open();
      expect(screen.getByRole("heading", { name: "What would you like to know?" })).toBeInTheDocument();
      expect(ctx.asked).toBeNull();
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
        { lookIn: { id: "doc_9", name: "Old lease.pdf" }, turns: [turn("Can I paint the walls?", "Ask first."), turn("And shelves?", "Yes.")] },
        { turns: [turn("How long can guests stay?", "Three weeks.")] },
      );
      await open();
      const list = within(screen.getByRole("region", { name: "Your conversations" }));
      const entries = list.getAllByRole("listitem");
      expect(entries.map((e) => e.textContent)).toEqual([
        expect.stringMatching(/^How long can guests stay\?1 question · today, /),
        expect.stringMatching(/^Can I paint the walls\?2 questions · today, .* · in Old lease$/),
      ]);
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
      expect(aside.getAllByRole("listitem")).toHaveLength(1); // the others, not the one on screen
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

    it("shows five, then all", async () => {
      seed("alice", ...Array.from({ length: 7 }, (_, i) => ({ turns: [turn(`Question ${i + 1}?`, "Yes.")] })));
      await open();
      const list = within(screen.getByRole("region", { name: "Your conversations" }));
      expect(list.getAllByRole("listitem")).toHaveLength(5);
      fireEvent.click(list.getByRole("button", { name: "Show all 7" }));
      expect(list.getAllByRole("listitem")).toHaveLength(7);
    });

    it("deletes one after a second press", async () => {
      seed("alice", { turns: [turn("Can I paint the walls?", "Ask first.")] }, { turns: [turn("How long can guests stay?", "Three weeks.")] });
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Delete “Can I paint the walls?”" }));
      expect(saved()).toHaveLength(2);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Really delete “Can I paint the walls?”" })); });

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
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Delete all" })); });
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
      expect(window.localStorage.getItem("vf_writing_alice")).not.toBeNull();
      await act(async () => { window.dispatchEvent(new Event("beforeunload")); });
      await first.release();
      await waitFor(() => expect(ctx.answer.state).toBe("error"));
      await act(async () => { window.dispatchEvent(new Event("pagehide")); });
      expect(saved()[0].turns[0]).toMatchObject({ state: "asking", answer: "" });
      expect(window.localStorage.getItem("vf_writing_alice")).toBeNull(); // nobody is writing it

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
      expect(window.localStorage.getItem("vf_writing_alice")).not.toBeNull();
      await act(async () => { window.dispatchEvent(new Event("pagehide")); }); // Safari can say this before cutting the answer off
      expect(window.localStorage.getItem("vf_writing_alice")).toBeNull();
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
      expect(saved()[1].turns[0]).toMatchObject({ question: "How long can guests stay?", state: "failed", answer: "", error: "network error" });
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
      await act(async () => { fireEvent.click(within(one.container).getByRole("button", { name: "Really delete “Can I paint the walls?”" })); });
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
      expect(view.getByText(/Three weeks at most/)).toBeInTheDocument();
      expect(view.queryByText(/in another tab/)).toBeNull();
    });

    it("says it was interrupted once the tab writing it has gone quiet", async () => {
      const [c] = seed("alice", { turns: [turn("How long can guests stay?", "", { id: "lost", state: "asking", sources: [], searchQuery: null })] });
      keepOpenHere("alice", c.id);
      markWriting("alice", "lost");
      await open();
      expect(screen.getByText(/being written in another tab/)).toBeInTheDocument();

      vi.setSystemTime(Date.now() + 11_000); // and it never said so again: it crashed or was closed
      await heard("vf_writing_alice");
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

    it("from the list's heading after a delete, and from the page's when the list is gone", async () => {
      const [, , newest] = seed("alice",
        { turns: [turn("Can I paint the walls?", "Ask first.")] }, { turns: [turn("Where is the fuse box?", "In the hall.")] }, { turns: [turn("How long can guests stay?", "Three weeks.")] });
      keepOpenHere("alice", newest.id);
      await open(); // the newest is open; the other two are listed beside it
      const remove = async (q: string) => {
        fireEvent.click(screen.getByRole("button", { name: `Delete “${q}”` }));
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: `Really delete “${q}”` })); });
      };
      await remove("Can I paint the walls?");
      expect(focused()).toBe(screen.getByRole("heading", { name: "Your conversations" }));
      await remove("Where is the fuse box?");
      expect(screen.queryByRole("heading", { name: "Your conversations" })).toBeNull();
      expect(focused()).toBe(screen.getByRole("heading", { level: 1 }));
      expect(focused()).toHaveTextContent("How long can guests stay?");
    });

    it("from the start page's heading after deleting all", async () => {
      seed("alice", { turns: [turn("Can I paint the walls?", "Ask first.")] });
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Delete all" }));
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Delete all" })); });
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
      window.localStorage.removeItem("vf_conversations_alice");
      window.localStorage.removeItem("vf_writing_alice");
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
