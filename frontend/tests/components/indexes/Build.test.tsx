import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Build } from "@/components/indexes/lab/Build";
import type { LabRoomValue } from "@/components/indexes/lab/room";
import { Builds } from "@/components/indexes/lab/Builds";
import { MainAction } from "@/components/indexes/lab/MainAction";
import { YourOwn, YourOwnSection } from "@/components/indexes/lab/YourOwn";
import type { Lab } from "@/lib/lab/client";
import { choicesFor } from "@/lib/lab/custom";
import type { Plan } from "@/lib/lab/parts";
import { composedFor } from "@/lib/lab/recipes";
import type { ParamSpec } from "@/lib/lab/types";
import { LAB_GUIDE } from "@/lib/learn/guide";
import { INDEXES } from "@/lib/learn/indexes";
import { CHECK_WORDS, OWN_WORDS, STATION_WORDS, whatPartDoes } from "@/lib/learn/parts";
import { benchmarkOf, indexOf, InRoom, passagesOf, roomOf } from "./madeUp";

const stress = vi.hoisted(() => ({ on: false }));
vi.mock("@/components/indexes/lab/stressRuns", () => ({ useStressIsOn: () => stress.on }));

afterEach(() => {
  vi.useRealTimers();
  stress.on = false;
});

/** The room's main action and "Build an index", with "Your own" as the room has it further down, in a room which `now` turns into another one. */
function open(room: LabRoomValue) {
  const inRoom = (now: LabRoomValue) => <InRoom room={now}><Builds><MainAction /><Build /><YourOwnSection /></Builds></InRoom>;
  const page = render(inRoom(room));
  return (more: Partial<LabRoomValue>) => page.rerender(inRoom({ ...room, ...more }));
}
const press = (name: string, more = {}) => fireEvent.click(screen.getByRole("button", { name }), more);
const row = (name: string) => within(screen.getByRole("button", { name }).closest("li")!);
/** The button on the line of a kind that builds it as it is set, whether the line is open or not. */
const build = (name: string) => row(name).getByRole("button", { name: `Build: ${name}` });
/** Opens, or closes, one of the lines inside an opened recipe. */
const fold = (name: string, title: string) => fireEvent.click(row(name).getByText(title));
/** Opens a recipe and its settings. */
const openSettings = (name: string) => {
  press(name);
  fold(name, "Settings");
};
const slider = (name: string) => screen.getByRole("slider", { name });
/** Moves a slider as far as `key` takes it. */
const move = (name: string, key: string) => fireEvent.keyDown(slider(name), { key });
const learn = (id: string) => LAB_GUIDE.find((one) => one.id === id)!.learn;
/** The room's one main action, whatever it says. */
const main = () => screen.getAllByRole("button")[0];
/** What pressing "Build" and waiting for a moment shows, while the room is building. */
async function whileBuilding(now: (more: Partial<LabRoomValue>) => void, building: LabRoomValue["building"], start: () => void) {
  vi.useFakeTimers();
  await act(async () => start());
  now({ building });
  act(() => vi.advanceTimersByTime(200));
}

