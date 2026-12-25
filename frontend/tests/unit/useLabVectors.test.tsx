import * as React from "react";
import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { documentsApi } from "@/lib/api";
import { AskProvider, useAsk } from "@/lib/ask/AskContext";
import { setToken } from "@/lib/auth/token";
import { useLabVectors, type LabVectors } from "@/lib/hooks/useLabVectors";
import { LibraryFollowsUploads, UploadsProvider, useUploads } from "@/lib/uploads/UploadsContext";
import { signInAs } from "../setup/accountServer";
import { expectedRows, held, json, standInForFetch, vectorsPage, type Files, type Sent } from "./studyServer";

const who = vi.hoisted(() => ({ id: "" }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: who.id ? { id: who.id, is_admin: false } : null }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/indexes" }));

/** The person's files on the server, when they were added, and what may stand in the way of a page of vectors. */
let files: Files;
let added: number;
let sent: Sent[];
let onVectors: ((s: Sent) => Response | Promise<unknown> | undefined) | null;
/** Why the list of files cannot be read, if it cannot. */
let unlisted: string | null;
const pages = () => sent.filter((s) => s.path === "/api/v1/lab/vectors");
const offsets = () => pages().map((s) => Number(s.query.get("offset")));

let people = 0;
beforeEach(() => {
  window.localStorage.clear();
  who.id = `person-${++people}`; // what is kept lasts as long as the tab, so each test is someone new
  signInAs(who.id);
  files = { lease: 1300, pets: 1000 };
  added = 1_797_000_000;
  onVectors = null;
  unlisted = null;
  sent = standInForFetch(async (s) => {
    if (s.path === "/api/v1/lab/vectors") {
      const page = vectorsPage(files, s.query);
      const instead = await onVectors?.(s);
      return instead instanceof Response ? instead : page;
    }
    if (s.path === "/api/v1/documents") {
      if (unlisted) return json({ code: "service_unavailable", message: unlisted }, 503);
      const documents = Object.entries(files).map(([doc_id, chunk_count]) => ({ doc_id, document_name: `${doc_id}.pdf`, chunk_count, added_at: added }));
      return { documents, total_documents: documents.length, total_chunks: 0, request_id: "r" };
    }
    if (s.method === "DELETE" && s.path.startsWith("/api/v1/documents/")) {
      delete files[s.path.split("/").at(-1)!];
      return { deleted: true };
    }
    if (s.path === "/api/v1/ingest/files") {
      files = { ...files, keys: 40 };
      return { successes: ["keys.txt"], failures: [], chunks: 40, documents_ingested: 3, request_id: "r" };
    }
    if (s.path === "/api/v1/status") return { hosted: true };
    if (s.path === "/api/v1/conversations/sync") return { conversations: [], saved: {}, deleted: [], dropped: [], unreadable: false, more: false, request_id: "r" };
    return json({ code: "not_found", message: `Nothing at ${s.path}` }, 404);
  });
});

afterEach(() => {
  cleanup();
  setToken(null);
  vi.unstubAllGlobals();
});

/** The app as it is around every signed-in page. */
function App({ children }: { children?: React.ReactNode }) {
  return <UploadsProvider account={who.id}><AskProvider><LibraryFollowsUploads />{children}</AskProvider></UploadsProvider>;
}

let app: { ask: ReturnType<typeof useAsk>; uploads: ReturnType<typeof useUploads> };
function Handles() {
  app = { ask: useAsk(), uploads: useUploads() };
  return null;
}

/** A page that uses the vectors. `seen` holds what each one was last given. */
const seen: Record<string, LabVectors> = {};
function Room({ name }: { name: string }) {
  seen[name] = useLabVectors();
  return <p data-testid={name}>{seen[name].status}</p>;
}
const ready = (name: string) => waitFor(() => expect(screen.getByTestId(name)).toHaveTextContent("ready"));

describe("reading the vectors", () => {
  it("reads page after page, says how far it is, and gives numbers and passages together", async () => {
    const second = held<void>();
    onVectors = (s) => (s.query.get("offset") === "1000" ? second.promise : undefined);
    render(<App><Room name="lab" /></App>);
    expect(seen.lab).toMatchObject({ status: "loading", data: null, error: null, progress: { done: 0, total: null } });
    await waitFor(() => expect(seen.lab.progress).toEqual({ done: 1000, total: 2300 }));
    expect(seen.lab).toMatchObject({ status: "loading", data: null });

    second.give();
    await ready("lab");
    const { vectors, passages } = seen.lab.data!;
    expect(Array.from(vectors.data)).toEqual(expectedRows(files));
    expect(passages).toHaveLength(2300);
    expect(passages[1300]).toMatchObject({ doc_id: "pets", chunk_index: 0 });
    expect(offsets()).toEqual([0, 1000, 2000]);
  });

  it("reads once for every room, also for one opened later", async () => {
    const { rerender } = render(<App><Room name="files" /><Room name="lab" /></App>);
    await ready("lab");
    const { data } = seen.lab;
    expect(seen.files.data).toBe(data);

    rerender(<App />);
    rerender(<App><Room name="later" /></App>);
    expect(seen.later).toMatchObject({ status: "ready" });
    expect(seen.later.data).toBe(data);
    await act(async () => {});
    expect(offsets()).toEqual([0, 1000, 2000]);
  });

  it("goes on when its page is left, so coming back does not start it again", async () => {
    const second = held<void>();
    onVectors = (s) => (s.query.get("offset") === "1000" ? second.promise : undefined);
    const { rerender } = render(<App><Room name="lab" /></App>);
    await waitFor(() => expect(seen.lab.progress.done).toBe(1000));
    rerender(<App />);
    await act(async () => { second.give(); });
    await waitFor(() => expect(offsets()).toEqual([0, 1000, 2000]));
    rerender(<App><Room name="back" /></App>);
    await ready("back");
    expect(offsets()).toEqual([0, 1000, 2000]);
  });

  it("asks nothing before the app knows the person's files, or with nobody signed in", async () => {
    const list = held<void>();
    vi.spyOn(documentsApi, "listDocuments").mockImplementation(async () => {
      await list.promise;
      return { documents: [{ doc_id: "lease", chunk_count: 1300 }], total_documents: 1, total_chunks: 1300, request_id: "r" };
    });
    render(<App><Room name="lab" /></App>);
    await act(async () => {});
    expect(pages()).toHaveLength(0);
    expect(seen.lab.status).toBe("loading");
    await act(async () => { list.give(); });
    await ready("lab");
    vi.restoreAllMocks();

    who.id = "";
    const before = pages().length;
    renderHook(() => useLabVectors(), { wrapper: AskProvider });
    await act(async () => {});
    expect(pages()).toHaveLength(before);
  });
});

describe("when the person's files change", () => {
  it("reads them again after an upload and after a delete, and keeps the set from before until then", async () => {
    render(<App><Handles /><Room name="lab" /></App>);
    await ready("lab");
    const before = seen.lab.data!;

    // Added the way the add-files form does it.
    const third = held<void>();
    onVectors = (s) => (s.query.get("offset") === "2000" ? third.promise : undefined);
    act(() => { app.uploads.add([{ kind: "files", files: [new File(["x"], "keys.txt")] }], { reset: false, share: false }); });
    await waitFor(() => expect(seen.lab.progress).toEqual({ done: 2000, total: 2340 }));
    expect(seen.lab).toMatchObject({ status: "loading", data: before });
    third.give();
    await ready("lab");
    expect(seen.lab.data).not.toBe(before);
    expect(seen.lab.data!.passages.at(-1)).toMatchObject({ doc_id: "keys", chunk_index: 39 });

    // Deleted the way the Files page does it.
    const reads = pages().length;
    await act(async () => {
      await documentsApi.deleteDocument("pets");
      app.ask.refreshLibrary();
    });
    await waitFor(() => expect(seen.lab.data!.vectors.count).toBe(1340));
    expect(new Set(seen.lab.data!.passages.map((p) => p.doc_id))).toEqual(new Set(["lease", "keys"]));
    expect(pages()).toHaveLength(reads + 2);
  });

  it("drops what is on its way when they change again meanwhile", async () => {
    const second = held<void>();
    onVectors = (s) => (s.query.get("offset") === "1000" && files.pets === 1000 ? second.promise : undefined);
    render(<App><Handles /><Room name="lab" /></App>);
    await waitFor(() => expect(seen.lab.progress.done).toBe(1000));
    files = { lease: 1300, pets: 7 };
    await act(async () => { app.ask.refreshLibrary(); });
    await ready("lab");
    expect(seen.lab.data!.vectors.count).toBe(1307);
    const asked = offsets().length;
    await act(async () => { second.give(); });
    expect(seen.lab.data!.vectors.count).toBe(1307);
    expect(offsets()).toHaveLength(asked);
  });

  it("has them at once when the change is undone before it was read", async () => {
    render(<App><Handles /><Room name="lab" /></App>);
    await ready("lab");
    const { data } = seen.lab;
    const both = files;
    onVectors = () => held<void>().promise;
    files = { lease: 1300 };
    await act(async () => { app.ask.refreshLibrary(); });
    await waitFor(() => expect(seen.lab.status).toBe("loading"));
    files = both;
    await act(async () => { app.ask.refreshLibrary(); });
    await ready("lab");
    expect(seen.lab.data).toBe(data);
    expect(pages()).toHaveLength(4);
    expect(pages()[3].signal!.aborted).toBe(true);
  });

  it("reads them again when a file was cut anew: it keeps its id, and can have as many passages as before", async () => {
    render(<App><Handles /><Room name="lab" /></App>);
    await ready("lab");
    const { data } = seen.lab;
    added += 60;
    await act(async () => { app.ask.refreshLibrary(); });
    await waitFor(() => expect(seen.lab.data).not.toBe(data));
    expect(offsets()).toEqual([0, 1000, 2000, 0, 1000, 2000]);
  });

  it("does not read them again when the list of files was only looked at again", async () => {
    render(<App><Handles /><Room name="lab" /></App>);
    await ready("lab");
    const { data } = seen.lab;
    const lists = () => sent.filter((s) => s.path === "/api/v1/documents").length;
    const before = lists();
    await act(async () => { app.ask.refreshLibrary(); });
    await waitFor(() => expect(lists()).toBe(before + 1));
    await act(async () => {});
    expect(seen.lab.data).toBe(data);
    expect(pages()).toHaveLength(3);
  });
});

describe("stopping, failing and trying again", () => {
  it("stops the paging when cancelled, and starts again when asked to", async () => {
    const second = held<void>();
    onVectors = (s) => (s.query.get("offset") === "1000" ? second.promise : undefined);
    render(<App><Room name="lab" /></App>);
    await waitFor(() => expect(pages()).toHaveLength(2));
    act(() => seen.lab.cancel());
    expect(seen.lab).toMatchObject({ status: "cancelled", data: null, error: null });
    expect(pages()[1].signal!.aborted).toBe(true);
    await act(async () => { second.give(); });
    expect(pages()).toHaveLength(2);
    expect(seen.lab).toMatchObject({ status: "cancelled", data: null });

    onVectors = null;
    act(() => seen.lab.reload());
    expect(seen.lab.status).toBe("loading");
    await ready("lab");
    expect(seen.lab.data!.vectors.count).toBe(2300);
  });

  it("keeps a whole set when only reading it anew is cancelled", async () => {
    render(<App><Room name="lab" /></App>);
    await ready("lab");
    const { data } = seen.lab;
    onVectors = () => held<void>().promise;
    act(() => seen.lab.reload());
    expect(seen.lab).toMatchObject({ status: "loading", data, progress: { done: 0, total: null } });
    act(() => seen.lab.cancel());
    expect(seen.lab).toMatchObject({ status: "ready", data });
  });

  it("says why it failed, asks no more by itself, and tries again when a page is opened afresh", async () => {
    onVectors = () => json({ code: "service_unavailable", message: "Your files changed while they were being read. Try again." }, 503);
    /** Shows a part that uses the vectors too, because of the failure: that must not start it again and again. */
    function Page() {
      const lab = useLabVectors();
      return lab.error && <Room name="problem" />;
    }
    const { rerender } = render(<App><Page /></App>);
    await screen.findByTestId("problem");
    expect(seen.problem.error).toMatchObject({ name: "ApiError", status: 503, message: "Your files changed while they were being read. Try again." });
    await act(async () => {});
    expect(seen.problem.status).toBe("failed");
    expect(pages()).toHaveLength(1);

    onVectors = null;
    rerender(<App />);
    rerender(<App><Room name="back" /></App>);
    await ready("back");
    expect(seen.back.error).toBeNull();
  });
});

describe("when it is not known which files there are", () => {
  it("fails with the reason, instead of finding none, and asks for the list again too", async () => {
    unlisted = "The server is starting. Try again in a minute.";
    render(<App><Room name="lab" /></App>);
    await waitFor(() => expect(seen.lab.status).toBe("failed"));
    expect(seen.lab).toMatchObject({ data: null, error: { name: "ApiError", status: 503, message: unlisted } });
    expect(pages()).toHaveLength(0);

    unlisted = null;
    act(() => seen.lab.reload());
    expect(seen.lab).toMatchObject({ status: "loading", error: null });
    await ready("lab");
    expect(seen.lab.data!.vectors.count).toBe(2300);
  });

  it("keeps the vectors it has when only the newest list is missing, and reads both again when told to", async () => {
    render(<App><Handles /><Room name="lab" /></App>);
    await ready("lab");
    const { data } = seen.lab;
    unlisted = "The server is starting. Try again in a minute.";
    await act(async () => { app.ask.refreshLibrary(); });
    expect(app.ask.libraryError).toMatchObject({ status: 503, message: unlisted });
    expect(app.ask.library).toHaveLength(2);
    expect(seen.lab).toMatchObject({ status: "ready", data, error: null });

    unlisted = null;
    files = { lease: 5 };
    act(() => seen.lab.reload());
    await waitFor(() => expect(seen.lab.data!.vectors.count).toBe(5));
    expect(app.ask).toMatchObject({ library: [{ doc_id: "lease" }], libraryError: null });
  });
});

describe("when the account changes", () => {
  it("forgets the vectors, so nothing of one person's reaches the next", async () => {
    const { unmount } = render(<App><Room name="lab" /></App>);
    await ready("lab");
    unmount();

    files = { diary: 2 };
    signInAs((who.id = `person-${++people}`));
    render(<App><Room name="theirs" /></App>);
    expect(seen.theirs.data).toBeNull();
    await ready("theirs");
    expect(seen.theirs.data!.passages.map((p) => p.doc_id)).toEqual(["diary", "diary"]);
  });

  it("asks for no further page once the person has signed out", async () => {
    const second = held<void>();
    onVectors = (s) => (s.query.get("offset") === "1000" ? second.promise : undefined);
    render(<App><Room name="lab" /></App>);
    await waitFor(() => expect(pages()).toHaveLength(2));
    act(() => setToken(null));
    await act(async () => { second.give(); });
    expect(pages()).toHaveLength(2);
    expect(seen.lab.data).toBeNull();
  });

  it("keeps them when only the token is new, as after a changed password", async () => {
    render(<App><Room name="lab" /></App>);
    await ready("lab");
    const { data } = seen.lab;
    act(() => { signInAs(who.id); });
    expect(seen.lab).toMatchObject({ status: "ready", data });
  });
});
