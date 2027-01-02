import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { IngestForm } from "@/components/ingest/IngestForm";
import { UploadsDock } from "@/components/ingest/UploadsDock";
import { ApiError, documentsApi, ingestApi, statusApi, type IngestionResponse, type StatusResponse } from "@/lib/api";
import type { IngestJob } from "@/lib/api/ingest";
import { AskProvider } from "@/lib/ask/AskContext";
import { LibraryFollowsUploads, UploadsProvider } from "@/lib/uploads/UploadsContext";
import { AGAIN_MS, seenKey, uploadsFor } from "@/lib/uploads/manager";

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

/** Choosing them adds them: this is a member, who has nothing to decide first. */
function addFiles(...files: File[]) {
  fireEvent.drop(screen.getByRole("button", { name: /^Drop files here/ }), { dataTransfer: { files } });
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

describe("a file that was not added, among others that were", () => {
  const room = "There is not enough room for this file. Add a smaller part of it, or delete a file first.";

  it("is named with its own reason, and is not offered to be tried again", async () => {
    vi.spyOn(ingestApi, "ingestFiles").mockResolvedValue({ ...added(["Small 1.txt", "Small 2.txt"], 2), failures: [{ path: "Long book.txt", reason: room }] });
    await openApp();
    addFiles(file("Small 1.txt", 60), file("Long book.txt", 644_724), file("Small 2.txt", 60));

    await waitFor(() => expect(screen.getByRole("heading", { name: "Not everything was added" })).toBeInTheDocument());
    expect(dock().getByText("Added 2 files, 2 passages.")).toBeInTheDocument();
    expect(dock().getByText(/wasn’t added\./)).toHaveTextContent(`Long book.txt wasn’t added.${room}`);
    expect(dock().queryByRole("button", { name: "Try again" })).toBeNull();
    await waitFor(() => expect(screen.getByRole("log")).toHaveTextContent("Small 1.txt and 2 more files: Added 2 files, 2 passages. 1 file wasn’t added."));
  });

  it("keeps none behind it from going when it is refused for its size", async () => {
    getStatus.mockResolvedValue({ hosted: true, max_upload_bytes: 100 * MB } as StatusResponse);
    vi.spyOn(ingestApi, "uploadInParts").mockRejectedValue(new ApiError({ status: 413, message: "Big.pdf is 6 MB. This server takes files up to 5 MB." }));
    const ingestFiles = vi.spyOn(ingestApi, "ingestFiles").mockResolvedValue(added(["Small 1.txt"], 1));
    await openApp();
    addFiles(file("Big.pdf", 6 * MB), file("Small 1.txt", 60));

    await waitFor(() => expect(dock().getByText("Added 1 file, 1 passage.")).toBeInTheDocument());
    expect(dock().getByText(/wasn’t added\./)).toHaveTextContent("Big.pdf wasn’t added.Big.pdf is 6 MB. This server takes files up to 5 MB.");
    expect(dock().queryByRole("button", { name: "Try again" })).toBeNull();
    expect(ingestFiles).toHaveBeenCalledTimes(1);
  });
});

describe("a file whose text is in the library already", () => {
  const copy = (path: string) => ({ path, doc_id: "doc_7", document_name: "Tides.txt" });

  it("is one message, with the file that holds it", async () => {
    vi.spyOn(ingestApi, "ingestFiles").mockResolvedValue({ ...added(["Copy.txt"], 0), already_here: [copy("Copy.txt")] });
    await openApp();
    addFiles(file("Copy.txt", 60));

    await waitFor(() => expect(screen.getByRole("heading", { name: "Nothing new to add" })).toBeInTheDocument());
    expect(dock().getByText(/in the library already/)).toHaveTextContent("Its text is in the library already, as Tides.txt.");
    expect(dock().getByRole("link", { name: "Tides.txt" })).toHaveAttribute("href", "/files/doc_7");
    expect(dock().queryByText(/Added|No new text/)).toBeNull();
    await waitFor(() => expect(screen.getByRole("log")).toHaveTextContent("Copy.txt: The text of 1 file is in the library already."));
  });

  it("is named where others were added with it", async () => {
    vi.spyOn(ingestApi, "ingestFiles").mockResolvedValue({ ...added(["New.txt", "Copy.txt", "Tides.txt"], 1), already_here: [copy("Copy.txt"), copy("Tides.txt")] });
    await openApp();
    addFiles(file("New.txt", 60), file("Copy.txt", 60), file("Tides.txt", 60));

    await waitFor(() => expect(screen.getByRole("heading", { name: "Files added" })).toBeInTheDocument());
    expect(dock().getByText("Added 1 file, 1 passage.")).toBeInTheDocument();
    expect(dock().getAllByText(/in the library already/).map((line) => line.textContent)).toEqual([
      "Copy.txt: its text is in the library already, as Tides.txt.", "Tides.txt is in the library already.",
    ]);
  });
});

describe("a file that could not be read whole", () => {
  const result: IngestionResponse = { ...added(["Lease.pdf"], 40), incomplete: [{ path: "/tmp/up_1/Lease.pdf", reason: "Pages 2, 3 of 9 could not be read, so they are missing." }] };

  it("is named with what is missing, on the screen and to a screen reader, and does not pass for one that went in", async () => {
    vi.spyOn(ingestApi, "ingestFiles").mockResolvedValue(result);
    await openApp();
    addFiles(file("Lease.pdf", 1024));

    await waitFor(() => expect(screen.getByRole("heading", { name: "Not everything was added" })).toBeInTheDocument());
    expect(dock().getByText("Added 1 file, 40 passages.")).toBeInTheDocument();
    expect(dock().getByText(/was added, but not whole\./)).toHaveTextContent("Lease.pdf was added, but not whole.Pages 2, 3 of 9 could not be read, so they are missing.");
    await waitFor(() => expect(screen.getByRole("log")).toHaveTextContent("Lease.pdf: Added 1 file, 40 passages. 1 file was added, but not whole."));
  });

  it("is named too when the files after it did not get here", async () => {
    getStatus.mockResolvedValue({ hosted: true, max_upload_bytes: 100 * MB } as StatusResponse);
    vi.spyOn(ingestApi, "ingestFiles").mockResolvedValue(result);
    vi.spyOn(ingestApi, "uploadInParts").mockRejectedValue(new ApiError({ status: 500, message: "Something went wrong." }));
    await openApp();
    addFiles(file("Lease.pdf", 1024), file("Big.pdf", 6 * MB));

    await waitFor(() => expect(dock().getByText(/Something went wrong\./)).toBeInTheDocument());
    expect(dock().getByText(/was added, but not whole\./)).toBeInTheDocument();
  });
});

describe("a library that was emptied first and is not all gone", () => {
  const LEFT = "The old library was replaced. 2 places on the server could not be cleaned and may still hold its text. The server’s log says which.";
  const result: IngestionResponse = { ...added(["Lease.pdf"], 40), not_cleaned: 2 };

  it("is said to be so, on the screen and to a screen reader, though every file was added", async () => {
    vi.spyOn(ingestApi, "ingestFiles").mockResolvedValue(result);
    await openApp();
    addFiles(file("Lease.pdf", 1024));

    await waitFor(() => expect(screen.getByRole("heading", { name: "Files added, with a problem" })).toBeInTheDocument());
    expect(dock().getByText("Added 1 file, 40 passages.")).toBeInTheDocument();
    expect(dock().getByText(LEFT)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("log")).toHaveTextContent(`Lease.pdf: Added 1 file, 40 passages. ${LEFT}`));
  });

  it("is said to be so when the files after that did not get here", async () => {
    getStatus.mockResolvedValue({ hosted: true, max_upload_bytes: 100 * MB } as StatusResponse);
    vi.spyOn(ingestApi, "ingestFiles").mockResolvedValue(result);
    vi.spyOn(ingestApi, "uploadInParts").mockRejectedValue(new ApiError({ status: 500, message: "Something went wrong." }));
    await openApp();
    addFiles(file("Lease.pdf", 1024), file("Big.pdf", 6 * MB));

    await waitFor(() => expect(screen.getByRole("heading", { name: "Not everything was added" })).toBeInTheDocument());
    expect(dock().getByText(LEFT)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("log")).toHaveTextContent(`Something went wrong. ${LEFT}`));
  });
});

