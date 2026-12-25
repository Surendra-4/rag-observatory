import * as React from "react";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LabRoomProvider, useDropped, useLabRoom, type LabRoomValue } from "@/components/indexes/lab/room";
import { AskProvider, useAsk } from "@/lib/ask/AskContext";
import { setToken } from "@/lib/auth/token";
import { useLabVectors, type LabVectors } from "@/lib/hooks/useLabVectors";
import type { Benchmark, Run } from "@/lib/lab/client";
import { choicesFor } from "@/lib/lab/custom";
import type { IndexKind } from "@/lib/lab/types";
import { row } from "@/lib/lab/vectors";
import { signInAs } from "../../setup/accountServer";
import { held, json, type Files } from "../../unit/studyServer";
import { someoneNew, type Library } from "./library";

const who = vi.hoisted(() => ({ id: "" }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: who.id ? { id: who.id, is_admin: false } : null }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/indexes" }));

let library: Library;
beforeEach(() => {
  library = someoneNew(who, { lease: 30, pets: 20 });
  seen = [];
});

afterEach(() => {
  act(() => setToken(null));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

let room: LabRoomValue;
/** Every status the page went through. */
let seen: LabRoomValue["status"][];
let gone: ReturnType<typeof useDropped>;
let vectors: LabVectors;
let ask: ReturnType<typeof useAsk>;
function Section() {
  room = useLabRoom();
  seen.push(room.status);
  gone = useDropped();
  vectors = useLabVectors();
  return null;
}
function Handles() {
  ask = useAsk();
  return null;
}
/** The app around the rooms, with the person in the Indexes room or in another one. */
const App = ({ away }: { away?: boolean }) => (
  <React.StrictMode>
    <AskProvider><Handles />{!away && <LabRoomProvider><Section /></LabRoomProvider>}</AskProvider>
  </React.StrictMode>
);

/** The passages, the exact scan and the map are all there. */
const ready = () => waitFor(() => {
  expect(room.status).toBe("ready");
  expect(room.projection).not.toBeNull();
});
async function open() {
  const page = render(<App />);
  await ready();
  return page;
}
/** Has the room do something, and waits until the page shows it. */
async function doing<T>(work: () => Promise<T> | T): Promise<T> {
  let result!: T;
  await act(async () => { result = await work(); });
  return result;
}
async function filesChange(next: Files) {
  const { data } = room;
  library.files = next;
  act(() => { void ask.refreshLibrary(); });
  await waitFor(() => expect(room.data).not.toBe(data));
}
const names = () => room.indexes.map((index) => index.name);
const vectorsRead = () => library.sent.filter((s) => s.path === "/api/v1/lab/vectors").length;
/** A build that goes on until the test ends it. */
function slowBuild() {
  const end = held<void>();
  let run: Run = {};
  const { lab } = room;
  const real = lab!.build.bind(lab);
  vi.spyOn(lab!, "build").mockImplementationOnce(async (request, given = {}) => {
    run = given;
    await Promise.race([end.promise, new Promise((_, reject) => given.signal?.addEventListener("abort", () => reject(new DOMException("This was stopped.", "AbortError"))))]);
    return real(request);
  });
  return { end: end.give, tell: (done: number) => act(() => run.onProgress?.(done)) };
}

const benchmark = { k: 10, recall: 0.9 } as Benchmark;
const question = { text: "Who pays for repairs?", at: { x: 0.1, y: 0.2 }, found: [{ id: 3, score: 0.9 }], truth: [{ id: 3, score: 0.9 }] };

describe("opening the room", () => {
  it("reads the vectors, draws the map and has the exact scan ready, once, though React mounts it twice", async () => {
    const page = render(<App />);
    expect(room).toMatchObject({ status: "loading", data: null, lab: null, projection: null, exact: null, indexes: [], building: null });
    await ready();
    expect(seen).not.toContain("empty"); // not even for a moment, between their arrival and the exact scan's
    expect(room.data!.passages).toHaveLength(50);
    expect(room.projection!.points).toHaveLength(100);
    expect(room.exact).toMatchObject({ kind: "flat", name: "Exact scan", count: 50, bytes: 0, benchmark: null });
    expect(room.indexes).toEqual([]);
    const own = row(room.data!.vectors, 7);
    expect((await room.lab!.search(room.exact!.id, own, 1)).hits[0].id).toBe(7);
    expect(vectorsRead()).toBe(1);

    const { lab, exact } = room;
    page.rerender(<App />);
    expect(room.lab).toBe(lab);
    expect(room.exact).toBe(exact);
  });

  it("says that there are no passages yet, and gets going once there are", async () => {
    library.files = {};
    render(<App />);
    await waitFor(() => expect(room.status).toBe("empty"));
    expect(room).toMatchObject({ lab: null, exact: null, error: null });
    await expect(room.build({ kind: "ivf" })).rejects.toThrow("Your passages are not all here yet.");

    const second = held<void>();
    library.onVectors = () => second.promise;
    library.files = { lease: 12 };
    act(() => { void ask.refreshLibrary(); });
    await waitFor(() => expect(room.status).toBe("loading")); // a file is there now: "no passages" would be wrong
    second.give();
    await ready();
    expect(room.exact!.count).toBe(12);
  });

  it("says why the passages could not be read, and reads them again on request", async () => {
    library.onVectors = () => json({ code: "http_500", message: "The database is asleep.", request_id: "r" }, 500);
    render(<App />);
    await waitFor(() => expect(room.status).toBe("failed"));
    expect(room.error!.message).toBe("The database is asleep.");
    library.onVectors = null;
    act(() => room.retry());
    await ready();
    expect(room.error).toBeNull();
  });

  it("says why the lab could not take them, and tries that again without reading them anew", async () => {
    await open();
    const { lab, data } = room;
    const build = lab!.build.bind(lab);
    const late = held<void>();
    let scan!: Promise<unknown>;
    vi.spyOn(lab!, "build").mockImplementationOnce((request) => (scan = late.promise.then(() => build(request)) as ReturnType<typeof build>));
    vi.spyOn(lab!, "project").mockRejectedValueOnce(new Error("This device does not have enough memory for that."));
    await filesChange({ lease: 30 });
    await waitFor(() => expect(room.status).toBe("failed"));
    await doing(async () => { late.give(); await scan; }); // the exact scan comes after all, with no map to go with it
    expect(room).toMatchObject({ status: "failed", lab: null, exact: null, projection: null, error: { message: "This device does not have enough memory for that." } });
    const reads = vectorsRead();
    act(() => room.retry());
    await ready();
    expect(room.data).not.toBe(data);
    expect(room.exact!.count).toBe(30);
    expect(vectorsRead()).toBe(reads);
  });

  it("does not leave the page waiting when reading was called off", async () => {
    library.onVectors = () => new Promise(() => {});
    render(<App />);
    await waitFor(() => expect(vectorsRead()).toBe(1));
    act(() => vectors.cancel());
    expect(room.status).toBe("failed");
    expect(room.error!.message).toBe("Reading your passages was stopped.");
    library.onVectors = null;
    act(() => room.retry());
    await ready();
  });

  it("is only there inside its provider", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => renderHook(() => useLabRoom())).toThrow("useLabRoom needs a LabRoomProvider around it.");
  });
});

describe("building", () => {
  it("builds with the settings asked for and puts the newest first, each under a name of its own", async () => {
    await open();
    const first = await doing(() => room.build({ kind: "ivf", params: { nlist: 4 } }));
    expect(first).toMatchObject({ name: "Clusters, 4 cells", kind: "ivf", params: { nlist: 4 }, settings: { nprobe: 4 }, count: 50, benchmark: null });
    await doing(() => room.build({ kind: "hnsw" }));
    await doing(() => room.build({ kind: "pq", params: { m: 1 } }));
    await doing(() => room.build({ kind: "ivf", params: { nlist: 4, nprobe: 1 } }));
    expect(names()).toEqual(["Clusters, 4 cells (2)", "Compressed, 1 part", "Graph, 16 links", "Clusters, 4 cells"]);
    expect(room.indexes[3]).toEqual(first);
    expect((await room.lab!.search(first!.id, row(room.data!.vectors, 7), 1)).hits).toHaveLength(1);

    act(() => room.remove(first!.id));
    await doing(() => room.build({ kind: "ivf", params: { nlist: 4 } }));
    expect(names()[0]).toBe("Clusters, 4 cells"); // the name is free again
  });

  it("names every kind after what says most about it, and one of the person's own after its parts", async () => {
    await open();
    const nameOf = async (kind: IndexKind, params: Record<string, number>) => (await doing(() => room.build({ kind, params })))!.name;
    expect(await nameOf("trees", { n_trees: 1 })).toBe("Trees, 1 tree");
    expect(await nameOf("imi", { imi_bits: 2 })).toBe("Two-part clusters, 16 cells");
    expect(await nameOf("ivfhnsw", { nlist: 5 })).toBe("Clusters via a graph, 5 cells");
    expect(await nameOf("sq", { sq_bits: 6 })).toBe("Rounded, 6 bits");
    expect(await nameOf("opq", { m: 1, opq_iters: 0 })).toBe("Rotated + compressed, 1 part");
    expect(await nameOf("lsh", { lsh_bits: 64 })).toBe("Signatures, 64 bits");
    expect(await nameOf("hnswpq", { M: 4 })).toBe("Graph + compressed, 4 links");
    expect(await nameOf("opqivfpq", { nlist: 4, opq_iters: 0 })).toBe("Rotated + clusters + compressed, 4 cells");
    const own = choicesFor({ change: "opq", sort: "ivf", keep: null, visit: "scan" });
    expect(await nameOf("custom", own)).toBe("Your own: rotated + clusters");
    expect(await nameOf("custom", { ...own, nlist: 3 })).toBe("Your own: rotated + clusters (2)");
    expect(await nameOf("custom", choicesFor({ change: null, sort: null, keep: "sq", visit: "graph" }))).toBe("Your own: graph + rounded");
  });

  it("says what is being built and how far it is, and takes one at a time", async () => {
    await open();
    const slow = slowBuild();
    let built: Promise<unknown>;
    act(() => { built = room.build({ kind: "hnsw" }); });
    expect(room.building).toEqual({ kind: "hnsw", progress: 0, turn: false });
    slow.tell(0.427);
    expect(room.building).toEqual({ kind: "hnsw", progress: 0.42, turn: true });
    const drawn = room;
    slow.tell(0.4279); // too little to draw the page again
    expect(room).toBe(drawn);
    await expect(room.build({ kind: "ivf" })).rejects.toThrow("One index is built at a time.");
    expect(room.building).toEqual({ kind: "hnsw", progress: 0.42, turn: true });

    await doing(async () => { slow.end(); await built; });
    expect(room.building).toBeNull();
    expect(names()).toEqual(["Graph, 16 links"]);
  });

  it("gives null for a build that was stopped, and is free for the next", async () => {
    await open();
    slowBuild();
    let built: Promise<unknown>;
    act(() => { built = room.build({ kind: "hnsw" }); });
    act(() => room.stopBuild());
    expect(await doing(() => built)).toBeNull();
    expect(room).toMatchObject({ building: null, indexes: [], status: "ready" });
    await doing(() => room.build({ kind: "ivf" }));
    expect(room.indexes).toHaveLength(1);
  });

  it("stops the lab's own build too", async () => {
    await open();
    let built: Promise<unknown>;
    act(() => { built = room.build({ kind: "ivf" }); });
    act(() => room.stopBuild());
    expect(await doing(() => built)).toBeNull();
    expect(room).toMatchObject({ building: null, indexes: [] });
  });

  it("passes on why a build failed, and is free for the next", async () => {
    await open();
    await expect(doing(() => room.build({ kind: "ivf", params: { nlist: 51 } }))).rejects.toThrow("Cells cannot be more than the number of passages, 50.");
    expect(room).toMatchObject({ building: null, indexes: [], status: "ready" });
    await doing(() => room.build({ kind: "ivf" }));
    expect(room.indexes).toHaveLength(1);
  });

  it("lets go of an index: from the list, the lab and the map", async () => {
    await open();
    const index = await doing(() => room.build({ kind: "ivf" }));
    act(() => room.show({ indexId: index!.id, question }));
    act(() => room.remove(room.exact!.id)); // the exact scan stays: everything is measured against it
    expect(room.indexes).toHaveLength(1);
    expect((await room.lab!.search(room.exact!.id, row(room.data!.vectors, 7), 1)).hits[0].id).toBe(7);
    act(() => room.remove(index!.id));
    expect(room.indexes).toEqual([]);
    expect(room.shown).toEqual({ question: null, indexId: null });
    await expect(room.lab!.search(index!.id, row(room.data!.vectors, 0), 1)).rejects.toThrow("This index is no longer here.");
  });

  it("keeps the latest benchmark of each index, the exact scan's too", async () => {
    await open();
    const a = await doing(() => room.build({ kind: "ivf" }));
    const b = await doing(() => room.build({ kind: "hnsw" }));
    act(() => room.setBenchmark(a!.id, benchmark));
    act(() => room.setBenchmark(room.exact!.id, { ...benchmark, recall: 1 }));
    act(() => room.setBenchmark("gone", benchmark));
    expect(room.indexes.map((index) => [index.id, index.benchmark?.recall])).toEqual([[b!.id, undefined], [a!.id, 0.9]]);
    expect(room.exact!.benchmark!.recall).toBe(1);
    act(() => room.setBenchmark(a!.id, { ...benchmark, recall: 0.5 }));
    expect(room.indexes[1].benchmark!.recall).toBe(0.5);
  });
});

describe("what the map shows", () => {
  it("changes only what it is given", async () => {
    await open();
    expect(room.shown).toEqual({ question: null, indexId: null });
    act(() => room.show({ indexId: "index-9" }));
    act(() => room.show({ question }));
    expect(room.shown).toEqual({ question, indexId: "index-9" });
    act(() => room.show({ indexId: "index-9" }));
    expect(room.shown.question).toBe(question);
    act(() => room.show({ question: null }));
    expect(room.shown).toEqual({ question: null, indexId: "index-9" });
  });

  it("takes a question off when another index is shown, because that one did not find those passages", async () => {
    await open();
    act(() => room.show({ indexId: "index-9", question }));
    act(() => room.show({ indexId: "index-10" }));
    expect(room.shown).toEqual({ question: null, indexId: "index-10" });
    act(() => room.show({ indexId: "index-11", question }));
    expect(room.shown).toEqual({ question, indexId: "index-11" });
  });

  it("has the newest index that has an inside to draw, unless there is a question", async () => {
    await open();
    const ivf = await doing(() => room.build({ kind: "ivf" }));
    expect(room.shown).toEqual({ question: null, indexId: ivf!.id });
    const hnsw = await doing(() => room.build({ kind: "hnsw" }));
    expect(room.shown.indexId).toBe(hnsw!.id);
    await doing(() => room.build({ kind: "pq" })); // codes have no place on a map
    await doing(() => room.build({ kind: "custom", params: choicesFor({ change: null, sort: null, keep: "sq", visit: "scan" }) })); // nor have rounded vectors
    expect(room.shown.indexId).toBe(hnsw!.id);
    act(() => room.show({ indexId: ivf!.id, question }));
    await doing(() => room.build({ kind: "ivfpq" }));
    expect(room.shown).toEqual({ question, indexId: ivf!.id });
    act(() => room.show({ question: null }));
    for (const request of [{ kind: "trees" } as const, { kind: "custom", params: choicesFor({ change: null, sort: "imi", keep: "sq", visit: "scan" }) } as const]) {
      const { id } = (await doing(() => room.build(request)))!;
      expect(room.shown.indexId).toBe(id);
    }
  });
});

describe("going to another room and back", () => {
  it("finds everything as it was, without reading or building anything again", async () => {
    const page = await open();
    const index = await doing(() => room.build({ kind: "ivf" }));
    act(() => room.setBenchmark(index!.id, benchmark));
    act(() => room.show({ indexId: index!.id }));
    const before = room;

    page.rerender(<App away />);
    page.rerender(<App />);
    expect(room).toMatchObject({ status: "ready", shown: { indexId: index!.id } });
    expect(room.lab).toBe(before.lab);
    expect(room.exact).toBe(before.exact);
    expect(room.projection).toBe(before.projection);
    expect(room.indexes).toEqual([{ ...index, benchmark }]);
    expect((await room.lab!.search(index!.id, row(room.data!.vectors, 7), 3)).hits.length).toBeGreaterThan(0);
    expect(vectorsRead()).toBe(1);
  });

  it("goes on with a build meanwhile", async () => {
    const page = await open();
    const slow = slowBuild();
    let built: Promise<unknown>;
    act(() => { built = room.build({ kind: "ivf" }); });
    page.rerender(<App away />);
    page.rerender(<App />);
    expect(room.building).toEqual({ kind: "ivf", progress: 0, turn: false });
    page.rerender(<App away />);
    await doing(async () => { slow.end(); await built; });
    page.rerender(<App />);
    expect(room.building).toBeNull();
    expect(names()).toEqual(["Clusters, 7 cells"]);
  });

  it("keeps everything when the sign-in is only renewed", async () => {
    await open();
    await doing(() => room.build({ kind: "ivf" }));
    const { lab } = room;
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    act(() => signInAs(who.id));
    expect(room).toMatchObject({ status: "ready", lab, indexes: [{ name: "Clusters, 7 cells" }] });
  });

  it("leaves nothing for whoever signs in next", async () => {
    const page = await open();
    const { lab } = room;
    const index = await doing(() => room.build({ kind: "ivf" }));
    page.unmount();
    setToken(null);
    await expect(lab!.search(index!.id, row(room.data!.vectors, 0), 1)).rejects.toThrow();

    someoneNew(who, { diary: 9 });
    render(<App />);
    expect(room).toMatchObject({ status: "loading", data: null, indexes: [], exact: null });
    await ready();
    expect(room.exact!.count).toBe(9);
    expect(gone.dropped).toEqual([]);
  });
});

describe("someone else who signs in over the first person, with the room open", () => {
  /** Nobody signs out: the next one takes the place of the first in the same page. */
  function signInOver(page: ReturnType<typeof render>, files: Files) {
    act(() => { library = someoneNew(who, files); });
    // At once, before the page has heard who it is.
    expect(vectors.data).toBeNull();
    expect(room).toMatchObject({ status: "loading", data: null, projection: null, indexes: [], exact: null, building: null, shown: { question: null, indexId: null } });
    page.rerender(<App />);
  }

  it("sees nothing of the passages and the indexes of the first", async () => {
    const page = await open();
    const { lab } = room;
    const index = await doing(() => room.build({ kind: "ivf" }));
    act(() => room.show({ indexId: index!.id, question }));
    signInOver(page, { diary: 9 });
    await ready();
    expect(room.data!.passages.map(({ doc_id }) => doc_id)).toEqual(Array(9).fill("diary"));
    expect(room).toMatchObject({ indexes: [], exact: { count: 9 }, shown: { question: null, indexId: null } });
    expect(gone.dropped).toEqual([]);
    await expect(lab!.search(index!.id, row(room.data!.vectors, 0), 1)).rejects.toThrow("This index is no longer here.");
  });

  it("does not get the index that was being built for the first", async () => {
    const page = await open();
    const slow = slowBuild();
    let built: Promise<unknown>;
    act(() => { built = room.build({ kind: "ivf" }); });
    slow.tell(0.5);
    signInOver(page, { diary: 9 });
    await ready();
    expect(await doing(() => { slow.end(); return built; })).toBeNull();
    expect(room).toMatchObject({ indexes: [], building: null, exact: { count: 9 }, shown: { indexId: null } });
    expect(gone.dropped).toEqual([]);
  });
});

describe("when the files change", () => {
  it("drops the indexes built over the passages of before, and says which", async () => {
    await open();
    const ivf = await doing(() => room.build({ kind: "ivf", params: { nlist: 6, nprobe: 2 } }));
    await doing(() => room.build({ kind: "hnsw" }));
    act(() => room.show({ indexId: ivf!.id, question }));
    expect(gone.dropped).toEqual([]);

    await filesChange({ lease: 30, pets: 20, keys: 5 });
    expect(room).toMatchObject({ indexes: [], shown: { question: null, indexId: null } });
    expect(gone.dropped.map((index) => index.name)).toEqual(["Graph, 16 links", "Clusters, 6 cells"]);
    await ready();
    expect(room.exact!.count).toBe(55);
    await expect(room.lab!.search(ivf!.id, row(room.data!.vectors, 0), 1)).rejects.toThrow();
    act(() => gone.letGo());
    expect(gone.dropped).toEqual([]);
  });

  it("knows whether it was the files or the model that turns them into vectors", async () => {
    await open();
    await doing(() => room.build({ kind: "ivf" }));
    library.model = "sentence-transformers/multi-qa-MiniLM-L6-cos-v1";
    act(() => room.retry());
    await waitFor(() => expect(gone.dropped).toHaveLength(1));
    expect(gone.changed).toBe("model");
    await ready();
    await filesChange({ lease: 30 });
    expect(gone.changed).toBe("files");
  });

  it("goes on with the passages of before until the new ones are all there", async () => {
    await open();
    await doing(() => room.build({ kind: "ivf" }));
    const { data } = room;
    const second = held<void>();
    library.onVectors = () => second.promise;
    library.files = { lease: 31 };
    act(() => { void ask.refreshLibrary(); });
    await waitFor(() => expect(vectorsRead()).toBe(2));
    expect(room).toMatchObject({ status: "ready", data, indexes: [{ name: "Clusters, 7 cells" }] });
    second.give();
    await waitFor(() => expect(room.exact?.count).toBe(31));
    expect(room.indexes).toEqual([]);
  });

  it("ends a build that is under way, and counts it among what went", async () => {
    await open();
    slowBuild();
    let built: Promise<unknown>;
    act(() => { built = room.build({ kind: "hnsw", params: { M: 8 } }); });
    // The lab's own way of stopping: whatever is asked of it ends when other vectors are loaded.
    const { lab } = room;
    const close = lab!.close.bind(lab);
    vi.spyOn(lab!, "close").mockImplementationOnce(() => { close(); room.stopBuild(); });
    await filesChange({ lease: 40 });
    expect(await doing(() => built)).toBeNull();
    await ready();
    expect(room).toMatchObject({ indexes: [], building: null });
    expect(gone.dropped.map((index) => index.name)).toEqual(["Graph, 8 links"]);
  });

  it("has no place for an index that was finished too late, over the passages of before", async () => {
    await open();
    const slow = slowBuild();
    let built: Promise<unknown>;
    act(() => { built = room.build({ kind: "ivf" }); });
    await filesChange({ lease: 40 });
    await ready();
    expect(await doing(() => { slow.end(); return built; })).toBeNull();
    expect(room).toMatchObject({ indexes: [], building: null, shown: { indexId: null } });
  });

  it("builds them again in one go, in the same order, with settings that fit the passages of now", async () => {
    await open();
    await doing(() => room.build({ kind: "ivf", params: { nlist: 20, nprobe: 9 }, seed: 3 }));
    await doing(() => room.build({ kind: "hnsw", params: { M: 4 } }));
    await filesChange({ lease: 12 });
    await ready();
    await doing(() => gone.buildAgain());
    expect(gone.dropped).toEqual([]);
    expect(room.indexes).toMatchObject([
      { name: "Graph, 4 links", count: 12, params: { M: 4 } },
      { kind: "ivf", count: 12, seed: 3, settings: { nprobe: 9 } },
    ]);
    expect(room.indexes[1].params.nlist).toBeLessThanOrEqual(12); // twenty cells for twelve passages cannot be
  });

  it("builds the person's own again with the same parts", async () => {
    await open();
    const parts = choicesFor({ change: "opq", sort: null, keep: "pq", visit: "graph" });
    await doing(() => room.build({ kind: "custom", params: { ...parts, m: 2, M: 5, opq_iters: 0 } }));
    await doing(() => room.build({ kind: "custom", params: choicesFor({ change: null, sort: "ivf", keep: "sq", visit: "scan" }) }));
    await filesChange({ lease: 12 });
    await ready();
    expect(gone.dropped.map(({ name }) => name)).toEqual(["Your own: clusters + rounded", "Your own: rotated + graph + compressed"]);
    await doing(() => gone.buildAgain());
    expect(room.indexes).toMatchObject([{ name: "Your own: clusters + rounded", count: 12 }, { name: "Your own: rotated + graph + compressed", count: 12, params: { ...parts, m: 2, M: 5 } }]);
  });

  it("leaves the rest to be built again when one of them is stopped", async () => {
    await open();
    await doing(() => room.build({ kind: "ivf" }));
    await doing(() => room.build({ kind: "hnsw" }));
    await filesChange({ lease: 40 });
    await ready();
    slowBuild();
    let again: Promise<void>;
    act(() => { again = gone.buildAgain(); });
    expect(room.building).toEqual({ kind: "ivf", progress: 0, turn: false });
    act(() => room.stopBuild());
    await doing(() => again);
    expect(room.indexes).toEqual([]);
    expect(gone.dropped.map((index) => index.kind)).toEqual(["hnsw", "ivf"]);
    await doing(() => gone.buildAgain());
    expect(room.indexes.map((index) => index.kind)).toEqual(["hnsw", "ivf"]);
  });

  it("counts one that was being built again only once when the files change yet another time", async () => {
    await open();
    await doing(() => room.build({ kind: "ivf" }));
    await filesChange({ lease: 40 });
    await ready();
    slowBuild();
    let again: Promise<void>;
    act(() => { again = gone.buildAgain(); });
    const { lab } = room;
    const close = lab!.close.bind(lab);
    vi.spyOn(lab!, "close").mockImplementationOnce(() => { close(); room.stopBuild(); });
    await filesChange({ lease: 41 });
    await doing(() => again);
    await ready();
    expect(gone.dropped).toHaveLength(1);
  });
});
