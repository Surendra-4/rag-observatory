import * as React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { IngestForm } from "@/components/ingest/IngestForm";
import { UploadsDock } from "@/components/ingest/UploadsDock";
import { ApiError, documentsApi, ingestApi, statusApi, type IngestionResponse, type StatusResponse } from "@/lib/api";
import { AskProvider } from "@/lib/ask/AskContext";
import { LibraryFollowsUploads, UploadsProvider } from "@/lib/uploads/UploadsContext";

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u", email: "admin@example.com", is_admin: true } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/files" }));

const MB = 1024 * 1024;

/** A file that says it is `size` bytes without holding them. */
function file(name: string, size: number): File {
  const f = new File(["x"], name);
  Object.defineProperty(f, "size", { value: size });
  return f;
}

const added = (successes: string[]): IngestionResponse => ({
  successes, failures: [], chunks: successes.length * 3, documents_ingested: successes.length, request_id: "r",
});

/** A promise to settle from the test, for a request still on its way. */
function later<T>() {
  let settle!: (value: T) => void;
  let fail!: (error: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => { settle = resolve; fail = reject; });
  return { promise, settle, fail };
}

let getStatus: MockInstance<typeof statusApi.getStatus>;
let ingestFiles: MockInstance<typeof ingestApi.ingestFiles>;
let uploadInParts: MockInstance<typeof ingestApi.uploadInParts>;
let listDocuments: MockInstance<typeof documentsApi.listDocuments>;

beforeEach(() => {
  getStatus = vi.spyOn(statusApi, "getStatus").mockResolvedValue({ hosted: true, max_upload_bytes: 32 * MB, upload_part_bytes: 3 * MB } as StatusResponse);
  ingestFiles = vi.spyOn(ingestApi, "ingestFiles").mockImplementation(async (files) => added(files.map((f) => f.name)));
  uploadInParts = vi.spyOn(ingestApi, "uploadInParts").mockImplementation(async (f) => added([f.name]));
  listDocuments = vi.spyOn(documentsApi, "listDocuments").mockResolvedValue({ documents: [], total_documents: 0, total_chunks: 0, request_id: "r" });
  vi.spyOn(ingestApi, "listIngestJobs").mockResolvedValue({ jobs: [], request_id: "r" });
});

afterEach(() => {
  vi.restoreAllMocks();
});

// Each test is someone new: a person's queue lasts as long as the tab, so it would carry over.
let people = 0;

/** The form where it always is: inside the app's uploads, with the dock beside it. */
function App({ children = <IngestForm /> }: { children?: React.ReactNode }) {
  const [account] = React.useState(() => `person-${++people}`);
  return <UploadsProvider account={account}><AskProvider><LibraryFollowsUploads />{children}<UploadsDock /></AskProvider></UploadsProvider>;
}

async function choose(...files: File[]) {
  // Inside act, so the server's status has arrived before anything is sent.
  await act(async () => { render(<App />); });
  chooseMore(...files);
}

const chooseMore = (...files: File[]) => fireEvent.drop(screen.getByRole("button", { name: /^Drop files here/ }), { dataTransfer: { files } });
const add = () => fireEvent.click(screen.getByRole("button", { name: "Add to the library" }));
const offline = () => new ApiError({ status: 0, code: "network_error", message: "Network error: Failed to fetch" });
const replaceBox = () => screen.getByLabelText(/^Delete every file on this server first/);
const chosen = () => screen.queryAllByRole("button", { name: /^Remove / }).map((b) => b.getAttribute("aria-label"));
const dock = () => within(screen.getByRole("region"));
const dockSays = (text: string) => waitFor(() => expect(dock().getByText(text)).toBeInTheDocument());

