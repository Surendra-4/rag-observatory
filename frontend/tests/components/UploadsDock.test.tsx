import * as React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { IngestForm } from "@/components/ingest/IngestForm";
import { UploadsDock } from "@/components/ingest/UploadsDock";
import { ApiError, documentsApi, ingestApi, statusApi, type IngestionResponse, type StatusResponse } from "@/lib/api";
import type { IngestJob } from "@/lib/api/ingest";
import { AskProvider } from "@/lib/ask/AskContext";
import { LibraryFollowsUploads, UploadsProvider } from "@/lib/uploads/UploadsContext";
import { seenKey, uploadsFor } from "@/lib/uploads/manager";

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u", email: "u@example.com", is_admin: false } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/ask" }));

const MB = 1024 * 1024;
// A job is asked about once a second; give each wait room for a poll or two.
const POLLED = { timeout: 3000 };

function file(name: string, size: number): File {
  const f = new File(["x"], name);
  Object.defineProperty(f, "size", { value: size });
  return f;
}

const added = (successes: string[], chunks = 3 * successes.length): IngestionResponse => ({
  successes, failures: [], chunks, documents_ingested: successes.length, request_id: "r",
});

function job(over: Partial<IngestJob>): IngestJob {
  return { job_id: "job_1", status: "running", message: "", files: [], result: null, error: null, created_at: 1, finished_at: null, ...over };
}

let getStatus: MockInstance<typeof statusApi.getStatus>;
let listJobs: MockInstance<typeof ingestApi.listIngestJobs>;
let getJob: MockInstance<typeof ingestApi.getIngestJob>;
let listDocuments: MockInstance<typeof documentsApi.listDocuments>;
// A person's queue lasts as long as the tab, so each test is someone new.
let people = 0;
let account: string;
let SEEN_KEY: string;

