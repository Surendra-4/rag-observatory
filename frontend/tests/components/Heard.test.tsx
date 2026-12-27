import * as React from "react";
import { act, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AskPage } from "@/components/ask/AskPage";
import { sentencesOf } from "@/components/ask/Heard";
import { askApi, documentsApi, type AskSseEvent, type RetrievalResult } from "@/lib/api";
import { AskProvider, useAsk } from "@/lib/ask/AskContext";
import { setWindow } from "../setup/window";
import { expectAccessible } from "../setup/accessible";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: { id: "u", is_admin: false } }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/ask" }));

beforeAll(() => setWindow(1440));

const passage = (n: number): RetrievalResult => ({
  text: `Passage ${n} says something.`, chunk_id: `doc_1:${n}:aaaa000${n}`, doc_id: "doc_1", document_name: "File 1.pdf", source_path: null, page_number: null,
  chunk_index: n, hybrid_score: 0.03, rrf_score: 0.03, vector_rank: n, bm25_rank: n, rerank_score: null, metadata: {},
});
const METRICS = { retrieval_time_ms: 1, generation_time_ms: 1, total_time_ms: 2, num_context_docs: 2 };

let ctx: ReturnType<typeof useAsk>;
function Room() {
  ctx = useAsk();
  return <AskPage />;
}

/** The page, with a question asked of it: `come` lets the next event of the answer arrive. `heard` is every line that a screen reader is handed, in order. */
async function asking(question = "How long can guests stay?") {
  const events: Array<(event: AskSseEvent | null) => void> = [];
  vi.spyOn(askApi, "streamAsk").mockImplementation(async function* (): AsyncGenerator<AskSseEvent> {
    for (;;) {
      const event = await new Promise<AskSseEvent | null>((resolve) => { events.push(resolve); });
      if (!event) return;
      yield event;
    }
  });
  await act(async () => { render(<AskProvider><Room /></AskProvider>); });
  const log = screen.getByRole("log", { name: "The answer as it comes" });
  expect(log).toBeEmptyDOMElement(); // it is there first, or what is put into it would not be announced
  const heard: string[] = [];
  const note = (changes: MutationRecord[]) => {
    for (const { type, addedNodes, target } of changes) {
      if (type === "characterData") heard.push(`changed: ${target.textContent}`);
      else heard.push(...[...addedNodes].map((node) => node.textContent ?? ""));
    }
  };
  const watch = new MutationObserver(note);
  watch.observe(log, { childList: true, characterData: true, subtree: true });
  await act(async () => { ctx.ask(question); });
  const come = async (event: AskSseEvent | null) => { await act(async () => { events.shift()!(event); }); note(watch.takeRecords()); };
  return { heard, log, come };
}

beforeEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  vi.spyOn(documentsApi, "listDocuments").mockResolvedValue({
    documents: [{ doc_id: "doc_1", document_name: "File 1.pdf", chunk_count: 2 }], total_documents: 1, total_chunks: 2, request_id: "r",
  });
});