describe("adding large files to the hosted site", () => {
  it("sends the small files together and the big one in parts, with the form free at once", async () => {
    const a = file("a.txt", 10 * 1024);
    const big = file("Boiler manual.pdf", 20 * MB);
    const b = file("b.txt", 1 * MB);
    await choose(a, big, b);
    add();
    expect(chosen()).toEqual([]);

    await dockSays("Added 3 files, 9 passages.");
    expect(ingestFiles).toHaveBeenCalledTimes(1);
    expect(ingestFiles).toHaveBeenCalledWith([a, b], false, false, expect.objectContaining({ background: true }));
    expect(uploadInParts).toHaveBeenCalledTimes(1);
    expect(uploadInParts).toHaveBeenCalledWith(big, expect.objectContaining({ reset: false, share: false, background: true }));
    expect(ingestFiles.mock.invocationCallOrder[0]).toBeLessThan(uploadInParts.mock.invocationCallOrder[0]);
    await waitFor(() => expect(screen.getByRole("log")).toHaveTextContent("a.txt and 2 more files: Added 3 files, 9 passages."));
  });

  it.each([
    ["the small files", false],
    ["the big file", true],
  ])("empties the library only with the first request, here %s", async (_, bigFirst) => {
    const small = file("a.txt", 1024);
    const big = file("Boiler manual.pdf", 20 * MB);
    await choose(...(bigFirst ? [big, small] : [small, big]));
    fireEvent.click(replaceBox());
    fireEvent.click(screen.getByLabelText("Share with everyone on this server"));
    fireEvent.click(screen.getByRole("button", { name: "Delete everything and add" }));

    await dockSays("Added 2 files, 6 passages.");
    expect(ingestFiles).toHaveBeenCalledWith([small], !bigFirst, true, expect.objectContaining({ background: true }));
    expect(uploadInParts).toHaveBeenCalledWith(big, expect.objectContaining({ reset: bigFirst, share: true }));
  });

  it("lets the choices go with the files, so the next files start afresh", async () => {
    await choose(file("a.txt", 1024));
    fireEvent.click(replaceBox());
    fireEvent.click(screen.getByLabelText("Share with everyone on this server"));
    fireEvent.click(screen.getByRole("button", { name: "Delete everything and add" }));

    chooseMore(file("b.txt", 1024));
    expect(replaceBox()).not.toBeChecked();
    expect(screen.getByLabelText("Share with everyone on this server")).not.toBeChecked();
    expect(screen.getByText("Only you can search what you add.")).toBeInTheDocument();
  });

  it("shows how far a big file has gone", async () => {
    const sent = later<IngestionResponse>();
    uploadInParts.mockImplementation((_f, options) => {
      options?.onProgress?.(0, 7);
      options?.onProgress?.(2, 7);
      return sent.promise;
    });
    await choose(file("Boiler manual.pdf", 20 * MB));
    add();

    const bar = await screen.findByRole("progressbar", { name: "Sending Boiler manual.pdf, part 3 of 7" });
    expect(bar).toHaveAttribute("aria-valuenow", "29");
    expect(dock().getByRole("heading")).toHaveTextContent("Adding files");
    await act(async () => sent.settle(added(["Boiler manual.pdf"])));
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(dock().getByRole("heading")).toHaveTextContent("Files added");
  });

  it("refuses a file over the server's limit, by name, until it is removed", async () => {
    await choose(file("Boiler manual.pdf", 41 * MB), file("a.txt", 1024));
    expect(screen.getByRole("alert")).toHaveTextContent("Boiler manual.pdf is 41 MB. This site takes files up to 32 MB.");
    expect(screen.getByRole("button", { name: "Add to the library" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Remove Boiler manual.pdf" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Add to the library" })).toBeEnabled();
  });

  it("stops at a failed request, keeps what was added, and tries again only what is left", async () => {
    uploadInParts.mockRejectedValueOnce(new ApiError({ status: 500, message: "Boiler manual.pdf could not be read.", requestId: "req-9" }));
    const a = file("a.txt", 1024);
    const big = file("Boiler manual.pdf", 20 * MB);
    const c = file("c.txt", 2048);
    await choose(a, big, c);
    fireEvent.click(replaceBox());
    fireEvent.click(screen.getByRole("button", { name: "Delete everything and add" }));

    await dockSays("Boiler manual.pdf could not be read.");
    expect(dock().getByText("req-9")).toBeInTheDocument();
    expect(dock().getByText("Added 2 files, 6 passages.")).toBeInTheDocument();
    expect(dock().getByText("1 file not added yet")).toBeInTheDocument();
    expect(dock().getByRole("heading")).toHaveTextContent("Not everything was added");
    expect(ingestFiles).toHaveBeenCalledWith([a, c], true, false, expect.objectContaining({ background: true }));

    fireEvent.click(dock().getByRole("button", { name: "Try again" }));
    await dockSays("Added 3 files, 9 passages.");
    // The library was emptied once already: trying again must not empty it a second time.
    expect(uploadInParts).toHaveBeenLastCalledWith(big, expect.objectContaining({ reset: false }));
    expect(ingestFiles).toHaveBeenCalledTimes(1);
    expect(dock().queryByText("Boiler manual.pdf could not be read.")).toBeNull();
  });

  it("sends files chosen while others are on their way after them, in turn", async () => {
    const sent = later<IngestionResponse>();
    uploadInParts.mockReturnValueOnce(sent.promise);
    await choose(file("Boiler manual.pdf", 20 * MB));
    add();
    chooseMore(file("b.txt", 1024));
    add();

    await dockSays("Waiting to start");
    expect(ingestFiles).not.toHaveBeenCalled();
    await act(async () => sent.settle(added(["Boiler manual.pdf"])));
    await waitFor(() => expect(dock().getAllByText("Added 1 file, 3 passages.")).toHaveLength(2));
    expect(ingestFiles).toHaveBeenCalledTimes(1);
  });
});

