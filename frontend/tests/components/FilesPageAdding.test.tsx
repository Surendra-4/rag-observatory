import * as React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LibraryPage from "@/app/library/page";
import { ApiError, documentsApi, ingestApi, statusApi, type DocumentSummary, type IngestionResponse, type StatusResponse } from "@/lib/api";
import { AskProvider } from "@/lib/ask/AskContext";

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u", email: "u@example.com", is_admin: false } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/library" }));
// Like the real sheet, what is inside stays mounted while it is closed.
vi.mock("@/components/ui/Sheet", () => ({
  Sheet: ({ open, title, children }: { open: boolean; title: string; children: React.ReactNode }) => (
    <div role="dialog" aria-label={title} hidden={!open}>{children}</div>
  ),
}));

const MB = 1024 * 1024;

function file(name: string, size: number): File {
  const f = new File(["x"], name);
  Object.defineProperty(f, "size", { value: size });
  return f;
}

/** What the server holds; adding a file puts it here, as the real one would. */
let onServer: DocumentSummary[];
const keep = (files: File[]): IngestionResponse => {
  onServer.push(...files.map((f) => ({ doc_id: f.name, document_name: f.name, chunk_count: 3, shared: false })));
  return { successes: files.map((f) => f.name), failures: [], chunks: 3 * files.length, documents_ingested: onServer.length, request_id: "r" };
};

beforeEach(() => {
  onServer = [];
  vi.spyOn(documentsApi, "listDocuments").mockImplementation(async () => ({
    documents: [...onServer], total_documents: onServer.length, total_chunks: 3 * onServer.length, request_id: "r",
  }));
  vi.spyOn(statusApi, "getStatus").mockResolvedValue({ hosted: true, max_upload_bytes: 32 * MB } as StatusResponse);
  vi.spyOn(ingestApi, "ingestFiles").mockImplementation(async (files) => keep(files));
  // The big file's connection drops the first time, and it goes through when tried again.
  vi.spyOn(ingestApi, "uploadInParts")
    .mockImplementation(async (f) => keep([f]))
    .mockRejectedValueOnce(new ApiError({ status: 0, code: "network_error", message: "Network error: Failed to fetch" }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function openPage() {
  await act(async () => { render(<AskProvider><LibraryPage /></AskProvider>); });
}

function chooseAndAdd(where: HTMLElement) {
  fireEvent.drop(within(where).getByRole("button", { name: "Add files" }), {
    dataTransfer: { files: [file("Gas bill.txt", 1024), file("Boiler manual.pdf", 20 * MB)] },
  });
  fireEvent.click(within(where).getByRole("button", { name: "Add to the library" }));
}

describe("a file added before a later one fails", () => {
  it("shows on an empty Files page at once, while the form stays with the error and the file still waiting", async () => {
    await openPage();
    chooseAndAdd(document.body);

    await waitFor(() => expect(screen.getByRole("button", { name: "Open Gas bill" })).toBeInTheDocument());
    expect(screen.getByText(/^1 file, 3 passages\./)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Boiler manual.pdf did not finish uploading.");
    expect(screen.getByRole("status")).toHaveTextContent("Added 1 file.");
    expect(screen.getByRole("button", { name: "Remove Boiler manual.pdf" })).toBeInTheDocument();

    // Once the rest is in, the page is the gallery again, with its own "Add files" button.
    fireEvent.click(screen.getByRole("button", { name: "Add to the library" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Open Boiler manual" })).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Remove Boiler manual.pdf" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Add files" })).not.toHaveAttribute("aria-label");
  });

  it("shows behind the sheet at once, while the sheet keeps the error and the file still waiting", async () => {
    onServer.push({ doc_id: "old", document_name: "Old lease.pdf", chunk_count: 3, shared: false });
    await openPage();
    fireEvent.click(screen.getByRole("button", { name: "Add files" }));
    const sheet = screen.getByRole("dialog", { name: "Add files" });
    chooseAndAdd(sheet);

    await waitFor(() => expect(screen.getByRole("button", { name: "Open Gas bill" })).toBeInTheDocument());
    expect(screen.getByText(/^2 files, 6 passages\./)).toBeInTheDocument();
    expect(within(sheet).getByRole("alert")).toHaveTextContent("Boiler manual.pdf did not finish uploading.");
    expect(within(sheet).getByRole("status")).toHaveTextContent("Added 1 file.");
    expect(within(sheet).getByRole("button", { name: "Remove Boiler manual.pdf" })).toBeInTheDocument();
  });
});
