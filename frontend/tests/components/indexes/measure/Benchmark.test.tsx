import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Benchmark } from "@/components/indexes/lab/Benchmark";
import { LabRoomContext } from "@/components/indexes/lab/room";
import { setToken } from "@/lib/auth/token";
import { held, json, packed, refusedForNow } from "../../../unit/studyServer";
import { benchmarkOf } from "../madeUp";
import { build, conversation, embedded, has, InRoom, now, ready, someoneNew, vectorsFor, type Who } from "./person";

const who = vi.hoisted((): Who => ({ id: "", library: [], conversations: [] }));
const stress = vi.hoisted(() => ({ on: false }));
vi.mock("@/components/indexes/lab/stressRuns", () => ({ useStressIsOn: () => stress.on }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: { id: who.id } }) }));
vi.mock("@/lib/ask/AskContext", () => ({ useAsk: () => who }));

afterEach(() => {
  vi.useRealTimers();
  stress.on = false;
  cleanup(); // before signing out, which empties the room
  setToken(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const QUESTIONS = ["Who pays for repairs?", "What is a lease?", "How is coffee roasted?", "When is the rent due?", "Who has the keys?", "Is a cat allowed?"];
const asked = () => [conversation(...[...QUESTIONS].reverse())];

const page = <InRoom><Benchmark /></InRoom>;
async function open() {
  const shown = render(page);
  await ready();
  return shown;
}
const button = (name: string) => screen.getByRole("button", { name });
const press = (name: string) => act(async () => { fireEvent.click(button(name)); });
const slider = (name: string) => screen.getByRole("slider", { name });
const toStart = (name: string) => fireEvent.keyDown(slider(name), { key: "Home" });
const says = (text: string | RegExp) => waitFor(() => expect(screen.getByText(text)).toBeInTheDocument());
/** The table as rows of text: a name with what stands under it, and then the numbers. */
const rows = () => within(screen.getByRole("table")).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell").map((cell) => cell.textContent));
const names = () => rows().map(([name]) => name);

/** The lab answers a benchmark at once, with made-up numbers. Returns what it was asked to measure. */
function quick(answer: (id: string, settings: Readonly<Record<string, number>>) => ReturnType<typeof benchmarkOf> = (_, settings) => benchmarkOf({ settings })) {
  return vi.spyOn(now.room.lab!, "benchmark").mockImplementation(async (id, { settings = {} }) => answer(id, settings));
}
/** The lab does not get done with the benchmark number `turn` until it is stopped. */
function stuckAt(turn: number) {
  let calls = 0;
  const signals: AbortSignal[] = [];
  vi.spyOn(now.room.lab!, "benchmark").mockImplementation((_, { settings = {} }, { signal, onProgress } = {}) => {
    if (++calls !== turn) return Promise.resolve(benchmarkOf({ settings }));
    signals.push(signal!);
    onProgress?.(0.5);
    return new Promise((_resolve, reject) => signal!.addEventListener("abort", () => reject(new DOMException("This was stopped.", "AbortError"))));
  });
  return signals;
}

describe("before there is anything to measure", () => {
  it("leaves it to the top of the room to say why, when there are no passages or they cannot be read", async () => {
    someoneNew(who);
    await open();
    const nothing = (status: "empty" | "failed") => render(<LabRoomContext.Provider value={{ ...now.room, status }}><Benchmark /></LabRoomContext.Provider>).container;
    expect(nothing("empty")).toBeEmptyDOMElement();
    expect(nothing("failed")).toBeEmptyDOMElement();
  });

  it("says that the passages are being read", async () => {
    someoneNew(who);
    render(page);
    expect(screen.getByText("Reading your passages")).toBeInTheDocument();
    await ready();
    expect(screen.queryByText("Reading your passages")).not.toBeInTheDocument();
  });

  it("leads to the place where an index is built", async () => {
    someoneNew(who);
    await open();
    expect(screen.getByText(/^There is no index to measure yet\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Choose a kind to build" })).toHaveAttribute("href", "#kinds");
  });

  it("says where the indexes and their numbers went when the files changed", async () => {
    const server = someoneNew(who);
    const { rerender } = await open();
    await build({ kind: "ivf" });
    const { data } = now.room;
    has(who, server, 90);
    rerender(<InRoom><Benchmark /></InRoom>);
    await waitFor(() => expect(now.room.data).not.toBe(data));
    await says(/^Your files changed, so your indexes went, and what was measured of them\./);
  });
});

describe("in a window without room for two columns", () => {
  it("begins with the button and what it asks and costs, and has the settings one press away", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: query === "(max-width: 63.9375rem)", addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList);
    someoneNew(who, 120, asked());
    await open();
    await build({ kind: "ivf" });
    quick();
    const said = screen.getByText(/^With 6 past questions of yours, the 10 nearest passages for each\. They have to become vectors first, which counts as 1 search toward your limit\./);
    const [questions, searches] = ["Questions", "How an index searches"].map((name) => screen.getByText(name));
    for (const [before, after] of [[button("Benchmark"), said], [said, questions], [questions, searches]]) expect(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole("slider")).toBeNull();

    fireEvent.click(questions);
    toStart("How many questions");
    expect(screen.getByText(/^With 1 past question of yours, /)).toBeInTheDocument();
    fireEvent.click(questions);
    await press("Benchmark");
    await says("Measured with 1 past question of yours, the 10 nearest passages for each.");
    fireEvent.click(searches);
    expect(slider("Cells searched")).toBeInTheDocument();
  });
});

describe("the questions", () => {
  it("are the person's own, with what they cost, and cost it once", async () => {
    const server = someoneNew(who, 120, asked());
    await open();
    await build({ kind: "ivf" });
    quick();
    expect(screen.getByRole("radio", { name: "Your past questions" })).toBeChecked();
    expect(screen.getByText(/^They have to become vectors first, which counts as 1 search toward your limit\./)).toBeInTheDocument();
    expect(embedded(server)).toEqual([]);
    // It is there before it has something to say, or a screen reader would miss the first time.
    expect(screen.getByRole("status")).toBeEmptyDOMElement();

    await press("Benchmark");
    await says("Measured 2 of 2, with the exact scan.");
    expect(screen.getByText("They are vectors already, so measuring with them uses no searches.")).toBeInTheDocument();
    expect(screen.getByText("Measured with 6 past questions of yours, the 10 nearest passages for each.")).toBeInTheDocument();
    // With a single index there is nothing to spare.
    expect(screen.queryByRole("button", { name: "Only this index" })).not.toBeInTheDocument();

    await press("Benchmark");
    await says("Measured 2 of 2, with the exact scan.");
    expect(embedded(server)).toEqual([QUESTIONS]);
  });

  it("are passages for someone who has asked nothing, with what that does to recall and the way to ask", async () => {
    const server = someoneNew(who);
    await open();
    await build({ kind: "ivf" });
    const lab = quick();
    expect(screen.getByRole("radio", { name: "Your past questions" })).toBeDisabled();
    expect(screen.getByText(/^A passage finds itself first, so recall comes out higher than with real questions\. This uses no searches\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ask a question" })).toHaveAttribute("href", "/ask");

    await press("Benchmark");
    await says(/^Measured with 50 passages as questions, the 10 nearest passages for each\. A passage finds itself first/);
    expect(embedded(server)).toEqual([]);
    const { questions } = lab.mock.calls[0][1];
    const { data, dim } = now.room.data!.vectors;
    expect(questions.count).toBe(50);
    expect([...questions.data.slice(0, dim)]).toEqual([...data.slice(dim, 2 * dim)]);
  });

  it("are as many as the person wants, and so are the passages to find", async () => {
    someoneNew(who, 120, asked());
    await open();
    await build({ kind: "ivf" });
    const lab = quick();
    toStart("How many questions");
    fireEvent.keyDown(slider("How many questions"), { key: "ArrowRight" });
    toStart("Passages to find");
    await press("Benchmark");
    await says("Measured with 2 past questions of yours, the nearest passage for each.");
    expect(lab.mock.calls[0][1]).toMatchObject({ k: 1, questions: { count: 2 } });
    expect(lab.mock.calls[0][1].truth.map((hits) => hits.length)).toEqual([1, 1]);
  });

  it("can be read, each with its recall once there is one", async () => {
    someoneNew(who, 120, asked());
    await open();
    await build({ kind: "ivf" });
    quick((_, settings) => ({ ...benchmarkOf({ settings }), recallPerQuestion: [1, 0.9, 0.8, 0.7, 0.6, 0.5] }));
    const listed = () => within(screen.getByRole("dialog", { name: "The 6 questions" })).getAllByRole("listitem").map((one) => one.textContent);
    await press("See the questions");
    expect(listed()).toEqual(QUESTIONS);
    await press("See the questions");

    await press("Benchmark");
    await says("Measured 2 of 2, with the exact scan.");
    await press("See the questions");
    expect(screen.getByText("Beside each, the recall of Clusters, 11 cells.")).toBeInTheDocument();
    expect(listed()[1]).toBe("What is a lease?90%");
  });

  it("can be read when they are passages, each by its file and how it begins", async () => {
    someoneNew(who);
    await open();
    await build({ kind: "ivf" });
    toStart("How many questions");
    await press("See the questions");
    expect(within(screen.getByRole("dialog", { name: "The question" })).getByRole("listitem")).toHaveTextContent("Handbook, passage 21: How passage 60 begins.");
  });
});

describe("a run", () => {
  it("measures the exact scan and then every index, and shows them in a chart and a table", async () => {
    someoneNew(who, 120, asked());
    await open();
    await build({ kind: "ivf" });
    await build({ kind: "hnsw" });
    const lab = vi.spyOn(now.room.lab!, "benchmark");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    await press("Benchmark");
    await says("Measured 3 of 3, with the exact scan.");

    const { exact, indexes } = now.room;
    expect(lab.mock.calls.map(([id]) => id)).toEqual([exact!.id, ...indexes.map(({ id }) => id)]);
    expect(exact!.benchmark!.recall).toBe(1);
    expect(indexes.every(({ benchmark }) => benchmark!.recallPerQuestion.length === 6)).toBe(true);

    expect(screen.getByRole("figure", { name: "Recall against time per question" })).toBeInTheDocument();
    expect(rows()).toHaveLength(3);
    const [name, recall, time, compared, slow, perSecond, size, built] = rows().find(([one]) => one!.startsWith("Exact scan"))!;
    expect([recall, compared, size, built]).toEqual(["100%", "all 120", "none", "none"]);
    for (const timed of [time, slow]) expect(timed).toMatch(/ ms(about the same)?$/); // so few passages take all of them hardly any time
    expect(perSecond).toMatch(/^[\d,]+$/);
    expect(name).toMatch(/^Exact scan/);
    // How the clock was read is there for whoever asks what the numbers mean.
    expect(screen.queryByText(/Timed on this device\./)).not.toBeInTheDocument();
    await press("What the numbers mean");
    expect(within(screen.getByRole("dialog", { name: "What the numbers mean" })).getByText(/^Timed on this device\./)).toBeInTheDocument();
  });

  it("says once, above the numbers, what came out and that a scan of so few passages is instant", async () => {
    someoneNew(who, 26, asked());
    await open();
    await build({ kind: "ivf" });
    quick((id, settings) => benchmarkOf({ settings, median: id === now.room.exact!.id ? 0.06 : 0.022 }));
    await press("Benchmark");
    await says("Best trade: the exact scan");
    expect(screen.getByText(/^It takes 0\.06\sms a question, which is already instant\. With 26 passages every index here finds everything, and none is even a tenth of a millisecond faster\.$/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to the stress test" })).toHaveAttribute("href", "#stress-test");
    expect(screen.queryByText(/times as fast/)).not.toBeInTheDocument();
  });

  it("keeps the figure, which stays in sight, out of the box that the table is in, so that it never lies over it", async () => {
    someoneNew(who, 26, asked());
    await open();
    await build({ kind: "ivf" });
    quick((id, settings) => benchmarkOf({ settings, median: id === now.room.exact!.id ? 0.06 : 0.022 }));
    await press("Benchmark");
    await says("Best trade: the exact scan");
    // What sticks does so for as long as the box around it is in the window. The table, and the way to the stress test
    // that the figure once covered, are under that box and not in it.
    const figure = screen.getByRole("link", { name: "Go to the stress test" }).closest('[class*="sticky"]')!;
    expect(figure.parentElement).toHaveClass("grid");
    expect(figure.parentElement).not.toContainElement(screen.getByRole("table"));
  });

  it("prints no count above the number of passages", async () => {
    someoneNew(who, 26, asked());
    await open();
    for (const kind of ["ivf", "trees", "pq", "hnsw", "lsh"] as const) await build({ kind });
    await press("Benchmark");
    await says("Measured 6 of 6, with the exact scan.");
    for (const [name, , , compared] of rows()) {
      expect(compared, name!).toMatch(/^(all 26|\d+)$/);
      for (const count of name!.matchAll(/(\d+) (?:candidates|re-checked)/g)) expect(Number(count[1]), name!).toBeLessThanOrEqual(26);
      if (compared !== "all 26") expect(Number(compared)).toBeLessThan(26);
    }
  });

  it("starts by time, draws the column it goes by, and can be put in another order", async () => {
    someoneNew(who, 120, asked());
    await open();
    const [clusters, graph] = [await build({ kind: "ivf" }), await build({ kind: "hnsw" })];
    const numbers: Record<string, { recall: number; median: number } | undefined> = { [clusters.id]: { recall: 0.7, median: 0.1 }, [graph.id]: { recall: 0.98, median: 0.2 } };
    quick((id, settings) => benchmarkOf({ settings, ...(numbers[id] ?? { median: 0.5 }) }));
    await press("Benchmark");
    await says("Measured 3 of 3, with the exact scan.");
    const [fast, best] = ["Clusters, 11 cells5 searched", "Graph, 16 links40 candidatesBest trade"];
    expect(names()).toEqual([fast, best, "Exact scan"]);
    /** How long each bar is, and in which column they are. */
    const bars = () => within(screen.getByRole("table")).getAllByRole("cell").flatMap((cell) => {
      const bar = cell.querySelector<HTMLElement>("[aria-hidden][style*=width]");
      return bar ? [[(cell as HTMLTableCellElement).cellIndex, bar.style.width]] : [];
    });
    expect(bars()).toEqual([[2, "20%"], [2, "40%"], [2, "100%"]]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Recall" })); });
    expect(names()).toEqual(["Exact scan", best, fast]);
    expect(bars()).toEqual([[1, "100%"], [1, "98%"], [1, "70%"]]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Index" })); });
    expect(bars()).toEqual([]);
  });

  it("explains its numbers", async () => {
    someoneNew(who, 120, asked());
    await open();
    await build({ kind: "ivf" });
    quick();
    await press("Benchmark");
    await says("Measured 2 of 2, with the exact scan.");
    await press("What the numbers mean");
    const meanings = within(screen.getByRole("dialog", { name: "What the numbers mean" })).getAllByRole("term").map((term) => term.textContent);
    expect(meanings).toHaveLength(7);
    expect(meanings[3]).toBe("Time for the slow ones 95th percentile (p95)");
  });

});

describe("another setting", () => {
  it("is measured without building again, beside the one before, and says what it moved", async () => {
    const server = someoneNew(who, 120, asked());
    await open();
    await build({ kind: "hnsw" });
    const clusters = await build({ kind: "ivf" });
    // Shares of 1,000, as `benchmarkOf` takes them: 20 and 45 of 120.
    const lab = quick((_, settings) => benchmarkOf({ settings, recall: settings.nprobe === 1 ? 0.6 : 0.9, compared: settings.nprobe === 1 ? 1000 / 6 : 375 }));
    expect(screen.queryByRole("button", { name: "Only this index" })).not.toBeInTheDocument();
    await press("Benchmark");
    await says("Measured 3 of 3, with the exact scan.");
    lab.mockClear();

    toStart("Cells searched");
    await press("Only this index");
    await says("Measured again.");
    expect(lab.mock.calls.map(([id, { settings }]) => [id, settings])).toEqual([[clusters.id, { nprobe: 1 }]]);
    expect(names().filter((name) => name!.startsWith("Clusters")).sort()).toEqual(["Clusters, 11 cells1 searched", "Clusters, 11 cells5 searched"]);
    expect(screen.getByText("Cells searched 1 instead of 5: recall went from 90% to 60%, time per question is still 1 ms, and passages compared went from 45 to 20.")).toBeInTheDocument();
    expect(now.room.indexes[0]).toMatchObject({ id: clusters.id, settings: { nprobe: 5 }, benchmark: { settings: { nprobe: 1 } } });
    expect(embedded(server)).toHaveLength(1);
  });

  it("belongs to one index: the others keep theirs", async () => {
    someoneNew(who, 120, asked());
    await open();
    const [clusters, graph] = [await build({ kind: "ivf" }), await build({ kind: "hnsw" })];
    const lab = quick();
    fireEvent.change(screen.getByRole("combobox", { name: "Index" }), { target: { value: clusters.id } });
    toStart("Cells searched");
    fireEvent.change(screen.getByRole("combobox", { name: "Index" }), { target: { value: graph.id } });
    expect(screen.queryByRole("slider", { name: "Cells searched" })).not.toBeInTheDocument();
    await press("Benchmark");
    await says("Measured 3 of 3, with the exact scan.");
    expect(Object.fromEntries(lab.mock.calls.map(([id, { settings }]) => [id, settings]))).toEqual({ [now.room.exact!.id]: {}, [clusters.id]: { nprobe: 1 }, [graph.id]: graph.settings });
  });

  it("other questions measure all again, and until then the old numbers say what they were measured with", async () => {
    someoneNew(who, 120, asked());
    await open();
    await build({ kind: "hnsw" });
    await build({ kind: "ivf" });
    quick();
    await press("Benchmark");
    await says("Measured 3 of 3, with the exact scan.");
    expect(button("Only this index")).toBeInTheDocument();
    expect(screen.queryByText(/^You have changed the questions since\./)).not.toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByRole("radio", { name: "Your passages" })); });
    expect(screen.getByText(/^You have changed the questions since\./)).toBeInTheDocument();
    expect(screen.getByText(/^Measured with 6 past questions of yours/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Only this index" })).not.toBeInTheDocument();

    await press("Benchmark");
    await says(/^Measured with 50 passages as questions/);
    await waitFor(() => expect(screen.queryByText(/^You have changed the questions since\./)).not.toBeInTheDocument());
  });
});

describe("while a run goes on", () => {
  it("says how far it is, and stops when told to, with what it has", async () => {
    someoneNew(who, 120, asked());
    await open();
    await build({ kind: "hnsw" });
    await build({ kind: "ivf" });
    const signals = stuckAt(2);
    button("Benchmark").focus();
    const pressed = button("Benchmark");
    await press("Benchmark");
    await says("Measuring Clusters, 11 cells");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
    // It is the same button, so the keyboard is still on it.
    expect(button("Stop")).toBe(pressed);
    expect(pressed).toHaveFocus();

    await press("Stop");
    await says("Stopped after 1 of 3. What was measured stays.");
    expect(signals[0].aborted).toBe(true);
    expect(button("Benchmark")).toHaveFocus();
    expect(now.room.exact!.benchmark).not.toBeNull();
    expect(names()).toEqual(["Exact scan", "Clusters, 11 cellsNot measured with these questions", "Graph, 16 linksNot measured with these questions"]);
  });

  it("can be stopped while the questions become vectors", async () => {
    const server = someoneNew(who, 120, asked());
    await open();
    await build({ kind: "ivf" });
    server.onEmbed = () => held<Response>().promise;
    await press("Benchmark");
    await says("Turning the questions into vectors: 0 of 6");
    await press("Stop");
    expect(server.sent.at(-1)!.signal!.aborted).toBe(true);
  });

  it("is not stopped by the second half of a double click, nor started twice", async () => {
    someoneNew(who, 120, asked());
    await open();
    await build({ kind: "ivf" });
    const signals = stuckAt(2);
    const pressed = button("Benchmark");
    // Until 200 milliseconds have gone by the button does not stop yet, and here they go by only when the test says so.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => { fireEvent.click(pressed, { detail: 1 }); });
    await act(async () => { fireEvent.click(pressed, { detail: 1 }); });
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(screen.getByRole("progressbar", { name: "Measuring Clusters, 11 cells" })).toBeInTheDocument();
    await act(async () => { fireEvent.click(pressed, { detail: 2 }); });
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);
  });

  it("can still be stopped after the questions were changed", async () => {
    someoneNew(who, 120, asked());
    await open();
    await build({ kind: "hnsw" });
    await build({ kind: "ivf" });
    quick();
    await press("Benchmark");
    await says("Measured 3 of 3, with the exact scan.");
    stuckAt(1);
    await press("Only this index");
    await says("Measuring Clusters, 11 cells");
    expect(screen.queryByText("Measured 3 of 3, with the exact scan.")).not.toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("radio", { name: "Your passages" })); });
    await press("Stop");
    await says("Stopped before anything was measured.");
  });

  it("says that it waits while an index is being built", async () => {
    someoneNew(who, 120, asked());
    await open();
    await build({ kind: "ivf" });
    const { lab } = now.room;
    const trueHits = lab!.trueHits.bind(lab);
    const turn = held<void>();
    vi.spyOn(lab!, "trueHits").mockImplementation(async (...given) => { await turn.promise; return trueHits(...given); });
    vi.spyOn(lab!, "benchmark").mockImplementation(() => new Promise(() => {}));
    vi.spyOn(lab!, "build").mockImplementation(() => new Promise(() => {}));
    await act(async () => { void now.room.build({ kind: "hnsw" }); });
    await press("Benchmark");
    await says("Waiting until the new index is built. The true nearest come next.");
    // How long that takes is not known.
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
    await act(async () => { turn.give(); });
    await says("Waiting until the new index is built. Exact scan comes next.");
  });

  it("says that it waits for the stress test, and what comes next", async () => {
    stress.on = true;
    someoneNew(who, 120, asked());
    await open();
    await build({ kind: "ivf" });
    vi.spyOn(now.room.lab!, "benchmark").mockImplementation(() => new Promise(() => {}));
    await press("Benchmark");
    await says("Waiting for the stress test. Exact scan comes next.");
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
  });

  it("passes over an index that is removed before its turn or during it", async () => {
    someoneNew(who, 120, asked());
    await open();
    await build({ kind: "pq" });
    const clusters = await build({ kind: "ivf" });
    const graph = await build({ kind: "hnsw" });
    const measuring = held<void>();
    const lab = vi.spyOn(now.room.lab!, "benchmark").mockImplementation(async (id, { settings = {} }) => {
      if (id !== graph.id) return benchmarkOf({ settings });
      await measuring.promise;
      throw new DOMException("This was stopped.", "AbortError");
    });
    await press("Benchmark");
    await says("Measuring Graph, 16 links");
    await act(async () => { now.room.remove(graph.id); now.room.remove(clusters.id); measuring.give(); });
    await says("Measured 2 of 4, with the exact scan.");
    expect(lab.mock.calls.map(([id]) => id)).not.toContain(clusters.id);
    expect(names()).toHaveLength(2);
  });

  it("says nothing when the only one it was to measure is removed", async () => {
    someoneNew(who, 120, asked());
    await open();
    await build({ kind: "pq" });
    const clusters = await build({ kind: "ivf" });
    quick();
    await press("Benchmark");
    await says("Measured 3 of 3, with the exact scan.");
    const measuring = held<void>();
    vi.spyOn(now.room.lab!, "benchmark").mockImplementation(async () => { await measuring.promise; throw new DOMException("This was stopped.", "AbortError"); });
    await press("Only this index");
    await says("Measuring Clusters, 11 cells");
    await act(async () => { now.room.remove(clusters.id); measuring.give(); });
    await waitFor(() => expect(button("Benchmark")).toBeInTheDocument());
    expect(screen.queryByText("Measured again.")).not.toBeInTheDocument();
  });

  it("ends with the section: nothing is measured for a page that is gone", async () => {
    someoneNew(who, 120, asked());
    const { unmount } = await open();
    await build({ kind: "ivf" });
    const signals = stuckAt(1);
    await press("Benchmark");
    unmount();
    expect(signals[0].aborted).toBe(true);
  });
});

describe("a run that fails", () => {
  it("says why in the server's words, and tries again", async () => {
    const server = someoneNew(who, 120, asked());
    await open();
    await build({ kind: "ivf" });
    quick();
    server.onEmbed = () => refusedForNow();
    await press("Benchmark");
    await says("The benchmark did not finish");
    expect(screen.getByRole("alert")).toHaveTextContent("Too many searches. Try again in 20 seconds.");

    server.onEmbed = null;
    await press("Try again");
    await says("Measured 2 of 2, with the exact scan.");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("measures nothing with a question whose vector did not come whole, and says which one", async () => {
    const server = someoneNew(who, 120, asked());
    await open();
    await build({ kind: "ivf" });
    const lab = quick();
    server.onEmbed = (texts) => json({ ...vectorsFor(texts), dimension: 8, vectors_b64: packed(texts.map(() => Array.from({ length: 8 }, () => 0.5))) });
    await press("Benchmark");
    await says("The benchmark did not finish");
    expect(screen.getByRole("alert")).toHaveTextContent("No whole vector came for the question “Who pays for repairs?”, so nothing can be measured with it. Try again.");
    expect(lab).not.toHaveBeenCalled();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("says when an index cannot be searched as it is set, and keeps what was measured before it", async () => {
    someoneNew(who, 120, asked());
    await open();
    const clusters = await build({ kind: "ivf" });
    const { lab } = now.room;
    const benchmark = lab!.benchmark.bind(lab);
    vi.spyOn(lab!, "benchmark").mockImplementation((id, request, run) => benchmark(id, id === clusters.id ? { ...request, settings: { nprobe: NaN } } : request, run));
    await press("Benchmark");
    await says("The benchmark did not finish");
    expect(screen.getByRole("alert")).toHaveTextContent("Cells searched must be a number.");
    expect(names()).toEqual(["Exact scan", "Clusters, 11 cellsNot measured with these questions"]);
    expect(screen.getByText("Nothing to compare yet")).toBeInTheDocument();
  });

  it("reads the passages again when the server has another model now", async () => {
    const server = someoneNew(who, 120, asked());
    await open();
    await build({ kind: "ivf" });
    server.onEmbed = (texts) => json(vectorsFor(texts, "another-model"));
    await press("Benchmark");
    await says(/^The server turns text into vectors with another model now/);
    const reads = () => server.sent.filter(({ path }) => path === "/api/v1/lab/vectors").length;
    expect(reads()).toBe(1);
    await press("Try again");
    await waitFor(() => expect(reads()).toBe(2));
  });
});

describe("after a look at another room", () => {
  it("the numbers and the questions they were measured with are still there", async () => {
    someoneNew(who, 120, asked());
    const { unmount } = await open();
    await build({ kind: "ivf" });
    quick();
    toStart("How many questions");
    toStart("Passages to find");
    toStart("Cells searched");
    await press("Benchmark");
    await says("Measured 2 of 2, with the exact scan.");
    unmount();

    render(page);
    expect(screen.getByText("Measured with 1 past question of yours, the nearest passage for each.")).toBeInTheDocument();
    expect(slider("Passages to find")).toHaveValue("1");
    expect(slider("Cells searched")).toHaveAttribute("aria-valuetext", "1");
    expect(screen.queryByText(/^You have changed the questions since\./)).not.toBeInTheDocument();
    expect(names()).toHaveLength(2);
  });

  it("an index built since then stands beside them without numbers", async () => {
    someoneNew(who, 120, asked());
    await open();
    await build({ kind: "ivf" });
    quick();
    await press("Benchmark");
    await says("Measured 2 of 2, with the exact scan.");
    await build({ kind: "hnsw" });
    expect(names()).toContain("Graph, 16 linksNot measured with these questions");
  });
});
