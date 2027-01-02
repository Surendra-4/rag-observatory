import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IngestForm } from "@/components/ingest/IngestForm";
import { ingestApi, statusApi, type StatusResponse } from "@/lib/api";
import { UploadsProvider } from "@/lib/uploads/UploadsContext";
import { standInForFetch, type Sent } from "../unit/studyServer";

const who = vi.hoisted(() => ({ is_admin: true, can_delete: undefined as boolean | undefined }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: { id: "u", email: "u@example.com", ...who } }) }));

const FROM_SERVER = "Add files that are on the server";
let sent: Sent[];

beforeEach(() => {
  who.is_admin = true;
  who.can_delete = undefined;
  sent = standInForFetch(() => ({
    successes: ["/data/Lease.pdf"], failures: [{ path: "/data/Gas bill.pdf", reason: "There is no such file." }], chunks: 40, documents_ingested: 1, request_id: "r",
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open(hosted: boolean) {
  vi.spyOn(statusApi, "getStatus").mockResolvedValue({ hosted, max_upload_bytes: 32 * 1024 * 1024 } as StatusResponse);
  await act(async () => { render(<UploadsProvider account="u"><IngestForm /></UploadsProvider>); });
}

it("says which files are read and how large one may be before any is chosen", async () => {
  await open(true);
  expect(screen.getByText(/^PDF, Word, Excel/)).toHaveTextContent("PDF, Word, Excel, CSV, JSON, SQLite, Markdown, plain text and more, up to 32 MB a file.");
});

it("says before anything is added that passages go to the chat model, and where to read what is kept", async () => {
  await open(true);
  const said = () => screen.getByText(/^When you ask about a file/);
  expect(said()).toHaveTextContent("When you ask about a file, the passages that fit go to the chat model. What is kept and sent");
  expect(screen.getByRole("link", { name: "What is kept and sent" })).toHaveAttribute("href", "/privacy");
  fireEvent.click(screen.getByRole("button", { name: "Paste text instead" }));
  expect(said()).toBeInTheDocument();
});

it("lets the admin of a server of one's own add files that are on it, and says what came of each", async () => {
  await open(false);
  fireEvent.click(screen.getByRole("button", { name: FROM_SERVER }));
  expect(screen.queryByRole("button", { name: "Add to the library" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Paths on the server"), { target: { value: "/data/Lease.pdf\n\n  /data/Gas bill.pdf " } });
  fireEvent.click(screen.getByLabelText("Share with everyone on this server"));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Add to the library" })); });
  expect(sent.filter((s) => s.path === "/api/v1/ingest/paths").map((s) => s.body)).toEqual([{ paths: ["/data/Lease.pdf", "/data/Gas bill.pdf"], reset: false, share: true }]);
  expect(screen.getByRole("status")).toHaveTextContent("Added 1 file, 40 passages.Ask a question1 file wasn’t added:Gas bill.pdfThere is no such file.");
  expect(screen.getByLabelText("Paths on the server")).toHaveValue("");
});

it("says why one of them was not added as the server says it, and opens what the program that read it said", async () => {
  const reason = "There is no file at /data/Gas bill.pdf on the server. Check the path for a typing mistake.";
  const [failures, technical] = [[{ path: "/data/Gas bill.pdf", reason }], [{ path: "/data/Gas bill.pdf", reason: "[Errno 2] No such file or directory" }]];
  standInForFetch(() => ({ successes: [], failures, technical, chunks: 0, documents_ingested: 0, request_id: "r" }));
  await open(false);
  fireEvent.click(screen.getByRole("button", { name: FROM_SERVER }));
  fireEvent.change(screen.getByLabelText("Paths on the server"), { target: { value: "/data/Gas bill.pdf" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Add to the library" })); });
  expect(screen.getByRole("status")).toHaveTextContent(`Nothing was added.1 file wasn’t added:Gas bill.pdf${reason}`);
  expect(screen.getByText("[Errno 2] No such file or directory").closest("details")).not.toHaveAttribute("open");
});

it("does not send a title that is longer than the server takes, and says so at the field", async () => {
  await open(true);
  fireEvent.click(screen.getByRole("button", { name: "Paste text instead" }));
  fireEvent.change(screen.getByLabelText("Text"), { target: { value: "Guests may stay for three weeks." } });
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "t".repeat(2001) } });
  expect(screen.getByLabelText("Title")).toHaveAccessibleDescription("A title can have at most 2,000 characters. Shorten it to add the text. 2,001 of 2,000 characters");
  expect(screen.getByRole("button", { name: "Add to the library" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "t".repeat(2000) } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Add to the library" })); });
  expect(sent.filter((s) => s.path === "/api/v1/ingest/text").map((s) => (s.body as { metadatas: Array<{ document_name: string }> }).metadatas[0].document_name.length)).toEqual([2000]);
});

it.each([["on the hosted site, which has no such files", true, true], ["to anyone but the admin", false, false]])("does not offer that %s", async (_, hosted, isAdmin) => {
  who.is_admin = isAdmin;
  await open(hosted);
  expect(screen.queryByRole("button", { name: FROM_SERVER })).toBeNull();
  expect(screen.getByRole("button", { name: "Paste text instead" })).toBeInTheDocument();
});

it("offers the admin no way to share a file where people sign in, and empties only their own files first", async () => {
  who.can_delete = false;
  await open(true);
  fireEvent.click(screen.getByRole("button", { name: "Paste text instead" }));
  fireEvent.change(screen.getByLabelText("Text"), { target: { value: "Guests may stay for three weeks." } });
  expect(screen.queryByLabelText(/^Share with everyone/)).toBeNull();
  expect(screen.getByText("Only you can search what you add.")).toBeInTheDocument();
  expect(screen.queryByText(/Everyone with an account will be able to search/)).toBeNull();
  fireEvent.click(screen.getByLabelText("Delete your files first"));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Delete your files and add" })); });
  expect(sent.filter((s) => s.path === "/api/v1/ingest/text").map((s) => s.body)).toEqual([expect.objectContaining({ reset: true, share: false })]);
});

it("keeps the choice to share, and empties the whole server first, where nobody signs in", async () => {
  who.can_delete = true;
  await open(true);
  fireEvent.click(screen.getByRole("button", { name: "Paste text instead" }));
  fireEvent.change(screen.getByLabelText("Text"), { target: { value: "Guests may stay for three weeks." } });
  expect(screen.getByLabelText("Share with everyone on this server")).toBeInTheDocument();
  expect(screen.getByLabelText("Delete every file on this server first, other people’s too")).toBeInTheDocument();
});

const drop = async (...files: File[]) => {
  await act(async () => { fireEvent.drop(screen.getByRole("button", { name: /^Drop files here/ }), { dataTransfer: { files } }); });
};
const ofSize = (name: string, size: number): File => Object.defineProperty(new File(["x"], name), "size", { value: size }) as File;
const BUTTON = "Add to the library";
/** The one account here keeps one queue for the whole file, so each upload has to end. */
const takes = () => vi.spyOn(ingestApi, "ingestFiles").mockResolvedValue({ successes: ["Gas bill.txt"], failures: [], chunks: 1, documents_ingested: 1, request_id: "r" });

it("adds what a member chooses as it is chosen, and says so beforehand: there is nothing to decide first", async () => {
  who.is_admin = false;
  const ingest = takes();
  await open(true);
  expect(screen.getByText(/^PDF, Word, Excel/)).toHaveTextContent("A file is added as soon as you choose it.");

  await drop(ofSize("Gas bill.txt", 1024));
  expect(ingest.mock.calls.map(([files]) => files.map((f) => f.name))).toEqual([["Gas bill.txt"]]);
  expect(screen.queryByRole("button", { name: BUTTON })).toBeNull();
  expect(screen.queryByText("Gas bill.txt")).toBeNull(); // it is the dock's now
});

it("keeps a member's choice back where one file is over the limit, and says which, until they press the button", async () => {
  who.is_admin = false;
  const ingest = takes();
  await open(true);
  await drop(ofSize("Gas bill.txt", 1024), ofSize("Film.pdf", 40 * 1024 * 1024));
  expect(ingest).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toHaveTextContent("Film.pdf is 40 MB.");
  expect(screen.getByRole("button", { name: BUTTON })).toBeDisabled();

  fireEvent.click(screen.getByRole("button", { name: "Remove Film.pdf" }));
  expect(ingest).not.toHaveBeenCalled(); // the list stands, and the button is theirs to press
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: BUTTON })); });
  expect(ingest).toHaveBeenCalledTimes(1);
});

it("waits with the admin's choice, who has options to set before it goes", async () => {
  const ingest = takes();
  await open(true);
  expect(screen.getByText(/^PDF, Word, Excel/)).not.toHaveTextContent("as soon as you choose");
  await drop(ofSize("Gas bill.txt", 1024));
  expect(ingest).not.toHaveBeenCalled();
  expect(screen.getByText("More options")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: BUTTON })).toBeEnabled();
});