describe("a file that was in the library before", () => {
  const again = (): IngestionResponse => ({ ...added(["Lease.pdf"], 119), chunks_replaced: 59 });
  const OLDER = "They take the place of 59 older ones, because the file is now cut differently.";

  it("says what its new passages take the place of, on the screen and to a screen reader", async () => {
    vi.spyOn(ingestApi, "ingestFiles").mockResolvedValue(again());
    await openApp();
    addFiles(file("Lease.pdf", 1024));

    await waitFor(() => expect(dock().getByText(`Added 1 file, 119 passages. ${OLDER}`)).toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("log")).toHaveTextContent(`Lease.pdf: Added 1 file, 119 passages. ${OLDER}`));
  });

  it("gives no reason after a reload, when they may have gone because the library was emptied", async () => {
    listJobs.mockResolvedValue({ jobs: [job({ status: "succeeded", files: ["Lease.pdf"], result: again(), finished_at: 2 })], request_id: "r" });
    await openApp();

    await waitFor(() => expect(dock().getByText("Added 1 file, 119 passages.")).toBeInTheDocument());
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

  it("shows a job still running although the server did not answer at first", async () => {
    getStatus.mockRejectedValue(new ApiError({ status: 0, code: "network_error", message: "No connection." }));
    listJobs.mockResolvedValue({ jobs: [job({ message: "Reading 1 file", files: ["Lease.pdf"] })], request_id: "r" });
    getJob.mockResolvedValue({ job: job({ message: "Reading 1 file", files: ["Lease.pdf"] }), request_id: "r" });
    vi.useFakeTimers();
    try {
      await openApp();
      expect(listJobs).not.toHaveBeenCalled();
      getStatus.mockResolvedValue({ hosted: false } as StatusResponse);
      await act(async () => { await vi.advanceTimersByTimeAsync(AGAIN_MS[0]); });
      expect(dock().getByText("Lease.pdf")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says once that an outcome may come up again, where the browser stores nothing, and only there", async () => {
    const LINE = "This browser stores nothing for this site, so this may show again after a reload.";
    const jobs = [1, 2].map((n) => job({ job_id: `job_${n}`, status: "failed", files: [`${n}.pdf`], error: "The library is full.", finished_at: 2 }));
    listJobs.mockResolvedValue({ jobs, request_id: "r" });
    await openApp();
    await waitFor(() => expect(dock().getAllByRole("button", { name: /^Dismiss/ })).toHaveLength(2));
    expect(screen.queryByText(LINE)).toBeNull();
    cleanup();

    account = `${account}-private`;
    vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new DOMException("Denied", "QuotaExceededError"); });
    await openApp();
    await waitFor(() => expect(dock().getAllByText(LINE)).toHaveLength(1));
    expect(dock().getAllByRole("button", { name: /^Dismiss/ })).toHaveLength(2);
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
