import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { IngestForm } from "@/components/ingest/IngestForm";
import { ApiError, ingestApi, statusApi, type IngestionResponse, type StatusResponse } from "@/lib/api";

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u", email: "admin@example.com", is_admin: true } }),
}));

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

let getStatus: MockInstance<typeof statusApi.getStatus>;
let ingestFiles: MockInstance<typeof ingestApi.ingestFiles>;
let uploadInParts: MockInstance<typeof ingestApi.uploadInParts>;

beforeEach(() => {
  getStatus = vi.spyOn(statusApi, "getStatus").mockResolvedValue({ hosted: true, max_upload_bytes: 32 * MB, upload_part_bytes: 3 * MB } as StatusResponse);
  ingestFiles = vi.spyOn(ingestApi, "ingestFiles").mockImplementation(async (files) => added(files.map((f) => f.name)));
  uploadInParts = vi.spyOn(ingestApi, "uploadInParts").mockImplementation(async (f) => added([f.name]));
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function choose(...files: File[]) {
  // Inside act, so the server's status has arrived before anything is sent.
  await act(async () => { render(<IngestForm />); });
  fireEvent.drop(screen.getByRole("button", { name: "Add files" }), { dataTransfer: { files } });
}

const chooseMore = (...files: File[]) => fireEvent.drop(screen.getByRole("button", { name: "Add files" }), { dataTransfer: { files } });
const add = () => fireEvent.click(screen.getByRole("button", { name: "Add to the library" }));
const offline = () => new ApiError({ status: 0, code: "network_error", message: "Network error: Failed to fetch" });
const replaceBox = () => screen.getByLabelText(/^Delete every file on this server first/);
const chosen = () => screen.queryAllByRole("button", { name: /^Remove / }).map((b) => b.getAttribute("aria-label"));

describe("adding large files to the hosted site", () => {
  it("sends the small files together and the big one in parts", async () => {
    const a = file("a.txt", 10 * 1024);
    const big = file("Boiler manual.pdf", 20 * MB);
    const b = file("b.txt", 1 * MB);
    await choose(a, big, b);
    fireEvent.click(screen.getByRole("button", { name: "Add to the library" }));

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Added 3 files."));
    expect(ingestFiles).toHaveBeenCalledTimes(1);
    expect(ingestFiles).toHaveBeenCalledWith([a, b], false, false);
    expect(uploadInParts).toHaveBeenCalledTimes(1);
    expect(uploadInParts).toHaveBeenCalledWith(big, expect.objectContaining({ reset: false, share: false }));
    expect(ingestFiles.mock.invocationCallOrder[0]).toBeLessThan(uploadInParts.mock.invocationCallOrder[0]);
    expect(chosen()).toEqual([]);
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

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Added 2 files."));
    expect(ingestFiles).toHaveBeenCalledWith([small], !bigFirst, true);
    expect(uploadInParts).toHaveBeenCalledWith(big, expect.objectContaining({ reset: bigFirst, share: true }));
  });

  it("shows how far a big file has gone", async () => {
    let finish!: (r: IngestionResponse) => void;
    uploadInParts.mockImplementation((_f, options) => {
      options?.onProgress?.(0, 7);
      options?.onProgress?.(2, 7);
      return new Promise((resolve) => { finish = resolve; });
    });
    await choose(file("Boiler manual.pdf", 20 * MB));
    fireEvent.click(screen.getByRole("button", { name: "Add to the library" }));

    const bar = await screen.findByRole("progressbar", { name: "Sending Boiler manual.pdf, part 3 of 7" });
    expect(bar).toHaveAttribute("aria-valuenow", "29");
    await act(async () => finish(added(["Boiler manual.pdf"])));
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("refuses a file over the server's limit, by name, until it is removed", async () => {
    await choose(file("Boiler manual.pdf", 41 * MB), file("a.txt", 1024));
    expect(screen.getByRole("alert")).toHaveTextContent("Boiler manual.pdf is 41 MB. This site takes files up to 32 MB.");
    expect(screen.getByRole("button", { name: "Add to the library" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Remove Boiler manual.pdf" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Add to the library" })).toBeEnabled();
  });

  it("stops at a failed request, keeps what was added, and leaves only the rest chosen", async () => {
    uploadInParts.mockRejectedValueOnce(new ApiError({ status: 500, message: "Boiler manual.pdf could not be read.", requestId: "req-9" }));
    const a = file("a.txt", 1024);
    const big = file("Boiler manual.pdf", 20 * MB);
    const c = file("c.txt", 2048);
    await choose(a, big, c);
    fireEvent.click(replaceBox());
    fireEvent.click(screen.getByRole("button", { name: "Delete everything and add" }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Boiler manual.pdf could not be read."));
    expect(screen.getByRole("status")).toHaveTextContent("Added 2 files.");
    expect(chosen()).toEqual(["Remove Boiler manual.pdf"]);
    // The first request already emptied the library; trying again must not empty it a second time.
    expect(replaceBox()).not.toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Add to the library" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Added 1 file."));
    expect(uploadInParts).toHaveBeenLastCalledWith(big, expect.objectContaining({ reset: false }));
    expect(ingestFiles).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("adding files to a server of one's own", () => {
  it("sends everything in one request, as before", async () => {
    getStatus.mockResolvedValue({ hosted: false, max_upload_bytes: 100 * MB } as StatusResponse);
    const files = [file("a.txt", 1024), file("Boiler manual.pdf", 20 * MB), file("b.txt", 3 * MB)];
    await choose(...files);
    fireEvent.click(screen.getByRole("button", { name: "Add to the library" }));

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Added 3 files."));
    expect(ingestFiles).toHaveBeenCalledTimes(1);
    expect(ingestFiles).toHaveBeenCalledWith(files, false, false);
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

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Added 2 files."));
    expect(ingestFiles).toHaveBeenCalledWith([small], false, false);
    expect(uploadInParts).toHaveBeenCalledWith(big, expect.objectContaining({ reset: false }));
  });
});

describe("choosing again", () => {
  it("clears the last summary, so a refused file never reads as added", async () => {
    await choose(file("a.txt", 1024));
    add();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Added 1 file."));

    chooseMore(file("Boiler manual.pdf", 41 * MB));
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Boiler manual.pdf is 41 MB.");
  });

  it("clears the summary and error of a failed attempt", async () => {
    uploadInParts.mockRejectedValueOnce(offline());
    await choose(file("a.txt", 1024), file("Boiler manual.pdf", 20 * MB));
    add();
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());

    chooseMore(file("b.txt", 1024));
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(chosen()).toEqual(["Remove Boiler manual.pdf", "Remove b.txt"]);
  });

  it("keeps them when a file still waiting is removed", async () => {
    uploadInParts.mockRejectedValueOnce(offline());
    await choose(file("a.txt", 1024), file("Boiler manual.pdf", 20 * MB), file("Floor plan.pdf", 21 * MB));
    add();
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Remove Floor plan.pdf" }));
    expect(screen.getByRole("status")).toHaveTextContent("Added 1 file.");
    expect(screen.getByRole("alert")).toHaveTextContent("Boiler manual.pdf did not finish uploading.");
  });
});

describe("when sending fails", () => {
  it("names the file and says what to do when the connection drops", async () => {
    uploadInParts.mockRejectedValueOnce(offline());
    await choose(file("a.txt", 1024), file("Boiler manual.pdf", 20 * MB));
    add();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Boiler manual.pdf did not finish uploading. Check your connection, then press “Add to the library” to try again.");
    expect(alert).not.toHaveTextContent("Network error");
  });

  it("names the button as it then reads", async () => {
    ingestFiles.mockRejectedValueOnce(offline());
    await choose(file("a.txt", 1024), file("b.txt", 2048));
    fireEvent.click(replaceBox());
    fireEvent.click(screen.getByRole("button", { name: "Delete everything and add" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "a.txt and 1 other file did not finish uploading. Check your connection, then press “Delete everything and add” to try again.",
    );
    expect(screen.getByRole("button", { name: "Delete everything and add" })).toBeEnabled();
  });

  it("keeps the server's own message, with the file's name in front and the reference", async () => {
    uploadInParts.mockRejectedValueOnce(new ApiError({
      status: 429, code: "too_many_requests", message: "Earlier uploads are still waiting to finish. Try again in a few minutes.", requestId: "req-7",
    }));
    await choose(file("Boiler manual.pdf", 20 * MB));
    add();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Boiler manual.pdf: Earlier uploads are still waiting to finish. Try again in a few minutes.");
    expect(alert).toHaveTextContent("Reference: req-7");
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
    expect(screen.getByText("50%")).toHaveClass("shrink-0");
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
    expect(box).toHaveClass("h-4", "w-4", "shrink-0");
  }
});
