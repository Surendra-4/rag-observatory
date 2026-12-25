import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AskPage } from "@/components/ask/AskPage";
import { AskProvider, useAsk } from "@/lib/ask/AskContext";
import { keepOpenHere, newId, newTurn, saveTurn } from "@/lib/ask/conversations";
import { setToken } from "@/lib/auth/token";
import { UploadsProvider } from "@/lib/uploads/UploadsContext";
import { signInAs } from "../setup/accountServer";
import { held, json, standInForFetch } from "../unit/studyServer";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: { id: "asha", is_admin: false } }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/ask" }));

/** What the server says when it is asked for the list of files. */
let list: () => Response | object | Promise<Response | object>;
/** What it says of itself. */
let status: () => Response | object;

const listed = (...names: string[]) => () => ({
  documents: names.map((name) => ({ doc_id: name, document_name: `${name}.pdf`, chunk_count: 1 })), total_documents: names.length, total_chunks: names.length, request_id: "r",
});
const REASON = "The server is starting. Try again in a minute.";
const down = () => json({ code: "service_unavailable", message: REASON }, 503);

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  signInAs("asha"); // nobody gets to this room otherwise, and the strip keeps what it knows for the account
  status = () => ({ library_problem: null });
  standInForFetch(({ path }) => (path === "/api/v1/documents" ? list() : path === "/api/v1/status" ? status()
    : { conversations: [], saved: {}, deleted: [], dropped: [], unreadable: false, more: false, jobs: [], request_id: "r" }));
});
afterEach(() => {
  setToken(null);
  vi.unstubAllGlobals();
});

let ctx: ReturnType<typeof useAsk>;
function Room() {
  ctx = useAsk();
  return <AskPage />;
}
const open = () => act(async () => { render(<UploadsProvider account="asha"><AskProvider><main id="main" tabIndex={-1}><Room /></main></AskProvider></UploadsProvider>); });
const refresh = () => act(async () => { void ctx.refreshLibrary(); });

/** The conversation this tab had open: a question about one file, answered. */
function keepOne(file: string) {
  const turn = { ...newTurn("When is rent due?", "answer"), answer: "On the first.", state: "done" as const };
  const id = newId();
  saveTurn("asha", { id, at: 1, lookIn: { id: file, name: `${file}.pdf` }, turns: [turn] }, turn);
  keepOpenHere("asha", id);
}

const LOST = "Your files could not be loaded";
const STALE = "The list of your files could not be updated";
const heading = () => screen.getByRole("heading", { level: 1 });
const yourFiles = () => within(screen.getByRole("region", { name: "Your files" }));

describe("when the list of files cannot be read", () => {
  it("says so instead of asking for a first file, and tries again", async () => {
    list = down;
    await open();
    expect(heading()).toHaveTextContent("What would you like to know?");
    expect(screen.getByRole("alert")).toHaveTextContent(LOST + REASON);
    expect(screen.queryByRole("region", { name: "Your files" })).toBeNull();

    const answer = held<object>();
    list = () => answer.promise;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("main")).toHaveFocus(); // what was pressed is gone
    expect(yourFiles().getByRole("status")).toHaveTextContent("Loading your files");
    await act(async () => answer.give(listed("lease")()));
    expect(yourFiles().getByText("lease")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks for a first file only when the server says that there is none", async () => {
    list = listed();
    await open();
    expect(heading()).toHaveTextContent("Add your first file.");
    // One was added, and then the list could not be read: nobody knows that it is empty any more.
    list = down;
    await refresh();
    expect(heading()).toHaveTextContent("What would you like to know?");
    expect(screen.getByRole("alert")).toHaveTextContent(STALE + REASON);
  });

  it("keeps the files it knows of, and says that there may be others", async () => {
    list = listed("lease");
    await open();
    list = down;
    await refresh();
    expect(screen.getByRole("alert")).toHaveTextContent(STALE + REASON);
    expect(yourFiles().getByText("lease")).toBeInTheDocument();
    list = listed("lease", "pets");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(yourFiles().getByText("pets")).toBeInTheDocument();
  });

  it("tells who asked for it when it was read again, and whether that worked", async () => {
    list = listed("lease");
    await open();
    expect(await act(async () => ctx.refreshLibrary())).toBe(true);
    list = down;
    expect(await act(async () => ctx.refreshLibrary())).toBe(false);
  });

  it("does not take the file of a conversation for a deleted one", async () => {
    keepOne("lease");
    list = down;
    await open();
    expect(heading()).toHaveTextContent("When is rent due?");
    expect(screen.queryByText(/has been deleted/)).toBeNull();
    expect(screen.queryByText("No longer in your files")).toBeNull();
    expect(screen.getByLabelText("Ask a follow-up")).toBeInTheDocument();

    list = listed("pets");
    expect(screen.getByRole("alert")).toHaveTextContent(LOST + REASON);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
    expect(screen.getByText("The file it looked in has been deleted, so it can’t be followed up.")).toBeInTheDocument();
  });

  it("can still look in the one file of the conversation on screen, and calls it by its name", async () => {
    keepOne("lease");
    list = down;
    await open();
    expect(ctx.lookIn).toBeNull(); // that file was for the conversation
    fireEvent.change(screen.getAllByLabelText("Look in")[0], { target: { value: "lease" } });
    await act(async () => { ctx.ask("Who pays for damage?"); });
    expect(ctx.conversation).toMatchObject({ lookIn: { id: "lease", name: "lease.pdf" }, turns: [{ question: "Who pays for damage?" }] });
  });
});