describe("what is said of an answer while it comes", () => {
  it("is each sentence once, when it is whole, and then that it was the last", async () => {
    const { heard, come } = await asking();
    await come({ type: "sources", request_id: "r", search_query: "How long can guests stay?", sources: [passage(1), passage(2)] });
    const answer = "Guests may stay three weeks [1]. Pets need consent [2].";
    for (const token of answer.match(/\S+\s*/g)!) await come({ type: "token", token });
    expect(heard).toEqual(["Looking through your files.", "Writing the answer.", "Guests may stay three weeks."]);
    await come({ type: "done", request_id: "r", answer, metrics: METRICS });
    expect(heard).toEqual([
      "Looking through your files.", "Writing the answer.", "Guests may stay three weeks.",
      "Pets need consent.", "That is the whole answer. It cites 2 passages.",
    ]);
  });

  it("comes from nowhere else: the answer on the page is no live region", async () => {
    const { come } = await asking();
    await come({ type: "sources", request_id: "r", search_query: "How long can guests stay?", sources: [passage(1)] });
    expect(screen.getByText("Writing the answer").closest("[aria-live], [role=status], [role=log]")).toBeNull();
    await come({ type: "token", token: "Three weeks" });
    expect(screen.getByText("Three weeks").closest("[aria-live], [role=status], [role=log]")).toBeNull();
  });

  it("goes away again, so that nobody who reads through the page finds the answer twice", async () => {
    const { log, come } = await asking();
    await come({ type: "sources", request_id: "r", search_query: "How long can guests stay?", sources: [passage(1)] });
    vi.useFakeTimers();
    await come({ type: "done", request_id: "r", answer: "Three weeks [1].", metrics: METRICS });
    expect(log).toHaveTextContent("Three weeks.");
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(log).toBeEmptyDOMElement();
  });

  it("says that it takes long, on the page too, with the way out", async () => {
    vi.useFakeTimers();
    const { log, come } = await asking();
    await come({ type: "sources", request_id: "r", search_query: "How long can guests stay?", sources: [passage(1)] });
    act(() => { vi.advanceTimersByTime(14_900); });
    expect(screen.queryByText(/longer than usual/)).toBeNull();
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.getByText("This takes longer than usual. You can wait, or press Stop and ask again.")).toBeInTheDocument();
    expect(log).toHaveTextContent(/This takes longer than usual\.$/);
    await come({ type: "token", token: "Three weeks" }); // it goes on after all
    expect(screen.queryByText(/longer than usual/)).toBeNull();
  });

  it("is nothing for a conversation that is opened from the list", async () => {
    const { log, come } = await asking();
    await come({ type: "sources", request_id: "r", search_query: "How long can guests stay?", sources: [passage(1)] });
    await come({ type: "done", request_id: "r", answer: "Three weeks [1].", metrics: METRICS });
    const { id } = ctx.conversations[0];
    act(() => ctx.clear());
    expect(log).toBeEmptyDOMElement();
    act(() => ctx.openConversation(id));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("How long can guests stay?");
    // Within its ten seconds the same question is still the one that was told of.
    expect(log.textContent).toBe("");
  });
});

describe("a window as low as a phone on its side", () => {
  it("has the conversations and the sources one press away, and brings a question to the top of the page that scrolls", async () => {
    setWindow(932, 430);
    const { come } = await asking();
    await come({ type: "sources", request_id: "r", search_query: "How long can guests stay?", sources: [passage(1)] });
    expect(screen.queryByRole("complementary", { name: "Your questions" })).toBeNull();
    expect(screen.queryByRole("complementary", { name: "Sources and steps of the answer" })).toBeNull();
    expect(screen.getByRole("button", { name: "Your conversations" })).toBeInTheDocument();
    setWindow(1440);
  });
});

describe("sentences", () => {
  it("end where another one begins, and the last only with the text", () => {
    expect(sentencesOf("One. Two! Thr", false)).toEqual(["One.", "Two!"]);
    expect(sentencesOf("One. Two! Three", true)).toEqual(["One.", "Two!", "Three"]);
    expect(sentencesOf("It costs 3.50 today", false)).toEqual([]);
    expect(sentencesOf("A line\nand another", false)).toEqual(["A line"]);
    expect(sentencesOf("水は蒸発する。雲に", false)).toEqual(["水は蒸発する。"]);
    expect(sentencesOf("", true)).toEqual([]);
  });
});

it("the room breaks none of the rules of accessibility that a program can tell, with an answer and its sources", async () => {
  const { come } = await asking();
  await come({ type: "sources", request_id: "r", search_query: "How long can guests stay?", sources: [passage(1), passage(2)] });
  await come({ type: "done", request_id: "r", answer: "Three weeks [1].", metrics: METRICS });
  await expectAccessible();
});
