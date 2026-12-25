import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AskPage } from "@/components/ask/AskPage";
import { askApi, documentsApi, searchApi, studyApi, type AskRequest, type AskSseEvent, type RetrievalResult } from "@/lib/api";
import { AskProvider, HISTORY_LIMITS, useAsk } from "@/lib/ask/AskContext";
import { DEFAULTS } from "@/lib/learn/defaults";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: { id: "u", is_admin: false } }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/ask" }));

const SOURCES: RetrievalResult[] = [{
  text: "Guests may stay for up to three weeks in a row.", chunk_id: "doc_1:0:aaaa0001", doc_id: "doc_1", document_name: "File 1.pdf",
  source_path: null, page_number: null, chunk_index: 0, hybrid_score: 0.03, rrf_score: 0.03, vector_rank: 1, bm25_rank: 1, rerank_score: null, metadata: {},
}];
const METRICS = { retrieval_time_ms: 1, generation_time_ms: 1, total_time_ms: 2, num_context_docs: 1 };

type Script = (signal?: AbortSignal) => AsyncGenerator<AskSseEvent>;

/** Writes the whole answer. */
const answers = (text: string): Script => async function* () {
  yield { type: "sources", request_id: "r", search_query: "q", sources: SOURCES };
  yield { type: "token", token: text };
  yield { type: "done", request_id: "r", answer: text, metrics: METRICS };
};

/** Writes `text`, then waits until the person presses Stop. */
const stopsAfter = (text: string): Script => async function* (signal) {
  yield { type: "sources", request_id: "r", search_query: "q", sources: SOURCES };
  if (text) yield { type: "token", token: text };
  await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve()));
};

/** The chat model fails part-way, the way the server reports it. */
const fails = (partial: string, message: string): Script => async function* () {
  yield { type: "sources", request_id: "r", search_query: "q", sources: SOURCES };
  if (partial) yield { type: "token", token: partial };
  yield { type: "error", message, request_id: "r" };
  yield { type: "done", request_id: "r", answer: partial, metrics: METRICS };
};

