import * as React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AskPage } from "@/components/ask/AskPage";
import { CitedAnswer } from "@/components/ask/AnswerCard";
import { SourcePanel } from "@/components/citations/SourcePanel";
import { askApi, documentsApi, type AskRequest, type AskSseEvent, type RetrievalResult } from "@/lib/api";
import { AskProvider, useAsk } from "@/lib/ask/AskContext";
import { setWindow } from "../setup/window";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: { id: "u", is_admin: false } }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/ask" }));

beforeAll(() => setWindow(1440));

function passage(n: number, text: string): RetrievalResult {
  return {
    text, chunk_id: `doc_${n}:0:aaaa000${n}`, doc_id: `doc_${n}`, document_name: `File ${n}.pdf`, source_path: null, page_number: null,
    chunk_index: 0, hybrid_score: 0.03, rrf_score: 0.03, vector_rank: n, bm25_rank: n, rerank_score: null, metadata: {},
  };
}

const SOURCES = [passage(1, "Guests may stay for up to three weeks in a row."), passage(2, "Bins go out on Tuesday night."), passage(3, "Pets need the landlord's written consent.")];

describe("citations", () => {
  it("turns each mark in the answer into a button for that passage", () => {
    const onCite = vi.fn();
    render(<CitedAnswer answer="Three weeks at most [1]. Pets need consent [3]. See clause [9]." sources={SOURCES} onCite={onCite} />);
    expect(screen.getByRole("button", { name: "Passage 1, from File 1" })).toHaveTextContent("1");
    fireEvent.click(screen.getByRole("button", { name: "Passage 3, from File 3" }));
    expect(onCite).toHaveBeenCalledWith(3);
    expect(screen.queryByRole("button", { name: /Passage 9/ })).toBeNull();
    expect(screen.getByText(/See clause \[9\]\./)).toBeInTheDocument();
  });

  it("numbers the passages, and brings a cited one into view even when it was tucked away", () => {
    const { rerender } = render(<SourcePanel sources={SOURCES} reference="how long can guests stay, three weeks" />);
    expect(screen.getByText("File 1")).toBeInTheDocument();
    expect(screen.queryByText("File 3")).toBeNull(); // not marked, so one press away
    expect(document.getElementById("passage-1")).toHaveTextContent("Source 1");

    rerender(<SourcePanel sources={SOURCES} reference="how long can guests stay, three weeks" focus={{ passage: 3, at: 1 }} />);
    expect(screen.getByText("File 3")).toBeInTheDocument();
    expect(document.getElementById("passage-3")).toHaveClass("bg-accent-soft");
  });

  it("shows the passages the answer cites and no others, however close their wording", () => {
    const reference = "how long can guests stay with pets, three weeks with the landlord's consent";
    const { container } = render(<SourcePanel sources={SOURCES} reference={reference} cited={[3]} />);
    const marked = () => [...container.querySelectorAll("mark")].map((mark) => mark.closest("li")?.id);
    expect(marked()).toEqual(["passage-3"]);
    expect(screen.queryByText("File 1")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show 2 other passages" }));
    expect(screen.getByRole("list", { name: "Other passages" })).toHaveTextContent("Guests may stay for up to three weeks in a row.");
    expect(marked()).toEqual(["passage-3"]);
  });

  it("does not open the others when the passage that was pressed is there already", () => {
    render(<SourcePanel sources={SOURCES} reference="pets" cited={[3]} focus={{ passage: 3, at: 1 }} />);
    expect(document.getElementById("passage-3")).toHaveClass("bg-accent-soft");
    expect(screen.getByRole("button", { name: "Show 2 other passages" })).toBeInTheDocument();
  });
});

describe("follow-up questions", () => {
  const sent: AskRequest[] = [];
  const replies = ["Three weeks at most [1].", "Only with written consent [3]."];

  beforeEach(() => {
    sent.length = 0;
    vi.spyOn(documentsApi, "listDocuments").mockResolvedValue({
      documents: [{ doc_id: "doc_1", document_name: "File 1.pdf", chunk_count: 1 }], total_documents: 1, total_chunks: 1, request_id: "r",
    });
    vi.spyOn(askApi, "streamAsk").mockImplementation(async function* (req: AskRequest): AsyncGenerator<AskSseEvent> {
      sent.push(req);
      const answer = replies[sent.length - 1];
      yield { type: "sources", request_id: "r", search_query: req.history?.length ? "Can pets stay in the flat?" : req.query, sources: SOURCES };
      yield { type: "token", token: answer };
      yield { type: "done", request_id: "r", answer, metrics: { retrieval_time_ms: 1, generation_time_ms: 1, total_time_ms: 2, num_context_docs: 3 } };
    });
  });

  function Start() {
    const { ask } = useAsk();
    React.useEffect(() => { ask("How long can guests stay?"); }, []);
    return <AskPage />;
  }

  it("copies the answer, and does not say it did when it could not", async () => {
    const write = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("Not allowed")).mockResolvedValueOnce();
    await act(async () => { render(<AskProvider><Start /></AskProvider>); });
    const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
    await press("Copy");
    expect(screen.getByRole("status")).toHaveTextContent("It could not be copied. Select the text and copy it yourself.");
    await press("Not copied");
    expect(write).toHaveBeenLastCalledWith("Three weeks at most [1].");
    expect(screen.getByRole("status")).toHaveTextContent("Copied.");
    // The button says it, and stands in nothing that is read out as it changes: this would be said twice.
    expect(screen.getByRole("button", { name: "Copied" }).closest("[aria-live], [role=log]")).toBeNull();
  });

  it("sends the conversation along, keeps earlier turns in sight, and says what was searched for", async () => {
    render(<AskProvider><Start /></AskProvider>);
    const field = await screen.findByLabelText("Ask a follow-up");
    expect(sent[0].history).toBeUndefined();
    expect(screen.queryByText(/^Searched for/)).toBeNull(); // a first question is searched for as it is

    fireEvent.change(field, { target: { value: "And pets?" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Ask the follow-up" })); });

    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].query).toBe("And pets?");
    expect(sent[1].history).toEqual([{ question: "How long can guests stay?", answer: "Three weeks at most [1]." }]);
    expect(await screen.findByText("Searched for “Can pets stay in the flat?”")).toBeInTheDocument();

    const earlier = screen.getByRole("region", { name: "Earlier in this conversation" });
    expect(earlier).toHaveTextContent("How long can guests stay?");
    expect(earlier).toHaveTextContent("Three weeks at most."); // shown as prose, without the marks
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("And pets?");
    expect(screen.getByRole("button", { name: "Passage 3, from File 3" })).toBeInTheDocument();
  });

  it("starts a fresh conversation for a new question", async () => {
    function Again() {
      const { ask, thread } = useAsk();
      return <><button onClick={() => ask("Something else entirely?")}>new</button><span data-testid="turns">{thread.length}</span><AskPage /></>;
    }
    render(<AskProvider><Start /><Again /></AskProvider>);
    fireEvent.change((await screen.findAllByLabelText("Ask a follow-up"))[0], { target: { value: "And pets?" } });
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Ask the follow-up" })[0]); });
    await waitFor(() => expect(screen.getByTestId("turns")).toHaveTextContent("1"));

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "new" })); });
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[2].history).toBeUndefined();
    expect(screen.getByTestId("turns")).toHaveTextContent("0");
  });
});