describe("a room without files", () => {
  const FIRST = "Add your first file.";

  it("does not ask for a first one when the server could not open those it has, and says so", async () => {
    const sentence = "The files stored on this server could not be opened, so nothing can be searched or added until the admin fixes that.";
    list = listed();
    status = () => ({ library_problem: sentence });
    await open();
    expect(heading()).toHaveTextContent("Nothing can be asked right now.");
    expect(screen.getByRole("alert")).toHaveTextContent(sentence);
    expect(screen.queryByText(FIRST)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Add/ })).toBeNull();
  });

  it("says so when nobody knows whether there are any, and asks again when told to", async () => {
    list = listed();
    status = down;
    await open();
    expect(screen.getByRole("alert")).toHaveTextContent("The library could not be checked, so files may be missing here" + REASON);
    status = () => ({ library_problem: null });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(heading()).toHaveTextContent(FIRST);
    expect(heading()).toHaveFocus(); // what was pressed is gone
  });
});

describe("the lab guide's strip", () => {
  const strip = () => screen.queryByRole("complementary", { name: "The next experiment" });

  it("is under the head of the room, as in Indexes, with files and without, until it is put away", async () => {
    list = listed();
    await open();
    expect(heading()).toHaveTextContent("Add your first file.");
    expect(strip()!.compareDocumentPosition(heading())).toBe(Node.DOCUMENT_POSITION_PRECEDING);
    list = listed("lease");
    await refresh();
    expect(heading()).toHaveTextContent("What would you like to know?");
    expect(strip()!.compareDocumentPosition(heading())).toBe(Node.DOCUMENT_POSITION_PRECEDING);
    expect(strip()!.compareDocumentPosition(screen.getByRole("heading", { name: "Your files" }))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    fireEvent.click(screen.getByRole("button", { name: "Put the experiments away" }));
    expect(strip()).toBeNull();
  });

  it("does not stand between a question and its answer", async () => {
    list = listed("lease");
    keepOne("lease");
    await open();
    expect(heading()).toHaveTextContent("When is rent due?");
    expect(strip()).toBeNull();
  });
});

it("goes by the request for the list that was made last, whichever answer comes last", async () => {
  const [slow, slower] = [held<object>(), held<object>()];
  list = () => slow.promise;
  await open();
  list = () => slower.promise;
  await refresh();
  list = listed("lease", "pets");
  await refresh();
  expect(ctx.library).toHaveLength(2);

  await act(async () => slow.give(down()));
  await act(async () => slower.give(listed("lease")()));
  expect(ctx.libraryError).toBeNull();
  expect(ctx.library).toHaveLength(2);
});
