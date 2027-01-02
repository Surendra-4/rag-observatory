import * as React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import FilesPage from "@/app/files/page";
import { UploadsDock } from "@/components/ingest/UploadsDock";
import { ApiError, documentsApi, ingestApi, statusApi, type DocumentSummary, type IngestionResponse, type StatusResponse } from "@/lib/api";
import { AskProvider } from "@/lib/ask/AskContext";
import { LibraryFollowsUploads, UploadsProvider } from "@/lib/uploads/UploadsContext";

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u", email: "u@example.com", is_admin: false } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/files" }));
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

let ingestFiles: MockInstance<typeof ingestApi.ingestFiles>;
let uploadInParts: MockInstance<typeof ingestApi.uploadInParts>;

beforeEach(() => {
  onServer = [];
  vi.spyOn(documentsApi, "listDocuments").mockImplementation(async () => ({
    documents: [...onServer], total_documents: onServer.length, total_chunks: 3 * onServer.length, request_id: "r",
  }));
  vi.spyOn(statusApi, "getStatus").mockResolvedValue({ hosted: true, max_upload_bytes: 32 * MB } as StatusResponse);
  ingestFiles = vi.spyOn(ingestApi, "ingestFiles").mockImplementation(async (files) => keep(files));
  uploadInParts = vi.spyOn(ingestApi, "uploadInParts").mockImplementation(async (f) => keep([f]));
});

afterEach(() => {
  vi.restoreAllMocks();
});

let people = 0;

async function openPage() {
  const account = `person-${++people}`; // a queue lasts as long as the tab, so each test is someone new
  await act(async () => { render(<UploadsProvider account={account}><AskProvider><LibraryFollowsUploads /><FilesPage /><UploadsDock /></AskProvider></UploadsProvider>); });
}

function chooseAndAdd(where: HTMLElement) {
  fireEvent.drop(within(where).getByRole("button", { name: /^Drop files here/ }), {
    dataTransfer: { files: [file("Gas bill.txt", 1024), file("Boiler manual.pdf", 20 * MB)] },
  });
  fireEvent.click(within(where).getByRole("button", { name: "Add to the library" }));
}

/** The uploads dock, by its title: once there are files, "Delete all files" is a region of the page too. */
const dock = () => within(document.querySelector<HTMLElement>('[aria-labelledby="uploads-dock-title"]')!);

describe("files added from the sheet", () => {
  it("go on after it closes, and each shows in the gallery as it arrives", async () => {
    onServer.push({ doc_id: "old", document_name: "Old lease.pdf", chunk_count: 3, shared: false });
    let finish!: () => void;
    uploadInParts.mockImplementationOnce((f) => new Promise((resolve) => { finish = () => resolve(keep([f])); }));
    await openPage();
    fireEvent.click(screen.getByRole("button", { name: "Add files" }));
    const sheet = screen.getByRole("dialog", { name: "Add files" });
    chooseAndAdd(sheet);
    expect(sheet).not.toBeVisible();

    // The small file is in while the big one is still on its way.
    await waitFor(() => expect(screen.getByRole("link", { name: "Open Gas bill" })).toBeInTheDocument());
    expect(screen.getByText((_, element) => element?.tagName === "P" && /^2 files, 6 passages\./.test(element.textContent ?? ""))).toBeInTheDocument();
    expect(dock().getByRole("heading")).toHaveTextContent("Adding files");

    await act(async () => finish());
    await waitFor(() => expect(screen.getByRole("link", { name: "Open Boiler manual" })).toBeInTheDocument());
    expect(dock().getByText("Added 2 files, 6 passages.")).toBeInTheDocument();
  });
});

describe("a file that failed", () => {
  it("can be tried again from the dock without adding the others twice", async () => {
    uploadInParts.mockRejectedValueOnce(new ApiError({ status: 0, code: "network_error", message: "Network error: Failed to fetch" }));
    await openPage();
    chooseAndAdd(document.body);

    await waitFor(() => expect(dock().getByText("Boiler manual.pdf did not finish uploading. Check your connection, then try again.")).toBeInTheDocument());
    expect(screen.getByRole("link", { name: "Open Gas bill" })).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.tagName === "P" && /^1 file, 3 passages\./.test(element.textContent ?? ""))).toBeInTheDocument();

    fireEvent.click(dock().getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByRole("link", { name: "Open Boiler manual" })).toBeInTheDocument());
    expect(dock().getByText("Added 2 files, 6 passages.")).toBeInTheDocument();
    expect(ingestFiles).toHaveBeenCalledTimes(1);
    expect(uploadInParts).toHaveBeenCalledTimes(2);
    expect(onServer.map((d) => d.document_name)).toEqual(["Gas bill.txt", "Boiler manual.pdf"]);
  });
});

it("on an empty Files page, gives the form's place to the gallery once the first file is in", async () => {
  uploadInParts.mockReturnValueOnce(new Promise(() => {}));
  await openPage();
  chooseAndAdd(document.body);

  await waitFor(() => expect(screen.getByRole("link", { name: "Open Gas bill" })).toBeInTheDocument());
  // The form is gone from the page and its "Add files" button is back in the header; the dock carries on.
  expect(screen.getByRole("button", { name: "Add files" })).not.toHaveAttribute("aria-label");
  expect(dock().getByRole("progressbar", { name: "Sending Boiler manual.pdf" })).toBeInTheDocument();
});