describe("the main action", () => {
  it("builds a first index in one press, with what is suggested for this many passages", () => {
    const room = roomOf();
    open(room);
    expect(main()).toHaveAccessibleName("Build Clusters");
    expect(screen.getByText("Suggested for 1,000 passages: cells 32, cells searched 9")).toBeInTheDocument();
    fireEvent.click(main());
    expect(room.build).toHaveBeenCalledWith({ kind: "ivf" });
  });

  it("opens the kinds once something is built, whatever that is, with the keyboard on them", () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const room = roomOf({ indexes: [indexOf("hnsw")] });
    open(room);
    expect(main()).toHaveAccessibleName("Choose a kind to build");
    fireEvent.click(main());
    const kinds = screen.getByRole("group", { name: "Kinds of index" });
    expect(scrolled.mock.contexts).toEqual([kinds]);
    expect(kinds).toHaveFocus();
    expect(within(kinds).getAllByRole("button", { name: /^Build: / })).toHaveLength(12);
    expect(room.build).not.toHaveBeenCalled();
  });

  it("shows under itself how far its build is, stops it, and builds again after that", async () => {
    const room = roomOf({ build: vi.fn(() => new Promise<null>(() => {})) });
    const now = open(room);
    const button = main();
    await whileBuilding(now, { kind: "ivf", progress: 0.42, turn: true }, () => fireEvent.click(button));
    const bar = screen.getByRole("progressbar", { name: "Building Clusters" }); // and nowhere else
    expect(bar).toHaveAttribute("aria-valuenow", "42");
    expect(button.parentElement).toContainElement(bar);
    expect(button).toHaveAccessibleName("Stop");
    fireEvent.click(button);
    expect(room.stopBuild).toHaveBeenCalledTimes(1);
    now({ building: null });
    expect(main()).toBe(button);
    expect(button).toHaveAccessibleName("Build Clusters");
  });

  it("does not build beside a build from somewhere else, but still opens the kinds", () => {
    open(roomOf({ building: { kind: "pq", progress: 0.1, turn: true } }));
    expect(main()).toHaveAccessibleName("Choose a kind to build");
    expect(main()).toBeEnabled();
  });

  it("leads to what the build did once it stands, and says why it failed where it did", async () => {
    const index = indexOf("ivf", { id: "new" });
    const build = vi.fn().mockRejectedValue(new Error("This device does not have enough memory for that."));
    const now = open(roomOf({ build }));
    await act(async () => fireEvent.click(main()));
    expect(main().parentElement).toContainElement(screen.getByRole("alert"));
    expect(main()).toHaveAccessibleName("Build Clusters");
    build.mockResolvedValue(index);
    await act(async () => fireEvent.click(main()));
    now({ indexes: [index] });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(main().parentElement).toContainElement(screen.getByRole("link", { name: "See what the build did" }));
  });

  it("is what brings passages here where there are none: a first file, or another try", () => {
    const room = roomOf({ status: "empty", data: null, exact: null });
    const now = open(room);
    expect(screen.getByRole("link", { name: "Add a file" })).toHaveAttribute("href", "/files");
    now({ status: "failed" });
    press("Read your passages again");
    expect(room.retry).toHaveBeenCalledTimes(1);
  });
});

