import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { GET } from "@/app/example/sample.txt/route";
import FilesPage from "@/app/files/page";
import { AskPage } from "@/components/ask/AskPage";
import { UploadsDock } from "@/components/ingest/UploadsDock";
import { ToastProvider } from "@/components/ui/Toast";
import { askApi, documentsApi, ingestApi, statusApi, type DocumentSummary, type IngestionResponse, type StatusResponse } from "@/lib/api";
import { AskProvider, useAsk } from "@/lib/ask/AskContext";
import { setToken } from "@/lib/auth/token";
import { SAMPLE } from "@/lib/example/sample";
import { LibraryFollowsUploads, UploadsProvider } from "@/lib/uploads/UploadsContext";
import { signInAs } from "../setup/accountServer";
import { json } from "../unit/studyServer";

const who = vi.hoisted(() => ({ id: "" }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: { id: who.id, is_admin: false } }) }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/files" }));

/** What the server holds; adding a file puts it here, as the real one would. */
let onServer: DocumentSummary[];
const keep = (files: File[]): IngestionResponse => {
  onServer.push(...files.map((f) => ({ doc_id: "doc_sample", document_name: f.name, chunk_count: 70 })));
  return { successes: files.map((f) => f.name), failures: [], chunks: 70, documents_ingested: onServer.length, request_id: "r" };
};
let ingestFiles: MockInstance<typeof ingestApi.ingestFiles>;
let people = 0;

beforeEach(() => {
  onServer = [];
  window.localStorage.clear();
  window.sessionStorage.clear();
  who.id = `newcomer-${++people}`; // a queue lasts as long as the tab, so each test is someone new
  signInAs(who.id);
  vi.spyOn(documentsApi, "listDocuments").mockImplementation(async () => ({ documents: [...onServer], total_documents: onServer.length, total_chunks: 70 * onServer.length, request_id: "r" }));
  vi.spyOn(statusApi, "getStatus").mockResolvedValue({ hosted: true, max_upload_bytes: 32 * 1024 * 1024 } as StatusResponse);
  ingestFiles = vi.spyOn(ingestApi, "ingestFiles").mockImplementation(async (files) => keep(files));
  // The site serves the sample itself, as the route says; the rest is the server's.
  vi.stubGlobal("fetch", async (address: string) => (address === SAMPLE.address ? GET() : json({ conversations: [], saved: {}, deleted: [], dropped: [], unreadable: false, more: false, jobs: [], request_id: "r" })));
});
afterEach(() => {
  setToken(null);
  router.push.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

let ctx: ReturnType<typeof useAsk>;
function Handles() {
  ctx = useAsk();
  return null;
}
const open = (page: React.ReactNode) => act(async () => {
  render(<ToastProvider><UploadsProvider account={who.id}><AskProvider><LibraryFollowsUploads /><Handles />{page}<UploadsDock /></AskProvider></UploadsProvider></ToastProvider>);
});
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const dock = () => within(document.querySelector<HTMLElement>('[aria-labelledby="uploads-dock-title"]')!);
const heading = () => screen.getByRole("heading", { level: 1 });

describe("with no file at hand", () => {
  it("has the example's report to serve, with words in it for each of the sample's questions", async () => {
    const text = await (await GET()).text();
    expect(text.startsWith("APOLLO 11 MISSION REPORT")).toBe(true);
    expect([/sleep/i, /dust/i, /Armstrong/].map((words) => words.test(text))).toEqual([true, true, true]);
  });

  it("adds the sample to one's own library with one press on Files, and the way on is then to ask about it", async () => {
    await open(<FilesPage />);
    fireEvent.click(button("Add a sample file"));
    await waitFor(() => expect(ingestFiles).toHaveBeenCalled());
    const [[sent]] = ingestFiles.mock.calls;
    expect(sent.map((file) => file.name)).toEqual([SAMPLE.name]);
    expect(sent[0].size).toBeGreaterThan(30_000);

    await waitFor(() => expect(dock().getByRole("button", { name: "Ask about this file" })).toBeInTheDocument());
    // The same press at the top of the page, where it is the main button, and nothing offers the sample a second time.
    expect(screen.getAllByRole("button", { name: "Ask about this file" })).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Add a sample file" })).toBeNull();

    fireEvent.click(dock().getByRole("button", { name: "Ask about this file" }));
    expect(router.push).toHaveBeenCalledWith("/ask");
    expect(ctx.lookIn).toBe("doc_sample");
    expect(document.querySelector('[aria-labelledby="uploads-dock-title"]')).toBeNull(); // done, and out of the way
  });

  it("offers it on Ask without leaving the app, says that it is coming, and then has questions that it answers", async () => {
    let finish!: () => void;
    ingestFiles.mockImplementationOnce((files) => new Promise((resolve) => { finish = () => resolve(keep(files)); }));
    const streamAsk = vi.spyOn(askApi, "streamAsk").mockImplementation(async function* () { yield* []; });
    await open(<main id="main" tabIndex={-1}><AskPage /></main>);
    expect(heading()).toHaveTextContent("Add your first file.");
    expect(screen.queryAllByRole("link").filter((link) => link.getAttribute("href")?.startsWith("/#"))).toEqual([]);

    fireEvent.click(button("Add a sample file"));
    await waitFor(() => expect(heading()).toHaveTextContent("Your file is being added."));
    await act(async () => finish());
    await waitFor(() => expect(heading()).toHaveTextContent("What would you like to know?"));

    const offered = within(screen.getByRole("region", { name: "Try a question about the sample" })).getAllByRole("button");
    expect(offered.map((one) => one.textContent)).toEqual([...SAMPLE.questions]);
    await act(async () => { fireEvent.click(offered[0]); });
    expect(streamAsk.mock.calls[0][0]).toMatchObject({ query: SAMPLE.questions[0] });
  });

  it("offers the sample no more once it is among the files", async () => {
    onServer.push({ doc_id: "doc_sample", document_name: SAMPLE.name, chunk_count: 70 });
    await open(<FilesPage />);
    expect(screen.queryByRole("button", { name: "Add a sample file" })).toBeNull();
  });
});