beforeEach(() => {
  account = `person-${++people}`;
  SEEN_KEY = seenKey(account);
  window.localStorage.clear();
  getStatus = vi.spyOn(statusApi, "getStatus").mockResolvedValue({ hosted: false, max_upload_bytes: 100 * MB } as StatusResponse);
  listJobs = vi.spyOn(ingestApi, "listIngestJobs").mockResolvedValue({ jobs: [], request_id: "r" });
  getJob = vi.spyOn(ingestApi, "getIngestJob");
  listDocuments = vi.spyOn(documentsApi, "listDocuments").mockResolvedValue({ documents: [], total_documents: 0, total_chunks: 0, request_id: "r" });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function openApp() {
  await act(async () => {
    render(
      <UploadsProvider account={account}>
        <AskProvider><LibraryFollowsUploads /><main id="main" tabIndex={-1}><IngestForm /></main><UploadsDock /></AskProvider>
      </UploadsProvider>,
    );
  });
}

function addFiles(...files: File[]) {
  fireEvent.drop(screen.getByRole("button", { name: "Add files" }), { dataTransfer: { files } });
  fireEvent.click(screen.getByRole("button", { name: "Add to the library" }));
}

/** Whether leaving the page now would ask first. */
function leavingAsks(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

const dock = () => within(screen.getByRole("region"));

describe("on a server that runs jobs", () => {
  it("asks for the files to be added in the background and follows the job to its end", async () => {
    const ingestFiles = vi.spyOn(ingestApi, "ingestFiles").mockResolvedValue({
      job: job({ status: "pending", files: ["Lease.pdf", "Inventory.pdf"] }), request_id: "r-start",
    });
    getJob
      .mockResolvedValueOnce({ job: job({ message: "Waiting to start" }), request_id: "r" })
      .mockResolvedValueOnce({ job: job({ message: "Reading 2 files" }), request_id: "r" })
      .mockResolvedValue({ job: job({ status: "succeeded", message: "Done", result: added(["Lease.pdf", "Inventory.pdf"], 412) }), request_id: "r" });
    await openApp();
    const files = [file("Lease.pdf", 2 * MB), file("Inventory.pdf", 1 * MB)];
    addFiles(...files);

    expect(await screen.findByRole("progressbar", { name: "Waiting to start" })).toBeInTheDocument();
    expect(ingestFiles).toHaveBeenCalledWith(files, false, false, expect.objectContaining({ background: true }));
    expect(await screen.findByRole("progressbar", { name: "Waiting to start" }, POLLED)).toBeInTheDocument();
    expect(await screen.findByRole("progressbar", { name: "Reading 2 files" }, POLLED)).toBeInTheDocument();
    const reads = listDocuments.mock.calls.length;
    await waitFor(() => expect(dock().getByText("Added 2 files, 412 passages.")).toBeInTheDocument(), POLLED);
    expect(getJob).toHaveBeenCalledWith("job_1", expect.anything());
    expect(listDocuments.mock.calls.length).toBeGreaterThan(reads);
    // Shown here, so it will not be shown again after a reload.
    expect(JSON.parse(window.localStorage.getItem(SEEN_KEY) ?? "[]")).toEqual(["job_1"]);
  });

  it("says why a job failed, with the job as the reference", async () => {
    vi.spyOn(ingestApi, "ingestFiles").mockResolvedValue({ job: job({ files: ["Lease.pdf"] }), request_id: "r" });
    getJob.mockResolvedValue({ job: job({ status: "failed", error: "You can add 12 more passages; this file has 40." }), request_id: "r" });
    await openApp();
    addFiles(file("Lease.pdf", 1024));

    await waitFor(() => expect(dock().getByText("Lease.pdf: You can add 12 more passages; this file has 40.")).toBeInTheDocument(), POLLED);
    expect(dock().getByText("job_1")).toBeInTheDocument();
    expect(dock().getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

describe("leaving the page", () => {
  it("asks only while this tab is still sending, not once the server has taken over", async () => {
    getStatus.mockResolvedValue({ hosted: true, max_upload_bytes: 32 * MB } as StatusResponse);
    let partsSent!: (answer: Awaited<ReturnType<typeof ingestApi.uploadInParts>>) => void;
    vi.spyOn(ingestApi, "uploadInParts").mockImplementation((_f, options) => {
      options?.onProgress?.(1, 3);
      return new Promise((resolve) => { partsSent = resolve; });
    });
    getJob.mockResolvedValue({ job: job({ status: "succeeded", result: added(["Boiler manual.pdf"]) }), request_id: "r" });
    await openApp();
    expect(leavingAsks()).toBe(false);

    addFiles(file("Boiler manual.pdf", 20 * MB));
    await screen.findByRole("progressbar", { name: "Sending Boiler manual.pdf, part 2 of 3" });
    expect(leavingAsks()).toBe(true);

    // Every part is in, and the server answers with a job that adds the file.
    await act(async () => partsSent({ job: job({ files: ["Boiler manual.pdf"] }), request_id: "r" }));
    expect(screen.getByRole("progressbar", { name: "Reading Boiler manual.pdf" })).toBeInTheDocument();
    expect(leavingAsks()).toBe(false);

    await waitFor(() => expect(dock().getByText("Added 1 file, 3 passages.")).toBeInTheDocument(), POLLED);
    expect(leavingAsks()).toBe(false);
  });

  it("asks while the server reads a file in the request, as the hosted site does", async () => {
    getStatus.mockResolvedValue({ hosted: true, max_upload_bytes: 32 * MB } as StatusResponse);
    vi.spyOn(ingestApi, "uploadInParts").mockImplementation((_f, options) => {
      options?.onProgress?.(3, 3);
      return new Promise(() => {});
    });
    await openApp();
    addFiles(file("Boiler manual.pdf", 20 * MB));

    await screen.findByRole("progressbar", { name: "Reading Boiler manual.pdf" });
    expect(leavingAsks()).toBe(true);
  });
});

describe("after a reload", () => {
  it("shows a job still running, follows it to its end, and leaves out outcomes already shown", async () => {
    window.localStorage.setItem(SEEN_KEY, JSON.stringify(["job_seen", "job_forgotten"]));
    listJobs.mockResolvedValue({
      jobs: [
        job({ job_id: "job_1", message: "Reading 2 files", files: ["Lease.pdf", "Inventory.pdf"], created_at: 3 }),
        job({ job_id: "job_seen", status: "succeeded", files: ["Old notes.txt"], result: added(["Old notes.txt"]), created_at: 2, finished_at: 2 }),
      ],
      request_id: "r",
    });
    getJob.mockResolvedValue({ job: job({ status: "succeeded", message: "Done", result: added(["Lease.pdf", "Inventory.pdf"], 5) }), request_id: "r" });
    await openApp();

    expect(dock().getByText("Lease.pdf")).toBeInTheDocument();
    expect(dock().getByText(/and 1 more file/)).toBeInTheDocument();
    expect(dock().getByRole("progressbar", { name: "Reading 2 files" })).toBeInTheDocument();
    expect(dock().queryByText("Old notes.txt")).toBeNull();
    expect(leavingAsks()).toBe(false);

    await waitFor(() => expect(dock().getByText("Added 2 files, 5 passages.")).toBeInTheDocument(), POLLED);
    // A job the server no longer lists need not be remembered.
    expect(JSON.parse(window.localStorage.getItem(SEEN_KEY) ?? "[]")).toEqual(["job_seen", "job_1"]);
  });

  it("shows how a job ended while the page was closed, once, without offering to send files it no longer has", async () => {
    listJobs.mockResolvedValue({
      jobs: [job({ job_id: "job_2", status: "failed", files: ["Lease.pdf"], error: "The library is full.", finished_at: 2 })],
      request_id: "r",
    });
    await openApp();

    await waitFor(() => expect(dock().getByText("Lease.pdf: The library is full.")).toBeInTheDocument());
    expect(dock().queryByRole("button", { name: "Try again" })).toBeNull();
    expect(getJob).not.toHaveBeenCalled();
  });

  it("asks nothing of the hosted site, which runs no jobs", async () => {
    getStatus.mockResolvedValue({ hosted: true } as StatusResponse);
    await openApp();
    expect(listJobs).not.toHaveBeenCalled();
    expect(screen.queryByRole("region")).toBeNull();
  });
});

describe("what a screen reader hears", () => {
  const heard = () => Array.from(screen.getByRole("log").querySelectorAll("p"), (p) => p.textContent);

  it("hears each start, end and failure once, and which batch it was", async () => {
    let sent = 0;
    vi.spyOn(ingestApi, "ingestFiles").mockImplementation(async (files) => {
      if (++sent === 3) throw new ApiError({ status: 0, code: "network_error", message: "Network error: Failed to fetch" });
      return added(files.map((f) => f.name));
    });
    await openApp();
    for (const name of ["One.txt", "Two.txt", "Three.txt"]) addFiles(file(name, 1024));

    await waitFor(() => expect([...heard()].sort()).toEqual([
      "Adding One.txt.", "Adding Three.txt.", "Adding Two.txt.",
      "One.txt: Added 1 file, 3 passages.",
      "Three.txt did not finish uploading. Check your connection, then try again.",
      "Two.txt: Added 1 file, 3 passages.",
    ]));

    fireEvent.click(dock().getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(heard()).toContain("Three.txt: Added 1 file, 3 passages."));
    expect(heard().filter((line) => line === "Adding Three.txt.")).toHaveLength(2); // it started again
  });
});

describe("focus", () => {
  async function twoAdded() {
    vi.spyOn(ingestApi, "ingestFiles").mockImplementation(async (files) => added(files.map((f) => f.name)));
    await openApp();
    addFiles(file("One.txt", 1024));
    addFiles(file("Two.txt", 1024));
    await waitFor(() => expect(dock().getAllByText("Added 1 file, 3 passages.")).toHaveLength(2));
  }

  it("stays in the dock while batches remain, and goes to the page when the last is dismissed", async () => {
    await twoAdded();
    fireEvent.click(dock().getByRole("button", { name: "Dismiss One.txt" }));
    expect(dock().getByRole("button", { name: "Hide" })).toHaveFocus();

    dock().getByRole("button", { name: "Dismiss Two.txt" }).focus();
    fireEvent.click(dock().getByRole("button", { name: "Dismiss Two.txt" }));
    expect(screen.queryByRole("region")).toBeNull();
    expect(document.getElementById("main")).toHaveFocus();
  });

  it("goes to the page when the dock clears itself with the focus in it", async () => {
    await twoAdded();
    dock().getByRole("button", { name: "Hide" }).focus();
    const queue = uploadsFor(account);
    act(() => { for (const b of queue.getSnapshot()) queue.dismiss(b.id); });
    expect(document.getElementById("main")).toHaveFocus();
  });
});