describe("a batch on its way", () => {
  it("carries on after the form that chose it is gone, and still says how it ended", async () => {
    const sent = later<IngestionResponse>();
    uploadInParts.mockReturnValueOnce(sent.promise);
    const onAdded = vi.fn();
    function Closable() {
      const [open, setOpen] = React.useState(true);
      return <>{open && <IngestForm onAdded={onAdded} />}<button type="button" onClick={() => setOpen(false)}>Close</button></>;
    }
    await act(async () => { render(<App><Closable /></App>); });
    chooseMore(file("Boiler manual.pdf", 20 * MB));
    add();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("button", { name: /^Drop files here/ })).toBeNull();

    const readBefore = listDocuments.mock.calls.length;
    await act(async () => sent.settle(added(["Boiler manual.pdf"])));
    await dockSays("Added 1 file, 3 passages.");
    expect(onAdded).toHaveBeenCalledTimes(1);
    expect(listDocuments.mock.calls.length).toBeGreaterThan(readBefore);
  });

  it("can be dismissed once it has ended", async () => {
    await choose(file("a.txt", 1024));
    add();
    await dockSays("Added 1 file, 3 passages.");
    fireEvent.click(dock().getByRole("button", { name: "Dismiss a.txt" }));
    expect(screen.queryByRole("region")).toBeNull();
  });
});

describe("adding files to a server of one's own", () => {
  it("sends everything in one request, as before", async () => {
    getStatus.mockResolvedValue({ hosted: false, max_upload_bytes: 100 * MB } as StatusResponse);
    const files = [file("a.txt", 1024), file("Boiler manual.pdf", 20 * MB), file("b.txt", 3 * MB)];
    await choose(...files);
    add();

    await dockSays("Added 3 files, 9 passages.");
    expect(ingestFiles).toHaveBeenCalledTimes(1);
    expect(ingestFiles).toHaveBeenCalledWith(files, false, false, expect.objectContaining({ background: true }));
    expect(uploadInParts).not.toHaveBeenCalled();
  });
});

describe("before the server has said what it is", () => {
  it.each([
    ["could not be asked", () => getStatus.mockRejectedValue(new Error("offline"))],
    ["has not answered yet", () => getStatus.mockReturnValue(new Promise(() => {}))],
  ])("plans as for the hosted site when the server %s", async (_, arrange) => {
    arrange();
    const small = file("a.txt", 1024);
    const big = file("Boiler manual.pdf", 20 * MB);
    await choose(small, big);
    add();

    await dockSays("Added 2 files, 6 passages.");
    expect(ingestFiles).toHaveBeenCalledWith([small], false, false, expect.objectContaining({ background: true }));
    expect(uploadInParts).toHaveBeenCalledWith(big, expect.objectContaining({ reset: false }));
  });
});

