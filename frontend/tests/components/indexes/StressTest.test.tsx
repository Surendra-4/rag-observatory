import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { StressTest } from "@/components/indexes/lab/StressTest";
import { ToastProvider } from "@/components/ui/Toast";
import { setToken } from "@/lib/auth/token";
import type { Lab } from "@/lib/lab/client";
import { OWN_WORDS } from "@/lib/learn/parts";
import { count as countUse } from "@/lib/usage";
import { HeldLab } from "./heldLab";

const lab = vi.hoisted(() => ({ make: null as (() => Lab) | null }));
vi.mock("@/lib/lab/client", () => ({ createLab: () => lab.make!() }));
vi.mock("@/lib/usage", async (original) => ({ ...(await original<typeof import("@/lib/usage")>()), count: vi.fn() }));

let labs: HeldLab[];
let seen: DocumentVisibilityState;

const openTab = ({ holdsUp }: { holdsUp?: boolean } = {}) => render(<ToastProvider><StressTest holdsUp={holdsUp} /></ToastProvider>);

const choose = (group: string, name: string) => fireEvent.click(within(screen.getByRole("radiogroup", { name: group })).getByRole("radio", { name }));
const count = (name: string) => within(screen.getByRole("radiogroup", { name: "How many vectors" })).getByRole("radio", { name });
const pick = (name: string | RegExp) => screen.getByRole("checkbox", { name });
const start = () => screen.getByRole("button", { name: "Start the stress test" });
const cost = () => screen.getByText(/of memory on this device/).textContent;
/** One index in "Step by step". */
const step = (name: string) => screen.getByRole("button", { name }).closest("li")!;
const show = (state: DocumentVisibilityState) => {
  seen = state;
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
};
const onPhone = () => vi.stubGlobal("screen", { width: 412, height: 915 });

