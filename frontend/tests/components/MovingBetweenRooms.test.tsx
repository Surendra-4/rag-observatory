import * as React from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { usePathname } from "next/navigation";
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from "vitest";
import { AppFrame } from "@/components/layout/AppFrame";
import { askApi, documentsApi, ingestApi, statusApi, type IngestionResponse, type StatusResponse } from "@/lib/api";
import { useAsk } from "@/lib/ask/AskContext";
import { useUploads } from "@/lib/uploads/UploadsContext";
import { AccountServer, signInAs } from "../setup/accountServer";

// What is under way belongs to the frame, not to the page that started it: an
// answer being written and a file on its way go on while the person looks at
// other rooms.

/** Where the person is. The frame stays and the page inside it changes, as Next does it. */
const nav = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    path: "/ask",
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    go(path: string) { nav.path = path; listeners.forEach((listener) => listener()); },
  };
});
const auth = vi.hoisted(() => ({ status: "authenticated", ready: true, user: { id: "", email: "ann@example.com", name: "Ann", is_admin: false }, logout: () => {} }));

vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await vi.importActual<typeof React>("react");
  const router = { push: nav.go, replace: nav.go };
  return { useRouter: () => router, usePathname: () => useSyncExternalStore(nav.subscribe, () => nav.path) };
});
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("@/components/layout/StatusBadge", () => ({ StatusBadge: () => null }));

/** The page at each address, down to what this test needs of it. */
function Page() {
  const path = usePathname();
  const { answer, asked } = useAsk();
  const uploads = useUploads();
  return (
    <>
      <h1>{path}</h1>
      {path === "/files" && (
        <button type="button" onClick={() => uploads.add([{ kind: "parts", file: new File(["x"], "Lease.pdf") }], { reset: false, share: false })}>Add Lease.pdf</button>
      )}
      {path === "/ask" && asked && <article aria-label={asked.question}>{answer.answer} ({answer.state})</article>}
    </>
  );
}

const Site = () => <AppFrame><Page key={usePathname()} /></AppFrame>;

let uploadInParts: MockInstance<typeof ingestApi.uploadInParts>;
let streamAsk: MockInstance<typeof askApi.streamAsk>;
/** The upload arrives. */
let arrive: () => void;
/** The chat model writes the rest. */
let writeTheRest: () => void;
/** What was cut off on the way. */
let cutOff: string[];
let people = 0;

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  nav.path = "/ask";
  auth.user = { ...auth.user, id: `ann-${++people}` }; // a person's queue lasts as long as the tab, so each test is someone new
  signInAs(auth.user.id);
  new AccountServer();
  cutOff = [];
  vi.spyOn(statusApi, "getStatus").mockResolvedValue({ hosted: true, max_upload_bytes: 32 * 1024 * 1024 } as StatusResponse);
  vi.spyOn(documentsApi, "listDocuments").mockResolvedValue({ documents: [], total_documents: 0, total_chunks: 0, request_id: "r" });
  uploadInParts = vi.spyOn(ingestApi, "uploadInParts").mockImplementation((file, options) => new Promise((resolve, reject) => {
    const added: IngestionResponse = { successes: [file.name], failures: [], chunks: 3, documents_ingested: 1, request_id: "r" };
    arrive = () => resolve(added);
    options?.signal?.addEventListener("abort", () => { cutOff.push(file.name); reject(new DOMException("Aborted", "AbortError")); });
  }));
  streamAsk = vi.spyOn(askApi, "streamAsk").mockImplementation(async function* (request, signal) {
    signal?.addEventListener("abort", () => cutOff.push(request.query));
    yield { type: "sources", request_id: "r", search_query: request.query, sources: [] };
    yield { type: "token", token: "For three weeks" };
    await new Promise<void>((resolve) => { writeTheRest = resolve; });
    yield { type: "token", token: " in a row." };
    yield { type: "done", request_id: "r", answer: "For three weeks in a row.", metrics: { retrieval_time_ms: 1, generation_time_ms: 1, total_time_ms: 2, num_context_docs: 0 } };
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Follow one of the frame's own links. */
async function follow(name: string) {
  const link = screen.getByRole("link", { name });
  await act(async () => nav.go(link.getAttribute("href")!));
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(link.getAttribute("href")!);
}

async function visit(path: string) {
  await act(async () => nav.go(path));
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(path);
}

const dock = () => within(screen.getByRole("region"));
const answer = () => screen.getByRole("article", { name: "How long can guests stay?" });

it("an answer being written and a file on its way go on through every room", async () => {
  await act(async () => { render(<Site />); });

  await follow("Files");
  fireEvent.click(screen.getByRole("button", { name: "Add Lease.pdf" }));
  expect(await dock().findByRole("progressbar", { name: "Sending Lease.pdf" })).toBeInTheDocument();

  // Asked from the header of another room: it opens Ask, and the answer starts.
  fireEvent.click(screen.getByRole("button", { name: "Ask your files" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Question" }), { target: { value: "How long can guests stay?" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Ask" })); });
  expect(answer()).toHaveTextContent("For three weeks (streaming)");

  await follow("Files");
  await visit("/files/doc_1");
  await follow("Indexes");
  await act(async () => writeTheRest()); // while nobody looks at it
  await follow("How it works");
  expect(dock().getByRole("progressbar", { name: "Sending Lease.pdf" })).toBeInTheDocument();
  await act(async () => arrive());
  expect(dock().getByText("Added 1 file, 3 passages.")).toBeInTheDocument();
  await visit("/dashboard");
  await visit("/account");

  await follow("Ask");
  expect(answer()).toHaveTextContent("For three weeks in a row. (done)");
  expect(cutOff).toEqual([]);
  expect(streamAsk).toHaveBeenCalledTimes(1);
  expect(uploadInParts).toHaveBeenCalledTimes(1);
});

it("what is typed in the search bar is still there in the next room", async () => {
  await act(async () => { render(<Site />); });
  await follow("Files");
  const askHere = () => fireEvent.click(screen.getByRole("button", { name: "Ask your files" }));
  askHere();
  fireEvent.change(screen.getByRole("textbox", { name: "Question" }), { target: { value: "Who pays for repairs" } });
  askHere(); // and closes it
  await follow("Indexes");
  askHere();
  expect(screen.getByRole("textbox", { name: "Question" })).toHaveValue("Who pays for repairs");
});
