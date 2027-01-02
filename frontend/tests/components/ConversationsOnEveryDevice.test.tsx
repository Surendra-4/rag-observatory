import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AskPage } from "@/components/ask/AskPage";
import { ToastProvider } from "@/components/ui/Toast";
import { ApiError, askApi, conversationsApi, documentsApi, searchApi, type AskSseEvent, type RetrievalResult } from "@/lib/api";
import { AskProvider, useAsk } from "@/lib/ask/AskContext";
import { answered, forgetConversations, newTurn, readConversations, saveTurn } from "@/lib/ask/conversations";
import { AccountServer, signInAs } from "../setup/accountServer";
import { setWindow } from "../setup/window";
import { followUp, followUpAnswer, followUpPrompt } from "../unit/penguins";

const auth = vi.hoisted(() => ({ user: { id: "alice", is_admin: false } }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/ask" }));

function passage(n: number, text: string): RetrievalResult {
  return {
    text, chunk_id: `doc_${n}:0:aaaa000${n}`, doc_id: `doc_${n}`, document_name: `File ${n}.pdf`, source_path: null, page_number: null,
    chunk_index: 0, hybrid_score: 0.03, rrf_score: 0.03, vector_rank: n, bm25_rank: n, rerank_score: null, metadata: {},
  };
}
const SOURCES = [passage(1, "Guests may stay for up to three weeks in a row."), passage(2, "Pets need the landlord's written consent.")];

/** Answers the next question with `text`, once `release` is called if `later`; `cutShort` when the model ran out of room. */
function answerWith(text: string, later = false, cutShort = false): () => Promise<void> {
  let open = () => {};
  const gate = later ? new Promise<void>((resolve) => { open = resolve; }) : null;
  vi.spyOn(askApi, "streamAsk").mockImplementationOnce(async function* (): AsyncGenerator<AskSseEvent> {
    yield { type: "sources", request_id: "r", search_query: "q", sources: SOURCES };
    yield { type: "token", token: text };
    await gate;
    yield { type: "done", request_id: "r", answer: text, cut_short: cutShort, metrics: { retrieval_time_ms: 1, generation_time_ms: 1, total_time_ms: 2, num_context_docs: 2 } };
  });
  return () => act(async () => { open(); });
}

beforeAll(() => setWindow(1440));

describe("conversations on every device", () => {
  let server: AccountServer;
  let ctx: ReturnType<typeof useAsk>;

  function Harness() {
    ctx = useAsk();
    return <AskPage />;
  }
  const open = () => act(async () => { render(<ToastProvider><AskProvider><Harness /></AskProvider></ToastProvider>); });
  const ask = (question: string) => act(async () => { ctx.ask(question); });
  /** As a browser does it: what is pressed has the keyboard from then on. */
  const press = (name: string | RegExp) => act(async () => {
    const button = screen.getByRole("button", { name });
    button.focus();
    fireEvent.click(button);
  });
  /** Come back to the page `seconds` later. */
  const comeBack = (seconds: number) => act(async () => {
    vi.setSystemTime(Date.now() + seconds * 1000);
    window.dispatchEvent(new Event("focus"));
  });

  /** Another device of the same person: nothing in its browser yet, or what `kept` says. */
  async function onAnotherDevice(kept: string | null = null): Promise<string | null> {
    cleanup();
    const before = window.localStorage.getItem("rag_conversations_alice");
    window.localStorage.clear();
    window.sessionStorage.clear();
    if (kept) window.localStorage.setItem("rag_conversations_alice", kept);
    signInAs("alice");
    vi.setSystemTime(Date.now() + 60_000);
    await open();
    return before;
  }

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.useFakeTimers({ now: new Date("2026-12-01T10:00:00Z"), toFake: ["Date", "setTimeout", "clearTimeout"] });
    auth.user = { id: "alice", is_admin: false };
    signInAs("alice");
    server = new AccountServer(SOURCES);
    vi.spyOn(documentsApi, "listDocuments").mockResolvedValue({
      documents: [
        { doc_id: "doc_1", document_name: "File 1.pdf", chunk_count: 1 },
        { doc_id: "doc_2", document_name: "File 2.pdf", chunk_count: 1 },
      ],
      total_documents: 2, total_chunks: 2, request_id: "r",
    });
    vi.spyOn(searchApi, "searchDocuments").mockResolvedValue({ results: SOURCES, request_id: "r" });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("carries on, on the phone, with what was asked on the laptop, and back", async () => {
    await open();
    answerWith("Three weeks at most [1].");
    await ask("How long can guests stay?");
    expect(server.questions("alice")).toEqual([["How long can guests stay?"]]);

    const laptop = await onAnotherDevice();
    await press(/^How long can guests stay\?/);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("How long can guests stay?");
    expect(screen.getByRole("button", { name: "Passage 1, from File 1" })).toBeInTheDocument();
    expect(screen.getByText("Guests may stay for up to three weeks in a row.")).toBeInTheDocument();
    answerWith("Only with written consent [2].");
    await act(async () => { ctx.followUp("And pets?"); });
    expect(askApi.streamAsk).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: "And pets?", history: [{ question: "How long can guests stay?", answer: "Three weeks at most [1]." }] }), expect.anything(),
    );

    await onAnotherDevice(laptop);
    expect(within(screen.getByRole("region", { name: "Your conversations" })).getByText(/^2 questions/)).toBeInTheDocument();
  });

  it("shows the sources of an earlier answer there too, and says so where they are no longer kept", async () => {
    await open();
    answerWith("Three weeks at most [1].");
    await ask("How long can guests stay?");
    answerWith("Only with written consent [2].");
    await act(async () => { ctx.followUp("And pets?"); });

    await onAnotherDevice();
    await press(/^How long can guests stay\?/);
    const earlier = within(screen.getByRole("region", { name: "Earlier in this conversation" }));
    expect(earlier.getByRole("button", { name: "Passage 1, from File 1" })).toBeInTheDocument();
    expect(earlier.getByText("Its steps were not kept.")).toBeInTheDocument();
    await act(async () => { fireEvent.click(earlier.getByRole("button", { name: "Passage 1, from File 1" })); });
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Guests may stay for up to three weeks in a row.");

    // As an earlier version of the site left them.
    const [talk] = readConversations("alice");
    const bare = { ...talk, turns: [{ ...talk.turns[0], sources: [] }, talk.turns[1]] };
    await onAnotherDevice(JSON.stringify({ version: 1, deleted: [], conversations: [bare] }));
    await press(/^How long can guests stay\?/);
    const then = within(screen.getByRole("region", { name: "Earlier in this conversation" }));
    expect(then.queryByRole("button", { name: /^Passage 1/ })).toBeNull();
    expect(then.getByText("Its sources and steps were not kept.")).toBeInTheDocument();
    await act(async () => { fireEvent.click(then.getByRole("button", { name: "Why?" })); });
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Its sources are gone too.");
  });

  it("says on the other device too that an answer stops early", async () => {
    const ROOM = /^The model ran out of room, so this answer stops early\./;
    await open();
    answerWith("Three weeks, and pets", false, true);
    await ask("What does the lease say?");
    expect(screen.getByText(ROOM)).toBeInTheDocument();

    await onAnotherDevice();
    await press(/^What does the lease say\?/);
    expect(screen.getByText("Three weeks, and pets")).toBeInTheDocument();
    expect(screen.getByText(ROOM)).toBeInTheDocument();
  });

  it("asks the server one thing at a time, and once more for whatever came up meanwhile", async () => {
    await open();
    const release = server.hold();
    answerWith("Three weeks.");
    await ask("How long can guests stay?");
    expect(server.asked).toHaveLength(2); // on opening, and the answer being handed in now
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(server.asked).toHaveLength(2);

    await act(async () => { release(); });
    await act(async () => {});
    expect(server.asked).toHaveLength(3);
    expect(server.asked[2]).toEqual({ have: { [readConversations("alice")[0].id]: expect.any(Number) }, changed: [] });
  });

  it("hands in an answer when it is there, not the question before it", async () => {
    await open();
    const finish = answerWith("Three weeks.", true);
    await ask("How long can guests stay?");
    await comeBack(60);
    expect(server.asked).toHaveLength(2);
    expect(server.asked[1].changed).toEqual([]);
    await finish();
    expect(server.questions("alice")).toEqual([["How long can guests stay?"]]);
  });

  it("hands in, once, what an earlier version kept in this browser only", async () => {
    const turn = answered(newTurn("Asked last month?", "answer"), { answer: "Yes [1].", sources: SOURCES, searchQuery: null });
    saveTurn("alice", { id: "old", at: 0, lookIn: null, turns: [turn] }, turn);
    await open();
    expect(server.questions("alice")).toEqual([["Asked last month?"]]);
    await comeBack(60);
    expect(server.asked[1]).toEqual({ have: { old: expect.any(Number) }, changed: [] });
  });

  it("shows what the other device did when the person comes back, without asking all the time", async () => {
    await open();
    answerWith("Three weeks.");
    await ask("How long can guests stay?");
    const laptop = await onAnotherDevice();
    answerWith("Tuesday.");
    await ask("Which night are the bins?");
    await onAnotherDevice(laptop);

    const before = server.asked.length;
    await comeBack(5);
    expect(server.asked).toHaveLength(before);
    await comeBack(15);
    expect(server.asked).toHaveLength(before + 1);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(server.asked).toHaveLength(before + 2);
    expect(within(screen.getByRole("region", { name: "Your conversations" })).getAllByRole("listitem")).toHaveLength(2);
  });

  it("keeps the steps of the answer on screen when it is handed in, and when more comes from another device", async () => {
    vi.spyOn(askApi, "streamAsk").mockImplementationOnce(async function* (): AsyncGenerator<AskSseEvent> {
      yield { type: "sources", request_id: "r", search_query: "q", sources: SOURCES };
      yield { type: "steps", request_id: "r", steps: { ...followUp, prompt: followUpPrompt, answer: followUpAnswer } };
      yield { type: "token", token: "Fish and krill." };
      yield { type: "done", request_id: "r", answer: "Fish and krill.", metrics: { retrieval_time_ms: 1, generation_time_ms: 1, total_time_ms: 2, num_context_docs: 2 } };
    });
    await open();
    await ask("And what do they eat?");
    expect(server.questions("alice")).toEqual([["And what do they eat?"]]);
    // "Why?" would stand here if they were not kept.
    expect(screen.getByRole("button", { name: "How this answer was made" })).toBeInTheDocument();

    await conversationsApi.syncConversations({ have: {}, changed: [{ id: "phone", at: 1, look_in: null, turns: [{ id: "t", question: "Asked on the phone?", mode: "answer", answer: "Yes.", state: "done", sources: [], before: null }] }] });
    await comeBack(60);
    expect(ctx.conversations).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "How this answer was made" }));
    expect(screen.getByText("Searched 2 passages: 4 by meaning + 3 by words, merged 4, sent 2 to the model")).toBeInTheDocument();
  });

  it("closes a conversation that was deleted on another device", async () => {
    await open();
    answerWith("Three weeks.");
    await ask("How long can guests stay?");
    const [{ id }] = readConversations("alice");
    await conversationsApi.deleteConversation(id); // on the phone
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("How long can guests stay?");
    await comeBack(60);
    expect(screen.getByRole("heading", { name: "What would you like to know?" })).toBeInTheDocument();
    expect(readConversations("alice")).toEqual([]);
  });

  describe("deleting", () => {
    async function withTwo() {
      await open();
      answerWith("Three weeks.");
      await ask("How long can guests stay?");
      await press("New question");
      answerWith("Tuesday.");
      await ask("Which night are the bins?");
      await press("New question");
    }

    it("deletes one, and then all, on every device", async () => {
      await withTwo();
      await press("Delete “How long can guests stay?”");
      expect(server.questions("alice")).toHaveLength(2);
      await press("Delete conversation “How long can guests stay?”");
      expect(server.questions("alice")).toEqual([["Which night are the bins?"]]);
      expect(screen.getByText("Conversation deleted")).toBeInTheDocument();

      await press("Delete all");
      await press("Delete all conversations");
      expect(server.questions("alice")).toEqual([]);
      expect(screen.getByText("All conversations deleted")).toBeInTheDocument();
      expect(screen.queryByRole("region", { name: "Your conversations" })).toBeNull();
    });

    it("says so, and keeps them, when the server did not do it", async () => {
      await withTwo();
      server.down = true;
      await press("Delete “How long can guests stay?”");
      await press("Delete conversation “How long can guests stay?”");
      expect(screen.getByText("The server didn’t answer, so that may not be deleted yet. Try again.")).toBeInTheDocument();
      expect(screen.queryByText("Conversation deleted")).toBeNull();
      expect(screen.getByRole("button", { name: "Delete “How long can guests stay?”" })).toBeEnabled();

      vi.mocked(conversationsApi.deleteAllConversations).mockRejectedValueOnce(
        new ApiError({ status: 429, code: "rate_limited", message: "Too many changes to your conversations. Try again in 20 seconds." }),
      );
      await press("Delete all");
      await press("Delete all conversations");
      expect(screen.getByText("Too many changes to your conversations. Try again in 20 seconds.")).toBeInTheDocument();
      expect(screen.queryByText("All conversations deleted")).toBeNull();
      expect(readConversations("alice")).toHaveLength(2);
    });

    it("leaves the keyboard with the person who has moved on while the server answers", async () => {
      await withTwo();
      const release = server.hold();
      await press("Delete “How long can guests stay?”");
      await press("Delete conversation “How long can guests stay?”");
      const box = document.getElementById("start-question")!;
      act(() => box.focus()); // on to the next question
      await act(async () => { release(); });
      expect(screen.queryByText("How long can guests stay?")).toBeNull();
      expect(box).toHaveFocus();
    });

    it("keeps asking after a 'Delete all' that did not work, so that it can be pressed again", async () => {
      await withTwo();
      server.down = true;
      await press("Delete all");
      await press("Delete all conversations");
      expect(screen.getByText("Delete all your conversations, on every device? They can’t be brought back.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Keep them" })).toBeEnabled();
      server.down = false;
      await press("Delete all conversations");
      expect(server.questions("alice")).toEqual([]);
    });

    it("asks about all of them as a question of its own, with the keyboard on the safe answer, and gives it back", async () => {
      await withTwo();
      await press("Delete all");
      const question = screen.getByRole("group", { name: "Delete all your conversations, on every device? They can’t be brought back." });
      expect(screen.getByRole("button", { name: "Keep them" })).toHaveFocus();
      await press("Keep them");
      expect(screen.getByRole("button", { name: "Delete all" })).toHaveFocus();
      await press("Delete all");
      await act(async () => { fireEvent.keyDown(screen.getByRole("button", { name: "Keep them" }), { key: "Escape" }); });
      expect(question).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Delete all" })).toHaveFocus();
    });

    it("takes a double click for one press", async () => {
      await withTwo();
      const click = (name: string, detail: number) => act(async () => { fireEvent.click(screen.getByRole("button", { name }), { detail }); });
      await click("Delete “How long can guests stay?”", 1);
      await click("Delete conversation “How long can guests stay?”", 2);
      expect(conversationsApi.deleteConversation).not.toHaveBeenCalled();
      await click("Delete conversation “How long can guests stay?”", 1);
      expect(conversationsApi.deleteConversation).toHaveBeenCalledTimes(1);
    });

    it("shows that it is under way, and takes no second press", async () => {
      await withTwo();
      const release = server.hold();
      await press("Delete “How long can guests stay?”");
      await press("Delete conversation “How long can guests stay?”");
      expect(screen.getByRole("button", { name: "Delete “How long can guests stay?”" })).toHaveAttribute("aria-busy", "true");
      await press("Delete “How long can guests stay?”");
      expect(screen.queryByRole("button", { name: /^Delete conversation/ })).toBeNull();
      expect(conversationsApi.deleteConversation).toHaveBeenCalledTimes(1);
      await act(async () => { release(); });
      expect(screen.queryByText("How long can guests stay?")).toBeNull();
      expect(screen.getByRole("heading", { name: "Your conversations" })).toHaveFocus();
    });

    it("deletes nothing of the account that another tab has just signed in to", async () => {
      await withTwo();
      signInAs("bob");
      await press("Delete all");
      await press("Delete all conversations");
      expect(conversationsApi.deleteAllConversations).not.toHaveBeenCalled();
      const before = server.asked.length;
      await comeBack(60);
      expect(server.asked).toHaveLength(before);
    });
  });

  describe("when it does not work", () => {
    const LATE = "This list couldn’t be brought up to date, so it may differ from your other devices.";

    it("says so, tries again by itself a few times, and goes on when the server is back", async () => {
      await open();
      server.down = true;
      answerWith("Three weeks.");
      await ask("How long can guests stay?");
      expect(screen.getByText("Three weeks.", { ignore: "[role=log] *" })).toBeInTheDocument(); // the answer itself is not held up
      await press("New question");
      expect(screen.getByText(LATE)).toBeInTheDocument();
      expect(screen.queryByText(/^Kept with your account/)).toBeNull();

      const before = server.asked.length;
      for (const seconds of [5, 30, 120, 600]) await act(async () => { vi.advanceTimersByTime(seconds * 1000); });
      expect(server.asked).toHaveLength(before + 3);

      server.down = false;
      await comeBack(1);
      expect(screen.queryByText(LATE)).toBeNull();
      expect(server.questions("alice")).toEqual([["How long can guests stay?"]]);
    });

    it("offers to try again, also where there is nothing to list yet", async () => {
      await conversationsApi.syncConversations({ have: {}, changed: [{ id: "phone", at: 1, look_in: null, turns: [{ id: "t", question: "Asked on the phone?", mode: "answer", answer: "Yes.", state: "done", sources: [], before: null }] }] });
      server.down = true;
      await open();
      expect(within(screen.getByRole("region", { name: "Your conversations" })).getByRole("status")).toHaveTextContent(/^They couldn’t be loaded\.$/);
      expect(screen.queryByRole("button", { name: "Delete all" })).toBeNull();
      await press("Try again");
      expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();

      server.down = false;
      const release = server.hold();
      screen.getByRole("button", { name: "Try again" }).focus();
      const before = server.asked.length;
      await press("Try again");
      expect(screen.getByRole("button", { name: "Try again" })).toHaveAttribute("aria-busy", "true");
      await press("Try again"); // a second press asks for nothing more
      await act(async () => { release(); });
      await act(async () => {});
      expect(server.asked).toHaveLength(before + 1);
      expect(screen.getByRole("button", { name: /^Asked on the phone\?/ })).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "Your conversations" })).toHaveFocus();
    });

    it("says when the server cannot open some of them", async () => {
      server.unreadable = true;
      await open();
      expect(screen.getByRole("region", { name: "Your conversations" })).toHaveTextContent("The server couldn’t open some of your conversations");
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

      // Nothing to see, but this is how to be rid of them.
      vi.mocked(conversationsApi.deleteAllConversations).mockImplementationOnce(async () => { server.unreadable = false; return { deleted: true }; });
      await press("Delete all");
      await press("Delete all conversations");
      expect(screen.queryByRole("region", { name: "Your conversations" })).toBeNull();
    });
  });

  it("keeps the number of a passage whose file is gone, and says that it is", async () => {
    await open();
    answerWith("Three weeks [1], pets with consent [2].");
    await ask("How long can guests and pets stay?");
    server.forgetFile("doc_2");
    await onAnotherDevice();
    await press(/^How long can guests and pets stay\?/);

    expect(screen.getByText("Guests may stay for up to three weeks in a row.")).toBeInTheDocument();
    expect(screen.getByText("This passage is no longer in your files.")).toBeInTheDocument();
    expect(screen.queryByText("Untitled file")).toBeNull();
    await press("Passage 2, no longer in your files");
    expect(document.getElementById("passage-2")).toHaveTextContent(/^Source 22This passage is no longer in your files\.$/);
  });

  it("leaves nothing behind when the person signs out while the server is answering", async () => {
    await conversationsApi.syncConversations({ have: {}, changed: [{ id: "phone", at: 1, look_in: null, turns: [{ id: "t", question: "Asked on the phone?", mode: "answer", answer: "Yes.", state: "done", sources: [], before: null }] }] });
    const release = server.hold();
    await open();
    await act(async () => { forgetConversations("alice"); });
    await act(async () => { release(); });
    expect(window.localStorage.getItem("rag_conversations_alice")).toBeNull();
    expect(screen.queryByText("Asked on the phone?")).toBeNull();
    expect(ctx.conversations).toEqual([]);
  });
});