describe("what a follow-up sends of the conversation", () => {
  const sent: AskRequest[] = [];
  let scripts: Script[] = [];
  let ctx: ReturnType<typeof useAsk>;

  function Harness() {
    ctx = useAsk();
    return <AskPage />;
  }

  beforeEach(() => {
    sent.length = 0;
    scripts = [];
    vi.spyOn(documentsApi, "listDocuments").mockResolvedValue({
      documents: [{ doc_id: "doc_1", document_name: "File 1.pdf", chunk_count: 1 }], total_documents: 1, total_chunks: 1, request_id: "r",
    });
    // One that is still on its way when a test ends would be the answer to the next one.
    vi.spyOn(studyApi, "getSetup").mockRejectedValue(new Error("not asked for here"));
    vi.spyOn(askApi, "streamAsk").mockImplementation((req: AskRequest, signal?: AbortSignal) => {
      sent.push(req);
      const next = scripts.shift();
      if (!next) throw new Error("nothing scripted");
      return next(signal);
    });
  });

  async function start(question: string, script: Script) {
    scripts.push(script);
    render(<AskProvider><Harness /></AskProvider>);
    await act(async () => { ctx.ask(question); });
  }

  async function followUp(question: string, script: Script) {
    scripts.push(script);
    const before = sent.length;
    await act(async () => { ctx.followUp(question); });
    await waitFor(() => expect(sent).toHaveLength(before + 1));
    await waitFor(() => expect(ctx.busy).toBe(false));
    return sent[sent.length - 1];
  }

  it("cuts a long answer to what the server reads, and keeps it whole on screen", async () => {
    // An emoji right at the cut: the server counts it as one character, so it stays whole.
    const long = "a".repeat(HISTORY_LIMITS.answerChars - 1) + "🐧" + "b".repeat(5000);
    await start("How long can guests stay?", answers(long));
    const field = await screen.findByLabelText("Ask a follow-up");

    scripts.push(answers("Only with written consent."));
    fireEvent.change(field, { target: { value: "And pets?" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Ask the follow-up" })); });
    await waitFor(() => expect(sent).toHaveLength(2));

    expect(sent[1].history).toEqual([{ question: "How long can guests stay?", answer: "a".repeat(HISTORY_LIMITS.answerChars - 1) + "🐧" }]);
    expect(screen.getByRole("region", { name: "Earlier in this conversation" })).toHaveTextContent("b".repeat(5000));
  });

  it("sends only the last turns, each question cut too", async () => {
    const longQuestion = "Why? ".repeat(500); // 2,500 characters
    await start(longQuestion, answers("One."));
    for (const n of [2, 3, 4, 5]) await followUp(`Question ${n}?`, answers(`Answer ${n}.`));
    const last = await followUp("Question 6?", answers("Answer 6."));

    expect(last.history).toHaveLength(HISTORY_LIMITS.turns);
    expect(last.history?.map((t) => t.question)).toEqual(["Question 2?", "Question 3?", "Question 4?", "Question 5?"]);
    expect(sent[1].history?.[0].question).toBe(longQuestion.slice(0, HISTORY_LIMITS.questionChars));
    expect(ctx.thread).toHaveLength(5); // all of it stays on screen
  });

  it("sends a stopped answer as far as it got", async () => {
    await start("How long can guests stay?", stopsAfter("Three weeks at"));
    await act(async () => { fireEvent.click(await screen.findByRole("button", { name: "Stop" })); });
    expect(await screen.findByLabelText("Ask a follow-up")).toBeInTheDocument();

    const req = await followUp("And pets?", answers("Only with consent."));
    expect(req.history).toEqual([{ question: "How long can guests stay?", answer: "Three weeks at" }]);
  });

  it("sends the question alone when it was stopped before any answer", async () => {
    await start("How long can guests stay?", stopsAfter(""));
    await act(async () => { fireEvent.click(await screen.findByRole("button", { name: "Stop" })); });
    expect(await screen.findByText("Stopped.")).toBeInTheDocument();

    const req = await followUp("And pets?", answers("Only with consent."));
    expect(req.history).toEqual([{ question: "How long can guests stay?", answer: "" }]);
  });

  it("never sends an error as if it were the answer", async () => {
    await start("How long can guests stay?", fails("Guests may", "Ollama is unreachable at localhost:11434"));
    await waitFor(() => expect(ctx.answer.state).toBe("error"));

    const req = await followUp("And pets?", answers("Only with consent."));
    expect(req.history).toEqual([{ question: "How long can guests stay?", answer: "" }]);
    expect(JSON.stringify(req)).not.toMatch(/unreachable|Guests may/);
  });

  it("shows a hosted provider's own words when it fails, not the hint for a local model", async () => {
    await start("How long can guests stay?", fails("Guests may", "OpenAI unreachable: the connection timed out"));
    expect(await screen.findByText("OpenAI unreachable: the connection timed out")).toBeInTheDocument();
    expect(screen.queryByText(/ollama serve/)).toBeNull();
    expect(screen.queryByText(/isn’t running/)).toBeNull();
  });

  it("tells a member that the local model is not running, without the command only its operator can run", async () => {
    vi.spyOn(studyApi, "getSetup").mockResolvedValue({ ...DEFAULTS, left_out: [{ step: "answer", reason: "not_running", why: "" }] });
    await start("How long can guests stay?", fails("", "Ollama not reachable."));
    expect(await screen.findByText(/The chat model on this server isn’t running\./)).toBeInTheDocument();
    expect(screen.getByText("Ollama not reachable.")).toBeInTheDocument();
    expect(screen.queryByText(/ollama serve/)).toBeNull();
  });

  it("sends the question of a passages-only search, which wrote no answer", async () => {
    vi.spyOn(searchApi, "searchDocuments").mockResolvedValue({ results: SOURCES, request_id: "r" });
    render(<AskProvider><Harness /></AskProvider>);
    await act(async () => { ctx.setMode("passages"); });
    await act(async () => { ctx.ask("Guest rules"); });
    await waitFor(() => expect(ctx.passages.results).toHaveLength(1));
    expect(sent).toHaveLength(0);

    const req = await followUp("How long can they stay?", answers("Three weeks."));
    expect(req.query).toBe("How long can they stay?");
    expect(req.history).toEqual([{ question: "Guest rules", answer: "" }]);
    expect(ctx.asked?.mode).toBe("answer");
  });
});