describe("a size limit that did not come", () => {
  it("is said once there are files it could be about, and holds after another try", async () => {
    getStatus.mockRejectedValue(new ApiError({ status: 503, code: "http_503", message: "The server is starting." }));
    await choose();
    expect(screen.queryByRole("alert")).toBeNull();
    chooseMore(file("Boiler manual.pdf", 40 * MB));
    expect(screen.getByRole("alert")).toHaveTextContent("The size limit could not be loaded, so a file that is too large is refused only after it was sent");
    expect(screen.getByRole("alert")).toHaveTextContent("The server is starting.");

    getStatus.mockResolvedValue({ hosted: true, max_upload_bytes: 32 * MB } as StatusResponse);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
    expect(screen.getByRole("alert")).toHaveTextContent("Boiler manual.pdf is 40 MB. This site takes files up to 32 MB.");
    expect(screen.getByRole("button", { name: "Add to the library" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Drop files here/ })).toHaveFocus();
  });
});

describe("when sending fails", () => {
  it("names the file and says what to do when the connection drops", async () => {
    uploadInParts.mockRejectedValueOnce(offline());
    await choose(file("a.txt", 1024), file("Boiler manual.pdf", 20 * MB));
    add();

    await dockSays("Boiler manual.pdf did not finish uploading. Check your connection, then try again.");
    expect(dock().queryByText(/Network error/)).toBeNull();
    await waitFor(() => expect(screen.getByRole("log")).toHaveTextContent("Boiler manual.pdf did not finish uploading."));
  });

  it("keeps the server's own message, with the file's name in front and the reference", async () => {
    uploadInParts.mockRejectedValueOnce(new ApiError({
      status: 429, code: "too_many_requests", message: "Earlier uploads are still waiting to finish. Try again in a few minutes.", requestId: "req-7",
    }));
    await choose(file("Boiler manual.pdf", 20 * MB));
    add();

    await dockSays("Boiler manual.pdf: Earlier uploads are still waiting to finish. Try again in a few minutes.");
    expect(dock().getByText("req-7")).toBeInTheDocument();
  });
});

describe("progress", () => {
  const LONG = "Tenancy_agreement_flat_4B_signed_copy_with_every_appendix_and_the_inventory_.txt";

  it("stays on one line: the name shortened, the part count whole", async () => {
    uploadInParts.mockImplementation((_f, options) => {
      options?.onProgress?.(1, 2);
      return new Promise(() => {});
    });
    await choose(file(LONG, 6 * MB));
    add();

    const bar = await screen.findByRole("progressbar", { name: `Sending ${LONG}, part 2 of 2` });
    expect(bar).toHaveAttribute("aria-valuenow", "50");
    const label = bar.previousElementSibling as HTMLElement;
    expect(within(label).getByText(LONG)).toHaveClass("min-w-0", "truncate");
    expect(within(label).getByText(", part 2 of 2")).toHaveClass("shrink-0", "whitespace-nowrap");
    expect(within(label).getByText("50%")).toHaveClass("shrink-0");
  });

  it("shows the server reading the file as activity without a number", async () => {
    uploadInParts.mockImplementation((_f, options) => {
      options?.onProgress?.(2, 2);
      return new Promise(() => {});
    });
    await choose(file("Boiler manual.pdf", 6 * MB));
    add();

    const bar = await screen.findByRole("progressbar", { name: "Reading Boiler manual.pdf" });
    expect(bar).not.toHaveAttribute("aria-valuenow");
    expect(screen.queryByText(/%$/)).toBeNull();
  });
});

describe("long names", () => {
  it("wrap in the refusal instead of widening the form", async () => {
    const name = "Tenancy_agreement_flat_4B_signed_copy_with_every_appendix_and_the_inventory_.txt";
    await choose(file(name, 41 * MB));
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(`${name} is 41 MB. This site takes files up to 32 MB.`);
    expect(alert).toHaveClass("break-words");
  });
});

it("keeps the checkboxes their full size however their labels wrap", async () => {
  await choose(file("a.txt", 1024));
  for (const box of [screen.getByLabelText("Share with everyone on this server"), replaceBox()]) {
    expect(box).toHaveClass("checkbox"); // which sets the size, and that it does not shrink
  }
});