beforeEach(() => {
  labs = [];
  lab.make = () => {
    labs.push(new HeldLab());
    return labs[labs.length - 1];
  };
  seen = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => seen);
});
afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  await act(async () => setToken(null)); // which leaves nothing of any test
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("before it starts", () => {
  test("it says that the vectors are made up and say nothing about somebody’s files", () => {
    openTab();
    expect(screen.getByText(/The vectors are made up on this device, so the results say nothing about your files\./)).toBeInTheDocument();
    expect(labs).toHaveLength(0);
  });

  test("it says that the page will stand still where the browser cannot build in the background, once that is known", async () => {
    const warning = () => screen.queryByText("The page will not respond while an index is built, and “Stop” waits until that one is done.");
    openTab({ holdsUp: true });
    expect(warning()).toBeInTheDocument();
    cleanup();

    openTab();
    expect(warning()).toBeNull();
    fireEvent.click(start());
    labs[0].onPageThread = true; // as the lab finds when it starts
    await labs[0].finish(2);
    expect(warning()).toBeInTheDocument();
  });

  test("it says what each size takes, and larger ones take more", () => {
    openTab();
    const small = cost();
    expect(small).toMatch(/^This takes about .+ and about \d+0 MB of memory on this device\./);
    choose("How many vectors", "100,000");
    expect(cost()).toMatch(/^This takes about \d+ minutes and about \d+0 MB/);
    expect(cost()).not.toBe(small);
  });

  test("leaving an index out makes it shorter, and it is not built", async () => {
    openTab();
    choose("How many vectors", "100,000");
    const all = cost();
    fireEvent.click(pick(/^Graph HNSW$/));
    expect(cost()).not.toBe(all);
    fireEvent.click(start());
    await labs[0].finishAll();
    expect(labs[0].builds.map(({ kind }) => kind)).toEqual(["flat", "ivf", "pq", "ivfpq"]);
  });

  test("it offers every index under the idea it rests on, with the first ones ticked", () => {
    openTab();
    const all = screen.getByRole("group", { name: "Which indexes to build" });
    const groups = within(all).getAllByRole("heading", { level: 4 }).map((heading) => [
      heading.textContent, [...heading.parentElement!.querySelectorAll("li")].map((row) => [row.querySelector("bdi")!.textContent, row.querySelector("input")?.checked]),
    ]);
    expect(groups).toEqual([
      ["Compare with every vector", [["Exact scan", undefined]]],
      ["Search only a part", [["Clusters", true], ["Trees", false], ["Two-part clusters", false], ["Clusters via a graph", false]]],
      ["Follow links", [["Graph", true]]],
      ["Keep less of each vector", [["Rounded", false], ["Compressed", true], ["Rotated + compressed", false], ["Signatures", false]]],
      ["Combine ideas", [["Clusters + compressed", true], ["Graph + compressed", false], ["Rotated + clusters + compressed", false]]],
      ["Put together your own", [["Your own", false]]],
    ]);
  });

  test("another one that is ticked says what it takes, makes the test longer, and is built in its place", async () => {
    openTab();
    choose("How many vectors", "100,000");
    const before = cost();
    const row = pick(/^Trees/).closest("li")!;
    expect(within(row).queryByRole("button")).toBeNull();
    fireEvent.click(pick(/^Trees/));
    expect(row).toHaveTextContent(/^TreesAnnoySettings of Trees$/); // still one line
    fireEvent.click(screen.getByRole("button", { name: "Settings of Trees" }));
    expect(within(row).getByText(/^Builds in about \d+ (seconds|minutes?)\.$/)).toBeInTheDocument();
    expect(cost()).not.toBe(before);
    fireEvent.click(start());
    await labs[0].finishAll();
    expect(labs[0].builds.map(({ kind }) => kind)).toEqual(["flat", "ivf", "trees", "hnsw", "pq", "ivfpq"]);
    expect(labs[0].builds[2].params).toMatchObject({ leaf_size: 32 });
  });

  test("the way to start it comes right after the two sizes, before the kinds", () => {
    openTab();
    const inOrder = [screen.getByRole("radiogroup", { name: "Numbers in each vector" }), screen.getByText(/of memory on this device/), start(), screen.getByRole("group", { name: "Which indexes to build" })];
    for (const [i, one] of inOrder.slice(1).entries()) expect(inOrder[i].compareDocumentPosition(one) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("the exact scan is always there, and one other index has to be", () => {
    openTab();
    expect(screen.queryByRole("checkbox", { name: /Exact scan/ })).toBeNull();
    for (const name of [/^Clusters IVF$/, /^Graph HNSW$/, /^Compressed/, /^Clusters \+ compressed/]) fireEvent.click(pick(name));
    expect(start()).toBeDisabled();
    expect(screen.getByText("Choose at least one index beside the exact scan.")).toBeInTheDocument();
    fireEvent.click(pick(/^Graph HNSW$/));
    expect(start()).toBeEnabled();
  });

  test("the vectors somebody chose are the ones that are made", () => {
    openTab();
    choose("How many vectors", "50,000");
    choose("Numbers in each vector", "128");
    fireEvent.click(start());
    expect(labs[0].madeUp).toMatchObject({ count: 50_000, dim: 128 });
  });

  test("a changed setting is the one that is built", async () => {
    openTab();
    fireEvent.click(screen.getByRole("button", { name: "Settings of Compressed" }));
    const slider = screen.getByRole("slider", { name: "Passages re-checked" });
    fireEvent.keyDown(slider, { key: "Home" });
    expect(slider).toHaveAttribute("aria-valuetext", "0");
    fireEvent.click(start());
    await labs[0].finishAll();
    expect(labs[0].builds.find(({ kind }) => kind === "pq")?.params).toMatchObject({ rerank: 0 });
    expect(labs[0].builds.find(({ kind }) => kind === "ivfpq")?.params).toMatchObject({ rerank: 100 });
  });

  test("a setting that another one rules out keeps the test from starting, and it says whose it is", () => {
    openTab();
    fireEvent.click(screen.getByRole("button", { name: "Settings of Clusters" }));
    fireEvent.keyDown(screen.getByRole("slider", { name: "Cells searched" }), { key: "End" });
    fireEvent.keyDown(screen.getByRole("slider", { name: "Cells" }), { key: "Home" });
    expect(start()).toBeDisabled();
    expect(screen.getByText("A setting of Clusters cannot be used as it is. Open its settings to see why.")).toBeInTheDocument();
    fireEvent.click(pick(/^Clusters IVF$/));
    expect(start()).toBeEnabled();
  });
});

describe("an index someone puts together", () => {
  const own = () => pick(/^Your own/).closest("li")!;
  const openOwn = () => {
    openTab();
    fireEvent.click(pick(/^Your own/));
    fireEvent.click(screen.getByRole("button", { name: "Settings of Your own" }));
  };
  const part = (station: string, choice: string) => {
    const select = within(own()).getByRole("combobox", { name: station });
    fireEvent.change(select, { target: { value: within(select).getByRole<HTMLOptionElement>("option", { name: choice }).value } });
  };

  test("has a choice for each of its parts, and is called after them wherever it is named", async () => {
    openOwn();
    expect(pick("Your own: clusters + rounded")).toBeChecked();
    expect(within(own()).queryByRole("slider", { name: "Links per passage" })).toBeNull();
    part("Sorting", "One pile");
    part("Visit", "Follow a graph (HNSW)");
    expect(pick("Your own: graph + rounded")).toBeChecked();
    expect(within(own()).getByRole("slider", { name: "Links per passage" })).toBeInTheDocument();
    for (const name of [/^Clusters IVF$/, /^Graph HNSW$/, /^Compressed/, /^Clusters \+ compressed/]) fireEvent.click(pick(name));
    fireEvent.click(start());
    Object.assign(labs[0].outcomes, { custom: { ...labs[0].outcomes.hnsw, ms: 0.9 } });
    await labs[0].finish(4);
    expect(labs[0].builds[1]).toMatchObject({ kind: "custom", params: { change: 0, sort: 0, keep: 1, visit: 1, sq_bits: 8, M: 16 } });
    expect(labs[0].builds[1].params).not.toHaveProperty("nlist");
    // With what FAISS calls it beside its name.
    expect(step("Your own: graph + rounded")).toHaveTextContent("HNSW16,SQ8,Refine(Flat)");
    await labs[0].finishAll();
    expect(within(screen.getByRole("table", { name: /^Every index over/ })).getByText("Your own: graph + rounded")).toBeInTheDocument();
  });

  test("does not start with two parts that do not go together, and says why where they are chosen", () => {
    openOwn();
    part("Visit", "Follow a graph (HNSW)");
    expect(start()).toBeDisabled();
    expect(screen.getByText("A setting of Your own cannot be used as it is. Open its settings to see why.")).toBeInTheDocument();
    expect(within(own()).getByRole("combobox", { name: "Sorting" })).toHaveAccessibleDescription(expect.stringContaining("it cannot be combined with cells"));
  });

  test("does not start without any part, because that is the exact scan again", () => {
    openOwn();
    part("Sorting", "One pile");
    part("Short form", "Whole vectors (Flat)");
    expect(start()).toBeDisabled();
    expect(screen.getByText(`Your own: ${OWN_WORDS.exactScan}`)).toBeInTheDocument();
  });
});

describe("on a phone", () => {
  test("the sizes that take too much memory cannot be chosen, and it says why", () => {
    onPhone();
    openTab();
    expect(screen.getByText("A phone’s browser closes a page that takes too much memory. A computer can do all of them.")).toBeInTheDocument();
    expect(count("20,000")).toBeEnabled();
    expect(count("100,000")).toBeDisabled();
  });

  test("shorter vectors leave room for more of them, and going back to longer ones brings a size that fits", () => {
    onPhone();
    openTab();
    choose("Numbers in each vector", "128");
    expect(count("50,000")).toBeEnabled();
    choose("How many vectors", "50,000");
    choose("Numbers in each vector", "384");
    expect(count("20,000")).toHaveAttribute("aria-checked", "true");
  });

  test("an index that needs more memory than others is left out until the vectors are shorter", () => {
    onPhone();
    openTab();
    expect(pick(/^Rotated \+ compressed/)).toBeDisabled();
    const why = "Those that are dimmed need more memory than a phone can spare at this size.";
    expect(screen.getByText(why)).toBeInTheDocument(); // once, for all of them
    choose("Numbers in each vector", "128");
    expect(pick(/^Rotated \+ compressed/)).toBeEnabled();
    expect(screen.queryByText(why)).toBeNull();
    fireEvent.click(pick(/^Rotated \+ compressed/));
    choose("Numbers in each vector", "384");
    expect(pick(/^Rotated \+ compressed/)).not.toBeChecked();
  });

  test("a computer has every size and no such note", () => {
    openTab();
    for (const name of ["20,000", "50,000", "100,000"]) expect(count(name)).toBeEnabled();
    expect(screen.queryByText(/closes a page/)).toBeNull();
  });
});

describe("while it runs", () => {
  test("it says what is being done and how far it is, and that other builds wait", async () => {
    openTab();
    fireEvent.click(start());
    expect(screen.getByRole("progressbar", { name: "Making 20,000 vectors" })).toBeInTheDocument();
    await labs[0].finish(4);
    await labs[0].progress(0.43);
    expect(screen.getByRole("progressbar", { name: "Clusters, 2 of 5: being built" })).toHaveAttribute("aria-valuenow", "43");
    expect(within(step("Clusters")).getByText("43% built.")).toBeInTheDocument();
    expect(screen.getByText(/Until the test is over, your own indexes further up wait for their turn\./)).toBeInTheDocument();
    await labs[0].finish();
    await labs[0].progress(0.5);
    expect(screen.getByRole("progressbar", { name: "Clusters, 2 of 5: being measured" })).toHaveAttribute("aria-valuenow", "50");
  });

  test("it says so when another index in this tab goes first", async () => {
    openTab();
    vi.useFakeTimers();
    fireEvent.click(start());
    await labs[0].finish(2);
    await act(() => vi.advanceTimersByTimeAsync(1300));
    const bar = screen.getByRole("progressbar", { name: "Exact scan, 1 of 5: waiting for another index in this tab to be built or measured" });
    expect(bar).not.toHaveAttribute("aria-valuenow");
    expect(within(step("Exact scan")).getByText("Another index in this tab is being built or measured first.")).toBeInTheDocument();
  });

  test("it says so as well when something else goes before its vectors", async () => {
    openTab();
    vi.useFakeTimers();
    fireEvent.click(start());
    expect(within(step("Make 20,000 vectors")).getByText("This takes a moment.")).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(1300));
    expect(screen.getByRole("progressbar", { name: "20,000 vectors: waiting for another index in this tab to be built or measured" })).toBeInTheDocument();
    expect(within(step("Make 20,000 vectors")).getByText("Another index in this tab is being built or measured first.")).toBeInTheDocument();
    await labs[0].progress(0);
    expect(screen.getByRole("progressbar", { name: "Making 20,000 vectors" })).toBeInTheDocument();
  });

  test("a screen reader is told that it has started", () => {
    openTab();
    fireEvent.click(start());
    expect(screen.getByText("The stress test has started.").closest("[role=status]")).not.toBeNull();
  });

  test("nothing about it can be changed", () => {
    openTab();
    fireEvent.click(start());
    expect(count("50,000")).toBeDisabled();
    expect(pick(/^Graph HNSW$/)).toBeDisabled();
  });

  test("Stop ends it, and what was measured stays", async () => {
    openTab();
    fireEvent.click(start());
    await labs[0].finish(6);
    await labs[0].progress(0.61);
    screen.getByRole("button", { name: "Stop" }).focus();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Stop" })); });
    expect(start()).toHaveFocus(); // "Stop" is gone, and the keyboard is where the run was started
    expect(labs[0].did.at(-1)).toBe("close");
    // What was cut short is told from what never began.
    expect(within(step("Graph")).getByText("Stopped.").parentElement).toHaveTextContent("Stopped. You stopped the test. It was 61% built.");
    expect(within(step("Compressed")).getByText(/You stopped the test\.$/)).toBeInTheDocument();
    expect(within(step("Compressed")).queryByText("Stopped.")).toBeNull();
    expect(within(step("Clusters")).getByText(/^Found 97.4% in 1.3 ms a question\. Built in 6.1 s\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    expect(start()).toBeEnabled();
  });

  test("leaving the page ends it, and whoever comes back finds what was measured", async () => {
    openTab();
    fireEvent.click(start());
    await labs[0].finish(6);
    await act(async () => { cleanup(); });
    expect(labs[0].did.at(-1)).toBe("close");
    openTab();
    expect(within(step("Graph")).getByText("You left this page. It was about to start.")).toBeInTheDocument();
    expect(screen.getByRole("table", { name: /Every index over 20,000 made-up vectors/ })).toBeInTheDocument();
  });

  test("a tab out of sight goes on for a quarter of an hour, and then lets go of the memory", async () => {
    openTab();
    vi.useFakeTimers();
    fireEvent.click(start());
    show("hidden");
    await act(() => vi.advanceTimersByTimeAsync(14 * 60_000));
    show("visible");
    await act(() => vi.advanceTimersByTimeAsync(14 * 60_000));
    expect(labs[0].did).not.toContain("close");
    show("hidden");
    await act(() => vi.advanceTimersByTimeAsync(15 * 60_000 + 1));
    expect(labs[0].did.at(-1)).toBe("close");
    expect(within(step("Make 20,000 vectors")).getByText("This tab was out of sight for 15 minutes.")).toBeInTheDocument();
  });
});

describe("what came out", () => {
  const finished = async () => {
    fireEvent.click(start());
    await labs[labs.length - 1].finishAll();
  };
  const table = () => screen.getByRole("table", { name: "Every index over 20,000 made-up vectors of 384 numbers" });
  const names = () => within(table()).getAllByRole("row").slice(1).map((row) => row.querySelector("td")!.textContent);
  const cells = (name: string) => within(within(table()).getByText(name).closest("tr")!).getAllByRole("cell").slice(1).map((cell) => cell.textContent);

  test("is read out in one sentence, which names the best trade", async () => {
    openTab();
    fireEvent.click(start());
    await labs[0].finish(4);
    expect(screen.getByText("The first comparison appears here once the exact scan and one other index are measured.")).toBeInTheDocument();
    await labs[0].finish(2);
    expect(screen.getByText("Clusters found 97.4% of the true nearest vectors in 1.3 ms a question, 8 times as fast as the exact scan.")).toBeInTheDocument();
    await labs[0].finishAll();
    expect(screen.getByText("Clusters + compressed found 96.2% of the true nearest vectors in 0.5 ms a question, 20 times as fast as the exact scan.")).toBeInTheDocument();
    expect(screen.getByText("The stress test is finished")).toBeInTheDocument();
  });

  test("is counted once it is there, by how many vectors were made up, and a test that was stopped is not", async () => {
    vi.mocked(countUse).mockClear();
    openTab();
    fireEvent.click(start());
    await labs[0].finish(4);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Stop" })); });
    expect(countUse).not.toHaveBeenCalled();
    fireEvent.click(start());
    await labs[1].finishAll();
    expect(vi.mocked(countUse).mock.calls).toEqual([["stress_run", { n: 20_000 }]]);
  });

  test("is there as a chart and as a table, both of which say that the vectors were made up", async () => {
    openTab();
    await finished();
    expect(screen.getByRole("heading", { name: "Results on 20,000 made-up vectors" })).toBeInTheDocument();
    expect(screen.getByRole("figure", { name: /on made-up vectors/ })).toBeInTheDocument();
    expect(cells("Graph")).toEqual(["99.8%", "0.8 ms", "1,040", "29 s", "2.6 MB"]);
    expect(cells("Exact scan")).toEqual(["100%", "10 ms", "all 20,000", "none", "none"]);
    // It counts vectors, and not work: 100 of them were checked again, which are no more vectors for that.
    expect(cells("Compressed")).toEqual(["99.6%", "2 ms", "all 20,000", "25 s", "1.3 MB"]);
  });

  test("is sorted by time, and by whatever else somebody presses", async () => {
    openTab();
    await finished();
    const by = (column: string) => {
      fireEvent.click(within(table()).getByRole("button", { name: new RegExp(`^${column}`) }));
      return names();
    };
    expect(names()).toEqual(["Clusters + compressed", "Graph", "Clusters", "Compressed", "Exact scan"]);
    expect(by("Recall")).toEqual(["Exact scan", "Graph", "Compressed", "Clusters", "Clusters + compressed"]);
    expect(by("Recall")).toEqual(["Clusters + compressed", "Clusters", "Compressed", "Graph", "Exact scan"]);
    expect(by("Compared")).toEqual(["Exact scan", "Compressed", "Clusters + compressed", "Clusters", "Graph"]);
    expect(by("Build time")).toEqual(["Graph", "Compressed", "Clusters + compressed", "Clusters", "Exact scan"]);
    expect(by("Size")).toEqual(["Graph", "Clusters + compressed", "Compressed", "Clusters", "Exact scan"]);
    expect(by("Index")).toEqual(["Clusters", "Clusters + compressed", "Compressed", "Exact scan", "Graph"]);
  });

  test("has one name and one share for the best trade, in the sentence, in the steps, in the chart and in the table", async () => {
    openTab();
    await finished();
    const [name, share] = ["Clusters + compressed", "96.2%"];
    expect(screen.getByText(new RegExp(`^${name.replace("+", "\\+")} found ${share} `))).toBeInTheDocument();
    expect(step(name)).toHaveTextContent(`Found ${share} in 0.5 ms a question.`);
    expect(screen.getByRole("button", { name: /Best trade\.$/ })).toHaveAccessibleName(expect.stringMatching(new RegExp(`^${name.replace("+", "\\+")}: finds ${share} `)));
    expect(cells(name)[0]).toBe(share);
  });

  test("does not rank times that are about the same: the one that finds the most comes first, and the next say so", async () => {
    openTab();
    fireEvent.click(start());
    Object.assign(labs[0].outcomes, { hnsw: { ...labs[0].outcomes.hnsw, ms: 0.55 }, pq: { ...labs[0].outcomes.pq, ms: 9.95 } });
    await labs[0].finishAll();
    const times = () => within(table()).getAllByRole("row").slice(1).map((row) => row.querySelectorAll("td")[2].textContent);
    expect(names()).toEqual(["Graph", "Clusters + compressed", "Clusters", "Exact scan", "Compressed"]);
    expect(times()).toEqual(["0.55 ms", "0.5 msabout the same", "1.3 ms", "10 ms", "9.9 msabout the same"]);
    fireEvent.click(within(table()).getByRole("button", { name: /^Recall/ }));
    expect(times().join()).not.toContain("about the same"); // the rows above are others now
  });

  test("one index that failed says why, and the others are compared all the same", async () => {
    openTab();
    fireEvent.click(start());
    await labs[0].finish(6);
    await labs[0].fail("This device does not have enough memory for that.");
    await labs[0].finishAll();
    expect(within(step("Graph")).getByText("This device does not have enough memory for that.")).toBeInTheDocument();
    expect(names()).toEqual(["Clusters + compressed", "Clusters", "Compressed", "Exact scan"]);
  });

  test("no vectors, no test: it says why", async () => {
    openTab();
    fireEvent.click(start());
    await labs[0].fail("There is no room for them.");
    expect(screen.getByText("The vectors could not be made")).toBeInTheDocument();
    expect(screen.getAllByText("There is no room for them.").length).toBeGreaterThan(0);
    expect(within(step("Graph")).getByText("There were no vectors to build it over.")).toBeInTheDocument();
    expect(start()).toBeEnabled();
  });

  test("a test that ended before there was anything to compare says so", async () => {
    openTab();
    fireEvent.click(start());
    await labs[0].finish(4);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Stop" })); });
    expect(screen.getByText("The test ended before there were two indexes to compare.")).toBeInTheDocument();
  });

  test("two sizes hold an index someone put together only against the same one", async () => {
    openTab();
    for (const name of [/^Clusters IVF$/, /^Compressed/, /^Clusters \+ compressed/]) fireEvent.click(pick(name));
    fireEvent.click(pick(/^Your own/));
    const run = async () => {
      fireEvent.click(start());
      const lab = labs[labs.length - 1];
      Object.assign(lab.outcomes, { custom: { ...lab.outcomes.hnsw, ms: labs.length === 1 ? 1 : 3 } });
      await lab.finishAll();
    };
    await run();
    choose("How many vectors", "50,000");
    fireEvent.click(screen.getByRole("button", { name: "Settings of Your own" }));
    const sorting = screen.getByRole("combobox", { name: "Sorting" });
    fireEvent.change(sorting, { target: { value: within(sorting).getByRole<HTMLOptionElement>("option", { name: "One pile" }).value } });
    await run();
    const growth = screen.getByRole("table", { name: "Time per question by number of made-up vectors" });
    expect(within(growth).getAllByRole("row").slice(1).map((row) => row.textContent)).toEqual([
      "Exact scanabout as long10 ms 100%10 ms 100%", "Graphabout as long0.8 ms 99.8%0.8 ms 99.8%",
      "Your own: clusters + rounded1 ms 99.8%not measured", "Your own: roundednot measured3 ms 99.8%",
    ]);
  });

  test("two sizes show how the time grows, but only for vectors of the same length", async () => {
    openTab();
    await finished();
    const growth = () => screen.queryByRole("table", { name: "Time per question by number of made-up vectors" });
    expect(growth()).toBeNull();
    choose("How many vectors", "100,000");
    choose("Numbers in each vector", "128");
    await finished();
    expect(growth()).toBeNull();
    choose("Numbers in each vector", "384");
    fireEvent.click(pick(/^Compressed/));
    fireEvent.click(start());
    labs[2].outcomes.flat = { ...labs[2].outcomes.flat, ms: 50 };
    labs[2].outcomes.hnsw = { ...labs[2].outcomes.hnsw, recall: 0.991, ms: 1.2 };
    await labs[2].finishAll();
    const row = (name: string) => within(growth()!).getByText(name).closest("tr")!;
    const grown = (name: string) => within(row(name)).getAllByRole("cell").map((cell) => cell.textContent);
    expect(screen.getByText("With 5 times as many vectors the exact scan takes 5 times as long, and Clusters about as long.")).toBeInTheDocument();
    expect(within(growth()!).getAllByRole("columnheader").map((head) => head.textContent)).toEqual(["Index", "20,000", "100,000"]);
    expect(grown("Exact scan")).toEqual(["Exact scan5 times as long", "10 ms 100%", "50 ms 100%"]);
    expect(grown("Graph")).toEqual(["Graph1.5 times as long", "0.8 ms 99.8%", "1.2 ms 99.1%"]);
    expect(grown("Compressed")).toEqual(["Compressed", "2 ms 99.6%", "not measured"]);
  });
});