describe("what to do next", () => {
  it("is left to the main action while nothing is built", () => {
    open(roomOf());
    const section = within(screen.getByRole("region", { name: "Build an index" }));
    expect(section.queryByRole("button", { name: /^Build Clusters/ })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Build Clusters" })).toHaveLength(1);
  });

  it("is a second kind to compare the first with, whichever that was", () => {
    const room = roomOf({ indexes: [indexOf("ivf")] });
    const now = open(room);
    expect(screen.getByRole("heading", { name: "Build a second index to compare it with" })).toBeInTheDocument();
    press("Build Graph");
    expect(room.build).toHaveBeenCalledWith({ kind: "hnsw" });
    now({ indexes: [indexOf("hnsw")] });
    expect(screen.getByRole("button", { name: "Build Clusters" })).toBeInTheDocument();
    now({ indexes: [indexOf("ivf", { id: "a" }), indexOf("ivf", { id: "b" })] }); // two of a kind are no comparison of kinds
    expect(screen.getByRole("button", { name: "Build Graph" })).toBeInTheDocument();
    // Those someone put together themselves are as different as their parts.
    const own = (id: string, plan: Partial<Plan>) => indexOf("custom", { id, params: choicesFor({ change: null, sort: null, keep: "sq", visit: "scan", ...plan }) });
    now({ indexes: [own("a", { sort: "ivf" }), own("b", { sort: "ivf" })] });
    expect(screen.getByRole("heading", { name: "Build a second index to compare it with" })).toBeInTheDocument();
    now({ indexes: [own("a", { sort: "ivf" }), own("b", { visit: "graph" })] });
    expect(screen.getByRole("heading", { name: "Benchmark two indexes" })).toBeInTheDocument();
  });

  it("is measuring them once there are two kinds, and nothing any more once that is done", () => {
    const two = [indexOf("ivf"), indexOf("hnsw")];
    const now = open(roomOf({ indexes: two }));
    expect(screen.getByRole("heading", { name: "Benchmark two indexes" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Benchmark" })).toHaveAttribute("href", "#benchmark");
    now({ indexes: [{ ...two[0], benchmark: benchmarkOf({ recall: 0.9, median: 0.1 }) }, two[1]] });
    expect(screen.queryByRole("link", { name: "Benchmark" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Benchmark two indexes" })).toBeNull();
  });

  it("leads to the map if the new index shows there, for a phone, where the map is out of sight", () => {
    const now = open(roomOf({ indexes: [indexOf("ivf")], shown: { question: null, indexId: "ivf" } }));
    expect(screen.getByRole("link", { name: "See it on the map" })).toHaveAttribute("href", "#vectors");
    now({ building: { kind: "hnsw", progress: 0, turn: false } }); // the next one is on its way
    expect(screen.queryByRole("link", { name: "See it on the map" })).toBeNull();
    now({ shown: { question: null, indexId: null } });
    expect(screen.queryByRole("link", { name: "See it on the map" })).toBeNull();
  });

  it("waits until the passages are here", () => {
    const room = roomOf({ status: "loading", data: null, exact: null });
    const now = open(room);
    expect(screen.getAllByRole("button", { name: /^Build / })).toEqual([main()]);
    expect(main()).toHaveAttribute("aria-busy", "true");
    fireEvent.click(main());
    expect(room.build).not.toHaveBeenCalled();
    now({ status: "ready", data: passagesOf(26) });
    expect(main()).not.toHaveAttribute("aria-busy");
    expect(screen.getByText("Suggested for 26 passages: cells 5, cells searched 3")).toBeInTheDocument();
  });
});

describe("the recipes", () => {
  it.each(Object.values(INDEXES))("say their idea in a line, and how a search goes two presses further: $name", ({ name, idea, search }) => {
    open(roomOf());
    expect(row(name).getByText(idea)).toBeInTheDocument();
    expect(row(name).queryByText("How a search goes")).toBeNull();
    press(name);
    const steps = () => [...row(name).getByText("How a search goes").closest("details")!.querySelectorAll("li")].map((step) => step.textContent);
    // Of the exact scan there is nothing to build, so that is what someone opens it for.
    if (name !== "Exact scan") {
      expect(steps()).toEqual([]);
      fold(name, "How a search goes");
    }
    expect(steps()).toEqual(search);
  });

  it.each(Object.values(INDEXES).filter(({ name }) => name !== "Exact scan" && name !== "Your own"))("have the button that builds them on their line, and open on what is suggested, with the rest closed: $name", ({ name, idea }) => {
    const room = roomOf();
    open(room);
    expect(build(name)).toBeEnabled();
    press(name);
    const line = row(name).getByText(/^Suggested for 1,000 passages: ./);
    const sentence = row(name).getByText(idea);
    const inOrder = [sentence, build(name), line, row(name).getByText("Settings"), row(name).getByText("How a search goes")];
    for (const [i, one] of inOrder.slice(1).entries()) expect(inOrder[i].compareDocumentPosition(one) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row(name).queryByRole("slider")).toBeNull();
    fireEvent.click(build(name));
    expect(room.build).toHaveBeenCalledTimes(1);
  });

  it("say no more than three settings in that line, and how many more there are", () => {
    open(roomOf());
    press("Graph");
    expect(row("Graph").getByText("Suggested for 1,000 passages: links per passage 16, candidates while building 100, candidates while searching 64")).toBeInTheDocument();
    press("Clusters + compressed");
    expect(row("Clusters + compressed").getByText(/^Suggested for 1,000 passages: cells 32, cells searched 9, and 3 more settings$/)).toBeInTheDocument();
  });

  it("stand under the idea they rest on, the simplest first", () => {
    open(roomOf());
    const groups = screen.getAllByRole("heading", { level: 3 }).flatMap((heading) => {
      const list = heading.parentElement!.querySelector("ul");
      return list ? [[heading.textContent, within(list).getAllByRole("heading", { level: 4 }).map((name) => name.textContent)]] : [];
    });
    expect(groups).toEqual([
      ["Compare with every vector", ["Exact scan"]],
      ["Search only a part", ["Clusters", "Trees", "Two-part clusters", "Clusters via a graph"]],
      ["Follow links", ["Graph"]],
      ["Keep less of each vector", ["Rounded", "Compressed", "Rotated + compressed", "Signatures"]],
      ["Combine ideas", ["Clusters + compressed", "Graph + compressed", "Rotated + clusters + compressed"]],
      ["Put together your own", ["Your own"]],
    ]);
  });

  it("are open one at a time, and close again", () => {
    open(roomOf());
    const opened = () => screen.queryAllByRole("button", { expanded: true }).map((button) => button.textContent);
    press("Graph");
    press("Clusters");
    expect(opened()).toEqual(["Clusters"]);
    press("Clusters");
    expect(opened()).toEqual([]);
  });

  it("have the exact scan as the reference, which nobody has to build", () => {
    open(roomOf());
    expect(row("Exact scan").getByText("Always there")).toBeInTheDocument();
    press("Exact scan");
    expect(row("Exact scan").queryByRole("button", { name: /^Build/ })).toBeNull();
    expect(row("Exact scan").queryByRole("slider")).toBeNull();
  });

  it("explain their usual name", () => {
    open(roomOf());
    press("HNSW: what it means");
    expect(within(screen.getByRole("dialog")).getByRole("link", { name: "Read more" })).toHaveAttribute("href", "/learn/glossary#hnsw");
  });

  it.each([
    ["loading", "Its settings come once your passages are here."],
    ["empty", "Add a file first: what fits depends on how many passages you have."],
    ["failed", "Its settings depend on your passages, which could not be loaded."],
  ] as const)("say why there is nothing to choose yet (%s)", (status, why) => {
    open(roomOf({ status, data: null, exact: null }));
    press("Graph");
    expect(row("Graph").getByText(why)).toBeInTheDocument();
    expect(row("Graph").queryByRole("button", { name: /^Build/ })).toBeNull();
  });
});

describe("the settings", () => {
  it("start with what is suggested, and build with what was chosen", () => {
    const room = roomOf();
    open(room);
    openSettings("Clusters");
    expect(slider("Cells")).toHaveAttribute("aria-valuetext", "32");
    expect(slider("Cells searched")).toHaveAttribute("aria-valuetext", "9");
    move("Cells", "ArrowRight");
    move("Cells searched", "Home");
    fold("Clusters", "Settings");
    expect(row("Clusters").getByText("As you set it: cells 40, cells searched 1")).toBeInTheDocument();
    press("Build: Clusters");
    expect(room.build).toHaveBeenCalledWith({ kind: "ivf", params: { nlist: 40, nprobe: 1 } });
  });

  it("fit the ones nobody touched to the one that was chosen", () => {
    open(roomOf());
    openSettings("Clusters");
    move("Cells", "Home");
    expect(slider("Cells")).toHaveAttribute("aria-valuetext", "1");
    expect(slider("Cells searched")).toHaveAttribute("aria-valuetext", "1");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("say what is wrong with a choice before anything can be built, and how to put it right", () => {
    const room = roomOf();
    open(room);
    openSettings("Clusters");
    move("Cells searched", "ArrowRight");
    move("Cells", "Home");
    expect(row("Clusters").getByRole("alert")).toHaveTextContent("Cells searched cannot be more than the number of cells, 1.");
    expect(build("Clusters")).toBeDisabled();
    // Also with the settings closed, and then it leads back to them.
    fold("Clusters", "Settings");
    expect(row("Clusters").queryByRole("alert")).toBeNull();
    expect(build("Clusters")).toBeDisabled();
    press("“Settings” says why");
    expect(row("Clusters").getByRole("alert")).toBeInTheDocument();
    // And with the whole line closed.
    press("Clusters");
    press("“Settings” says why");
    expect(row("Clusters").getByRole("alert")).toBeInTheDocument();
    fireEvent.click(row("Clusters").getAllByRole("button", { name: /^Suggested: 1$/ })[0]);
    expect(screen.queryByRole("alert")).toBeNull();
    press("Build: Clusters");
    expect(room.build).toHaveBeenCalledWith({ kind: "ivf", params: { nlist: 1, nprobe: 1 } });
  });

  it("are still there after the recipe was closed", () => {
    open(roomOf());
    openSettings("Graph");
    move("Links per passage", "End");
    press("Graph");
    press("Clusters");
    openSettings("Graph");
    expect(slider("Links per passage")).toHaveAttribute("aria-valuetext", "64");
  });
});

/** The section of the room for an index of the person's own. */
const own = () => within(screen.getByRole("region", { name: "Your own" }));

describe("a kind that is made of parts", () => {
  const madeOf = (name: string) => [...row(name).getByText("What it is made of").closest("details")!.querySelectorAll("li")].map((part) => part.textContent);
  const openParts = (name: string) => {
    press(name);
    fold(name, "What it is made of");
  };
  const inFaiss = (name: string) => row(name).getByRole("heading", { name: "As FAISS writes it" }).closest("div")!.parentElement!;

  it("says which, in the order the vectors go through them, and what FAISS calls it", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    open(roomOf());
    openParts("Rotated + clusters + compressed");
    expect(madeOf("Rotated + clusters + compressed")).toEqual(["RotatedOPQ", "ClustersIVF", "CompressedPQ", CHECK_WORDS.name]);
    expect(within(inFaiss("Rotated + clusters + compressed")).getByText("OPQ48,IVF32,PQ48x6,Refine(Flat)")).toBeInTheDocument();
    await act(async () => { fireEvent.click(within(inFaiss("Rotated + clusters + compressed")).getByRole("button", { name: "Copy" })); });
    expect(writeText).toHaveBeenCalledWith("OPQ48,IVF32,PQ48x6,Refine(Flat)");
    vi.unstubAllGlobals();
  });

  it("follows its settings, and says why where FAISS has none like it", () => {
    open(roomOf());
    openParts("Two-part clusters");
    expect(madeOf("Two-part clusters")).toEqual(["Two-part clustersIMI"]);
    expect(within(inFaiss("Two-part clusters")).getByText(/^IMI2x\d,Flat$/)).toBeInTheDocument();
    openParts("Graph + compressed");
    fold("Graph + compressed", "Settings");
    move("Parts per vector", "Home");
    expect(within(inFaiss("Graph + compressed")).getByText("HNSW16,PQ1x6,Refine(Flat)")).toBeInTheDocument();
    for (let i = 0; i < 4; i++) move("Parts per vector", "ArrowRight"); // 384 numbers cannot be cut into 5
    expect(slider("Parts per vector")).toHaveAttribute("aria-valuetext", "5");
    expect(within(inFaiss("Graph + compressed")).getByText(/^FAISS has no index like this one\. FAISS cuts a vector only into parts of the same length/)).toBeInTheDocument();
    expect(within(inFaiss("Graph + compressed")).queryByRole("button", { name: "Copy" })).toBeNull();
    expect(build("Graph + compressed")).toBeEnabled(); // here it can be built all the same
  });

  it("opens as one of the person's own, with the same parts and settings", () => {
    const room = roomOf();
    open(room);
    openParts("Graph + compressed");
    fold("Graph + compressed", "Settings");
    move("Links per passage", "End");
    const before = row("Graph + compressed").getAllByRole("slider").length;
    press("Open in “Your own”");
    expect(document.activeElement).toHaveAttribute("id", "your-own");
    fireEvent.click(own().getByRole("button", { name: "Open every step" }));
    expect(own().getAllByRole("slider")).toHaveLength(before);
    expect(own().getByRole("slider", { name: "Links per passage" })).toHaveAttribute("aria-valuetext", "64");
    press("Build");
    expect(room.build).toHaveBeenCalledWith({
      kind: "custom", params: { change: 0, sort: 0, keep: 2, visit: 1, m: 48, nbits: 6, M: 64, efConstruction: expect.any(Number), efSearch: expect.any(Number), rerank: 100 },
    });
  });
});

describe("an index of the person's own", () => {
  const openOwn = (room = roomOf()) => {
    open(room);
    return room;
  };
  /** A step of the thread, by the name it has in its button or, where it cannot open, in its heading. */
  const step = (name: string) => within(own().getByRole("heading", { level: 4, name }).closest("li")!);
  const choose = (station: string, choice: string) => {
    const opener = step(station).getByRole("button", { name: station });
    if (opener.getAttribute("aria-expanded") === "false") fireEvent.click(opener);
    fireEvent.click(step(station).getByRole("radio", { name: choice }));
  };
  const line = (name: string) => step(name).getByRole("heading", { level: 4 }).closest(".thread-head")!.querySelector("p")?.textContent;

  it("is a section of its own, which its line among the kinds leads to", () => {
    openOwn();
    expect(row("Your own").queryByRole("button", { name: /^Build/ })).toBeNull();
    fireEvent.click(row("Your own").getByRole("button", { name: "Choose parts" }));
    expect(document.activeElement).toHaveAttribute("id", "your-own");
  });

  it("goes through its stations in order, with a choice, what it does and its settings at each", () => {
    openOwn();
    // They come first, right under its sentence.
    expect(own().getByText(INDEXES.custom.idea).compareDocumentPosition(own().getByRole("heading", { level: 4, name: "Change" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(own().getAllByRole("heading", { level: 4 }).map((name) => name.textContent)).toEqual(["Change", "Sorting", "Short form", "Visit", CHECK_WORDS.name]);
    // Clusters of rounded vectors to begin with. Every station is closed, since its line says what is chosen, so what builds it comes soon.
    expect(["Change", "Sorting", "Short form", "Visit"].map((station) => step(station).getByRole("button", { name: station }).getAttribute("aria-expanded"))).toEqual(["false", "false", "false", "false"]);
    expect(own().queryByRole("radio")).toBeNull();
    expect(own().getByRole("button", { name: "Build" })).toBeEnabled();
    expect(["Change", "Sorting", "Short form", "Visit"].map(line)).toEqual([
      "Leave as they are", "Clusters: cells 32, cells searched 9", "Rounded: bits per number 8", "Every vector of the chosen part",
    ]);
    fireEvent.click(step("Change").getByRole("button", { name: "Change" }));
    const asked = step("Change").getByRole("group", { name: STATION_WORDS.change.ask });
    expect(within(asked).getAllByRole("radio").map((one) => [one.closest("label")!.textContent, (one as HTMLInputElement).checked])).toEqual([["Leave as they are", true], ["Rotated", false], ["Fewer numbers", false]]);
    expect(own().queryByRole("slider")).toBeNull();

    choose("Change", "Fewer numbers");
    expect(step("Change").getByText(whatPartDoes("change", "pca"))).toBeInTheDocument();
    expect(step("Change").getByRole("slider", { name: "Numbers kept" })).toHaveAttribute("aria-valuetext", "128");
    expect(line("Change")).toBe("Fewer numbers: numbers kept 128");
  });

  it("is built from what is chosen, and FAISS has a line for it", () => {
    const room = openOwn();
    choose("Sorting", "One pile");
    choose("Short form", "Signatures");
    move("Bits per passage", "End");
    expect(own().getByText("LSH1024r,Refine(Flat)")).toBeInTheDocument();
    press("Build");
    expect(room.build).toHaveBeenCalledWith({ kind: "custom", params: { change: 0, sort: 0, keep: 3, visit: 0, lsh_bits: 1024, rerank: 100 } });
  });

  it("says at the station concerned what does not go together, and leads there", () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    openOwn();
    choose("Visit", "Follow a graph");
    expect(step("Sorting").getByRole("alert")).toHaveTextContent(/^A graph links all passages in one pile, so it cannot be combined with cells\./);
    expect(line("Sorting")).toMatch(/^This does not fit\. /);
    expect(own().getByRole("button", { name: "Build" })).toBeDisabled();
    expect(own().queryByRole("heading", { name: "As FAISS writes it" })).toBeNull();
    expect(step("Sorting").getByRole("button", { name: "Sorting" })).toHaveAttribute("aria-expanded", "false");
    press("“Sorting” says why");
    expect(step("Sorting").getByRole("button", { name: "Sorting" })).toHaveAttribute("aria-expanded", "true");
    expect(document.activeElement).toHaveAttribute("id", "own-sort");
    choose("Sorting", "One pile");
    expect(own().queryByRole("alert")).toBeNull();
    expect(own().getByRole("button", { name: "Build" })).toBeEnabled();
  });

  it("is the exact scan without any part, which nobody has to build", () => {
    openOwn();
    choose("Sorting", "One pile");
    choose("Short form", "Whole vectors");
    expect(own().getByText(OWN_WORDS.exactScan)).toBeInTheDocument();
    expect(own().getByText("Flat", { selector: "code" })).toBeInTheDocument();
    expect(own().queryByRole("button", { name: "Build" })).toBeNull();
  });

  it("has a last check only where scores are estimates", () => {
    openOwn();
    expect(line(CHECK_WORDS.name)).toBe("100 passages compared again in full");
    choose("Short form", "Whole vectors");
    expect(line(CHECK_WORDS.name)).toBe(`Not needed. ${CHECK_WORDS.notNeeded}`);
    expect(step(CHECK_WORDS.name).queryByRole("button")).toBeNull();
  });

  it("has a setting that two parts share once, and says where", () => {
    openOwn();
    choose("Change", "Rotated");
    choose("Short form", "Compressed");
    expect(own().getAllByRole("slider", { name: "Parts per vector" })).toHaveLength(1);
    expect(step("Short form").getByText("“Parts per vector” is set at “Change”, for both.")).toBeInTheDocument();
  });

  it("fails where a station has no choices or a choice has no name, and shows no blank in their place", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const recipe = composedFor("custom")!;
    const without = (change: (spec: ParamSpec) => ParamSpec[]) => () => render(
      <InRoom room={roomOf()}>
        <YourOwn recipe={{ ...recipe, params: recipe.params.flatMap((spec) => (spec.key === "keep" ? change(spec) : [spec])) }} count={1000} dim={384} chosen={{}} onChoose={() => {}} start={() => {}} going={null} error={null} built={false} />
      </InRoom>,
    );
    expect(without((spec) => [{ ...spec, choices: spec.choices!.map((choice) => (choice.value === 2 ? { ...choice, label: "" } : choice)) }])).toThrow("The station “keep” has no name for its choice 2.");
    expect(without((spec) => [{ ...spec, choices: spec.choices!.slice(2) }])).toThrow("The station “keep” has no choice 1.");
    expect(without((spec) => [{ ...spec, label: "" }])).toThrow("“Your own” has nothing to choose at the station “keep”.");
    expect(without((spec) => [spec])).not.toThrow();
    vi.mocked(console.error).mockRestore();
  });

  it("explains each part under its usual name", () => {
    openOwn();
    fireEvent.click(step("Change").getByRole("button", { name: "Change" }));
    fireEvent.click(step("Change").getByRole("button", { name: "PCA: what it means" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(whatPartDoes("change", "pca"));
  });
});

describe("a build", () => {
  it("leads to the card of what it built, from where it was asked for, for as long as that is there", async () => {
    const index = indexOf("ivf", { id: "new" });
    const room = roomOf({ build: vi.fn().mockResolvedValue(index) });
    const now = open(room);
    const link = () => screen.queryAllByRole("link", { name: "See what the build did" });
    press("Build: Clusters");
    await act(async () => {});
    now({ indexes: [index] });
    expect(link()).toEqual([row("Clusters").getByRole("link", { name: "See what the build did" })]);
    expect(link()[0]).toHaveAttribute("href", "#your-indexes");
    now({ indexes: [] }); // it was removed
    expect(link()).toEqual([]);

    now({ indexes: [index] });
    press("Build Graph");
    await act(async () => {});
    expect(link()).toHaveLength(1);
    expect(row("Clusters").queryByRole("link")).toBeNull();
  });

  it("shows how far it is where it was asked for, and can be stopped", async () => {
    const room = roomOf({ build: vi.fn(() => new Promise<null>(() => {})) });
    const now = open(room);
    await whileBuilding(now, { kind: "hnsw", progress: 0.42, turn: true }, () => press("Build: Graph"));
    const bar = row("Graph").getByRole("progressbar", { name: "Building Graph" });
    expect(bar).toHaveAttribute("aria-valuenow", "42");
    expect(build("Clusters")).toBeDisabled(); // one at a time
    press("Stop");
    expect(room.stopBuild).toHaveBeenCalledTimes(1);
    now({ building: null });
    expect(build("Graph")).toBeEnabled();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("says what it waits for before its turn comes", async () => {
    stress.on = true;
    const now = open(roomOf({ build: () => new Promise(() => {}) }));
    await whileBuilding(now, { kind: "hnsw", progress: 0, turn: false }, () => press("Build: Graph"));
    expect(screen.getByRole("progressbar", { name: "Waiting for the stress test. Graph comes next." })).not.toHaveAttribute("aria-valuenow");
    now({ building: { kind: "hnsw", progress: 0, turn: true } });
    expect(screen.getByRole("progressbar", { name: "Building Graph" })).not.toHaveAttribute("aria-valuenow");
  });

  it("shows at its line, whether that is open or closed", async () => {
    const now = open(roomOf({ build: () => new Promise(() => {}) }));
    await whileBuilding(now, { kind: "hnsw", progress: 0.42, turn: true }, () => press("Build: Graph"));
    for (const open of ["false", "true"]) {
      expect(screen.getByRole("button", { name: "Graph" })).toHaveAttribute("aria-expanded", open);
      expect(row("Graph").getByRole("progressbar", { name: "Building Graph" })).toBeInTheDocument();
      expect(row("Graph").getByRole("button", { name: "Stop" })).toBeInTheDocument();
      press("Graph");
    }
  });

  it("is in sight for someone who comes back to the room, also when there is nothing to suggest any more", () => {
    vi.useFakeTimers();
    const now = open(roomOf({ indexes: [indexOf("ivf", { benchmark: benchmarkOf() }), indexOf("hnsw")], building: { kind: "pq", progress: 0.1, turn: true } }));
    act(() => vi.advanceTimersByTime(200));
    expect(screen.getByRole("progressbar", { name: "Building Compressed" })).toHaveAttribute("aria-valuenow", "10");
    screen.getByRole("button", { name: "Stop" }).focus();
    now({ building: null }); // it ended, and there is nothing left to do here
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    expect(document.activeElement).toHaveAttribute("id", "build");
  });

  it("gives no number before there is any progress", async () => {
    const now = open(roomOf({ build: () => new Promise(() => {}) }));
    await whileBuilding(now, { kind: "ivf", progress: 0, turn: true }, () => press("Build Clusters"));
    expect(screen.getByRole("progressbar", { name: "Building Clusters" })).not.toHaveAttribute("aria-valuenow");
    expect(screen.queryByText(/^Suggested for/)).toBeNull();
  });

  it("is announced as one that holds the page up where the browser has no worker, if it is long", () => {
    const warning = /^This page cannot build in the background\. Until it is done the page will not respond, for /;
    const lab = { onPageThread: true } as Lab;
    const now = open(roomOf({ lab }));
    const first = () => within(main().parentElement!);
    expect(first().queryByText(warning)).toBeNull(); // over in a moment
    now({ data: passagesOf(20_000) });
    expect(first().getByText(warning)).toHaveTextContent("for a few seconds.");
    expect(row("Graph").getByText(warning)).toHaveTextContent("for about 30 seconds.");
    now({ data: passagesOf(20_000), lab: { onPageThread: false } as Lab });
    expect(screen.queryByText(warning)).toBeNull();
  });

  it("is announced as one on the page itself where the lab's worker did not start, in the lab's words", () => {
    const why = "The part of this page that builds indexes in the background did not start.";
    const now = open(roomOf({ lab: { onPageThread: true, workerProblem: why } as Lab }));
    expect(screen.getByText(why)).toBeInTheDocument();
    now({ lab: { onPageThread: true, workerProblem: null } as Lab }); // a browser without workers
    expect(screen.queryByText(why)).toBeNull();
  });

  it("does not flicker when it is over at once, and leaves the focus where it was", async () => {
    vi.useFakeTimers();
    const room = roomOf({ build: vi.fn(() => new Promise<null>(() => {})) });
    const now = open(room);
    screen.getByRole("button", { name: "Build Clusters" }).focus();
    await act(async () => press("Build Clusters"));
    now({ building: { kind: "ivf", progress: 0.5, turn: true } });
    act(() => vi.advanceTimersByTime(199));
    expect(screen.queryByRole("progressbar")).toBeNull();
    const button = screen.getByRole("button", { name: "Build Clusters" });
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    press("Build Clusters"); // it is on its way already
    expect(room.build).toHaveBeenCalledTimes(1);
    expect(room.stopBuild).not.toHaveBeenCalled();
    now({ indexes: [indexOf("ivf")] });
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(button).toHaveAccessibleName("Choose a kind to build");
    expect(button).toHaveFocus();
  });

  it("does not flicker after one that took long either", () => {
    vi.useFakeTimers();
    const now = open(roomOf());
    now({ building: { kind: "ivf", progress: 0.5, turn: true } });
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    now({ building: null, indexes: [indexOf("ivf")] });
    now({ building: { kind: "hnsw", progress: 0.5, turn: true } });
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("is asked for once by a double click", async () => {
    const room = roomOf();
    const now = open(room);
    const button = main();
    await act(async () => fireEvent.click(button, { detail: 1 }));
    now({ indexes: [indexOf("ivf")] }); // a small one is built between the two clicks, and the button does something else now
    fireEvent.click(button, { detail: 2 });
    expect(screen.getByRole("group", { name: "Kinds of index" })).not.toHaveFocus();
    press("Build Graph", { detail: 1 });
    now({ indexes: [indexOf("hnsw")] }); // and so does this one
    press("Build Clusters", { detail: 2 });
    expect(room.build).toHaveBeenCalledTimes(2);
  });

  it("says that it stands, and how long it took", async () => {
    open(roomOf({ build: async () => indexOf("ivf") }));
    await act(async () => press("Build Clusters"));
    expect(screen.getByText("Built Clusters, 32 cells in 57 ms")).toBeInTheDocument();
  });

  it("says why it failed where it was asked for, until the next try", async () => {
    const build = vi.fn().mockRejectedValue(new Error("This device does not have enough memory for that."));
    open(roomOf({ build }));
    await act(async () => press("Build: Graph"));
    expect(row("Graph").getByRole("alert")).toHaveTextContent("It could not be built" + "This device does not have enough memory for that.");
    press("Graph");
    expect(screen.getByRole("alert")).toHaveTextContent("This device does not have enough memory for that.");
    build.mockResolvedValue(null);
    await act(async () => press("Build Clusters"));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
