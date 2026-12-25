import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AskPage } from "@/components/ask/AskPage";
import { askApi, documentsApi, type AskRequest, type AskSseEvent } from "@/lib/api";
import { AskProvider } from "@/lib/ask/AskContext";
import { forgetConversations, keepOpenHere, newId, newTurn, readConversations, saveTurn } from "@/lib/ask/conversations";
import { PENDING_QUESTION, keepForLater } from "@/lib/ask/pendingQuestion";
import { UploadsProvider } from "@/lib/uploads/UploadsContext";
import { AccountServer, signInAs } from "../setup/accountServer";
import { setWindow } from "../setup/window";

const auth = vi.hoisted(() => ({ user: { id: "ann", is_admin: false } }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/ask" }));

const MINE = "How long is my lease?";
const asked: string[] = [];
let files: string[];

beforeAll(() => setWindow(1440));
beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  forgetConversations("ann");
  files = ["Lease.pdf"];
  asked.length = 0;
  comeInAs("ann");
  new AccountServer();
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in tests"));
  vi.spyOn(documentsApi, "listDocuments").mockImplementation(async () => ({
    documents: files.map((name) => ({ doc_id: name, document_name: name, chunk_count: 1 })), total_documents: files.length, total_chunks: files.length, request_id: "r",
  }));
  vi.spyOn(askApi, "streamAsk").mockImplementation(async function* (request: AskRequest): AsyncGenerator<AskSseEvent> {
    asked.push(request.query);
    yield { type: "sources", request_id: "r", search_query: request.query, sources: [] };
    yield { type: "token", token: "A year." };
    yield { type: "done", request_id: "r", answer: "A year.", metrics: { retrieval_time_ms: 1, generation_time_ms: 1, total_time_ms: 2, num_context_docs: 0 } };
  });
});
afterEach(() => vi.restoreAllMocks());

function comeInAs(id: string) {
  auth.user = { id, is_admin: false };
  signInAs(id);
}
const open = () => act(async () => { render(<UploadsProvider account={auth.user.id}><AskProvider><AskPage /></AskProvider></UploadsProvider>); });
const reload = async () => { cleanup(); await open(); };
const field = () => screen.getByRole("textbox", { name: "Question" });
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
const type = (value: string) => fireEvent.change(field(), { target: { value } });

describe("a question from the home page", () => {
  beforeEach(() => { keepForLater(MINE); });

  it("stands in the box once its asker is in, and still does after a reload", async () => {
    await open();
    expect(field()).toHaveValue(MINE);
    await reload();
    expect(field()).toHaveValue(MINE);
    await reload();
    expect(field()).toHaveValue(MINE);
    expect(asked).toEqual([]);
  });

  it("is asked with one press, and is then no longer kept", async () => {
    await open();
    await reload();
    await press("Ask");
    expect(asked).toEqual([MINE]);
    expect(window.sessionStorage.getItem(PENDING_QUESTION)).toBeNull();
    await press("New question");
    expect(field()).toHaveValue("");
    await reload();
    expect(field()).toHaveValue("");
  });

  it("comes back as they changed it, and not once they emptied the box", async () => {
    await open();
    type(`${MINE} And the notice?`);
    await reload();
    expect(field()).toHaveValue(`${MINE} And the notice?`);
    type("");
    await reload();
    expect(field()).toHaveValue("");
    expect(window.sessionStorage.getItem(PENDING_QUESTION)).toBeNull();
  });

  it("goes with a press on “New question” at the start, and what is typed after that is not kept", async () => {
    await open();
    await press("New question");
    expect(field()).toHaveValue("");
    type("Something else");
    await reload();
    expect(field()).toHaveValue("");
  });

  it("comes before the conversation this tab had open, and waits while another one is read", async () => {
    const turn = { ...newTurn("When is rent due?", "answer"), answer: "On the first.", state: "done" as const };
    const id = newId();
    saveTurn("ann", { id, at: 1, lookIn: null, turns: [turn] }, turn);
    keepOpenHere("ann", id);
    await open();
    expect(field()).toHaveValue(MINE);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^When is rent due\?/ })); });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("When is rent due?");
    await reload(); // which brings back what was being read
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("When is rent due?");
    await press("New question");
    expect(field()).toHaveValue(MINE);
    expect(readConversations("ann")).toHaveLength(1);
  });

  it("is in sight where there is no file to ask yet, and in the box once there is one", async () => {
    files = [];
    await open();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Add your first file.");
    expect(screen.getByText(/^Your question waits until then:/)).toHaveTextContent(MINE);
    files = ["Lease.pdf"];
    await reload();
    expect(field()).toHaveValue(MINE);
  });

  it("goes when they sign out, and is never shown to someone else who signs in here", async () => {
    await open();
    cleanup(); // their session ran out: it waits for them, and only for them
    comeInAs("bob");
    await open();
    expect(field()).toHaveValue("");
    cleanup();
    comeInAs("ann");
    await open();
    expect(field()).toHaveValue(MINE);
    await act(async () => { forgetConversations("ann"); }); // what every way of signing out does
    expect(window.sessionStorage.getItem(PENDING_QUESTION)).toBeNull();
  });
});
