import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LabRoomValue, RoomIndex } from "@/components/indexes/lab/room";
import { YourIndexes } from "@/components/indexes/lab/YourIndexes";
import type { Lab } from "@/lib/lab/client";
import { choicesFor } from "@/lib/lab/custom";
import type { Plan } from "@/lib/lab/parts";
import type { IndexKind } from "@/lib/lab/types";
import { benchmarkOf, indexOf, InRoom, roomOf } from "./madeUp";

afterEach(() => { vi.restoreAllMocks(); });

const IVF = indexOf("ivf", { params: { nlist: 32 }, settings: { nprobe: 6 }, bytes: 54_000 });

/** The table, between the sections its buttons lead to. */
function open(indexes: RoomIndex[], more: Partial<LabRoomValue> = {}) {
  const room = roomOf({ indexes, ...more });
  const page = render(
    <InRoom room={room}><section id="vectors" aria-label="The map" tabIndex={-1} /><section id="build" tabIndex={-1} /><YourIndexes /></InRoom>,
  );
  return { room, ...page };
}
/** The line of one index, with everything that belongs to it. */
const line = (name: string) => within(screen.getByRole("heading", { name: new RegExp(name) }).closest("li")!);
/** What the table says of it in one column: "Size". */
const fact = (name: string, label: string) => line(name).getByText(label).closest("div")!.querySelector("dd")!;
/** The same of the exact scan, which closes the table. */
const scan = (label: string) => within(screen.getByText("Exact scan").parentElement!).getByText(label).closest("div")!.querySelector("dd")!;
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
/** Puts the map at this height of the window, which is 768 tall. */
function mapAt(top: number, bottom: number) {
  const map = screen.getByRole("region", { name: "The map" });
  map.getBoundingClientRect = () => ({ top, bottom }) as DOMRect;
  map.scrollIntoView = vi.fn();
  return map;
}

describe("your indexes", () => {
  it("lift their buttons above the fold that is laid under them in a wide window, so that a press reaches them", () => {
    open([IVF]);
    const buttons = line("Clusters").getByRole("link", { name: "Benchmark" }).parentElement!;
    // jsdom lays nothing out: what is held here is that the row stands above what comes after it, wherever it is laid over it.
    expect(buttons.className).toContain("[@container(min-width:58rem)]:absolute");
    expect(buttons.className).toContain("[@container(min-width:58rem)]:z-[1]");
  });

  it("say in one line that there are none before there is one, and lead to the kinds", () => {
    const { room, rerender } = open([]);
    const own = screen.getByRole("region", { name: "Your indexes" });
    expect(own).toHaveTextContent(/^Your indexesNothing is built yet\. Choose a kind to build$/);
    expect(within(own).getByRole("link")).toHaveAttribute("href", "#kinds");
    // The top of the room says why there can be none.
    rerender(<InRoom room={{ ...room, status: "empty" }}><YourIndexes /></InRoom>);
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("say how long they last, and stand over the exact scan that they are held against", () => {
    open([{ ...IVF, benchmark: benchmarkOf({ recall: 0.9, median: 0.14 }) }], { exact: indexOf("flat", { benchmark: benchmarkOf({ median: 0.56 }) }) });
    expect(screen.getByText("They stay until you close or reload this tab.")).toBeInTheDocument();
    const columns = ["Kind", "Passages", "Size", "Memory", "Build time", "Recall", "Time per question"];
    expect(columns.map((label) => fact("Clusters", label).textContent)).toEqual(["IVF", "1,000", "53 KB", "1.5 MB", "57 ms", "90%", "0.14 ms"]);
    expect(columns.map((label) => scan(label).textContent)).toEqual(["Flat", "1,000", "none", "1.5 MB", "none", "100%", "0.56 ms"]);
  });

  it("are shown the newest first, each with its settings, its build time and its size", () => {
    open([indexOf("hnsw", { params: { M: 16, efConstruction: 100 }, settings: { efSearch: 64 }, bytes: 134_000, buildMs: 1_840 }), IVF]);
    expect(screen.getAllByRole("heading", { level: 3, name: /^(Graph|Clusters)/ }).map((heading) => heading.textContent)).toEqual(["Graph, 16 links", "Clusters, 32 cells"]);
    const settings = within(line("Graph").getByRole("list", { name: "Settings" })).getAllByRole("listitem");
    expect(settings.map((one) => one.textContent)).toEqual(["Links per passage 16", "Candidates while building 100", "Candidates while searching 64"]);
    expect(fact("Graph", "Build time")).toHaveTextContent("1.8 s");
    expect(fact("Graph", "Size")).toHaveTextContent(/^131 KB$/);
  });

  it("need the vectors beside their own memory, unless no passage is checked again with its full vector", () => {
    const memory = () => fact("Compressed", "Memory").textContent;
    const { rerender, room } = open([indexOf("pq", { bytes: 48_000, settings: { rerank: 0 } })]);
    expect(memory()).toBe("47 KB");
    rerender(<InRoom room={{ ...room, indexes: [indexOf("pq", { bytes: 480_000, settings: { rerank: 100 } })] }}><YourIndexes /></InRoom>);
    expect(fact("Compressed", "Size")).toHaveTextContent(/^469 KB$/);
    expect(memory()).toBe("1.9 MB");
  });

  it("have beside recall and time the search settings they were measured with, not those they were built with", () => {
    const ivfpq = indexOf("ivfpq", { params: { nlist: 32, m: 48, nbits: 8 }, settings: { nprobe: 9, rerank: 100 }, bytes: 48_000 });
    const settings = () => within(line("Clusters").getByRole("list", { name: "Settings" })).getAllByRole("listitem").map((one) => one.textContent);
    const { rerender, room } = open([ivfpq]);
    expect(settings()).toEqual(["Cells 32", "Cells searched 9", "Parts per vector 48", "Bits per part 8", "Passages re-checked 100"]);
    expect(fact("Clusters", "Memory")).toHaveTextContent(/^1.5 MB$/);
    rerender(<InRoom room={{ ...room, indexes: [{ ...ivfpq, benchmark: benchmarkOf({ recall: 0.41, settings: { nprobe: 1, rerank: 0 } }) }] }}><YourIndexes /></InRoom>);
    expect(settings()).toEqual(["Cells 32", "Cells searched 1", "Parts per vector 48", "Bits per part 8", "Passages re-checked 0"]);
    expect(fact("Clusters", "Memory")).toHaveTextContent(/^47 KB$/);
  });

  it("know from the index itself whether it keeps the vectors where nothing is ever checked again", () => {
    // Turned vectors take the place of the passages' own.
    open([indexOf("custom", { name: "Your own: rotated", params: choicesFor({ change: "opq", sort: null, keep: null, visit: "scan" }), bytes: 1_536_000, keepsVectors: false }), indexOf("trees", { bytes: 1_536_000 })]);
    expect(fact("Your own", "Memory")).toHaveTextContent(/^1.5 MB$/);
    expect(fact("trees", "Memory")).toHaveTextContent(/^2.9 MB$/);
  });

  it("have recall and time once they are measured", () => {
    const { rerender, room } = open([IVF], { exact: indexOf("flat", { benchmark: benchmarkOf({ median: 0.56 }) }) });
    expect(fact("Clusters", "Recall, time per question")).toHaveTextContent("Not measured yet");
    rerender(<InRoom room={{ ...room, indexes: [{ ...IVF, benchmark: benchmarkOf({ recall: 0.904, median: 0.14 }) }] }}><YourIndexes /></InRoom>);
    expect(screen.queryByText("Not measured yet")).toBeNull();
    expect(fact("Clusters", "Recall")).toHaveTextContent(/^90\.4%$/);
    expect(fact("Clusters", "Time per question")).toHaveTextContent(/^0\.14 ms$/);
  });

  it("are called about the same as the exact scan within a tenth of a millisecond", () => {
    const open_ = (median: number, scan: number) => {
      const { unmount } = open([{ ...IVF, benchmark: benchmarkOf({ recall: 1, median }) }], { exact: indexOf("flat", { benchmark: benchmarkOf({ median: scan }) }) });
      const said = fact("Clusters", "Time per question").textContent;
      unmount();
      return said;
    };
    expect(open_(0.031, 0.05)).toBe("0.031 ms, about the same as the exact scan");
    expect(open_(0.14, 0.05)).toBe("0.14 ms, about the same as the exact scan");
    expect(open_(0.14, 0.4)).toBe("0.14 ms");
  });

  it("can be measured before the exact scan is", () => {
    open([{ ...IVF, benchmark: benchmarkOf({ recall: 0.9, median: 0.14 }) }]);
    expect(fact("Clusters", "Time per question")).toHaveTextContent(/^0\.14 ms$/);
  });
});

describe("an index someone put together", () => {
  const own = (plan: Partial<Plan>, more: Partial<RoomIndex> = {}) => indexOf("custom", { params: { ...choicesFor({ change: null, sort: null, keep: null, visit: "scan", ...plan }), nlist: 32, sq_bits: 8, M: 16 }, settings: { nprobe: 9, rerank: 0 }, ...more });

  it("has as its kind what FAISS would call it, and its settings without the choices", () => {
    open([own({ sort: "ivf", keep: "sq" }, { name: "Your own: clusters + rounded" })]);
    expect(screen.getByRole("heading", { level: 3, name: /^Your own/ })).toHaveTextContent(/^Your own: clusters \+ rounded$/);
    expect(fact("Your own", "Kind")).toHaveTextContent(/^IVF32,SQ8$/);
    const settings = within(line("Your own").getByRole("list", { name: "Settings" })).getAllByRole("listitem");
    expect(settings.map((one) => one.textContent)).toEqual(["Cells 32", "Cells searched 9", "Bits per number 8", "Passages re-checked 0"]);
  });

  it("is of the kind “Your own” where FAISS has none like it", () => {
    open([own({ keep: "lsh", visit: "graph" }, { name: "Your own: graph + signatures" })]);
    expect(screen.getByRole("heading", { level: 3, name: /^Your own/ })).toHaveTextContent(/^Your own: graph \+ signatures$/);
    expect(fact("Your own", "Kind")).toHaveTextContent(/^Your own$/);
  });
});

describe("what the build did", () => {
  const PQ = indexOf("pq", { params: { m: 48, nbits: 6 }, settings: { rerank: 100 }, bytes: 134_000 });

  it("is told in numbered steps for the newest index, and for the others once somebody wants to know", () => {
    open([PQ, indexOf("pq", { id: "older", name: "Compressed, 24 parts", params: { m: 24, nbits: 8 } })]);
    // Each is numbered: in roman for the eye, in plain digits for a screen reader.
    const steps = (name: string) => line(name).queryAllByRole("heading", { level: 4 }).map((step) => step.closest("li")!.textContent!.replace(/^[IVX]+/, ""));
    expect(steps("Compressed, 48 parts")).toEqual([
      "1Cut the vectors into parts48 parts of 8 numbers",
      "2Learn a codebook for each part48 codebooks, each with up to 64 typical parts",
      "3Write the codes36 bytes for each passage, where its vector takes 1,536",
    ]);
    expect(steps("Compressed, 24 parts")).toEqual([]);
    fireEvent.click(line("Compressed, 24 parts").getByText("What the build did"));
    expect(steps("Compressed, 24 parts")[2]).toBe("3Write the codes24 bytes for each passage, where its vector takes 1,536");
  });

  it("says so when it cannot be read off the index any more", async () => {
    const lab = { anatomy: () => Promise.reject(new Error("The lab could not finish this: its worker stopped.")) } as unknown as Lab;
    open([IVF], { lab });
    expect(await line("Clusters").findByRole("alert")).toHaveTextContent("What it holds could not be read" + "The lab could not finish this: its worker stopped.");
  });
});

describe("the buttons of an index", () => {
  it("put its inside on the map and take it off again where the map is in sight", () => {
    const { room, rerender } = open([IVF]);
    const map = mapAt(92, 760);
    expect(screen.getByRole("button", { name: "Show on the map" })).toHaveAttribute("aria-pressed", "false");
    press("Show on the map");
    expect(room.show).toHaveBeenLastCalledWith({ indexId: "ivf" });
    expect(map.scrollIntoView).not.toHaveBeenCalled();

    rerender(<InRoom room={{ ...room, shown: { question: null, indexId: "ivf" } }}><section id="vectors" aria-label="The map" tabIndex={-1} /><YourIndexes /></InRoom>);
    mapAt(92, 760);
    expect(screen.getByRole("button", { name: "Show on the map" })).toHaveAttribute("aria-pressed", "true");
    press("Show on the map");
    expect(room.show).toHaveBeenLastCalledWith({ indexId: null });
  });

  it("lead to the map where it is out of sight, also when the index is on it already", () => {
    const { room } = open([IVF], { shown: { question: null, indexId: "ivf" } });
    const map = mapAt(-1200, -300);
    press("Show on the map");
    expect(map.scrollIntoView).toHaveBeenCalled();
    expect(map).toHaveFocus();
    expect(room.show).toHaveBeenLastCalledWith({ indexId: "ivf" });
  });

  it.each<[IndexKind, Partial<Plan>?]>([["trees"], ["imi"], ["ivfhnsw"], ["hnswpq"], ["opqivfpq"], ["custom", { sort: "ivf", keep: "sq" }], ["custom", { visit: "graph" }]])("offer the map to cells, links and leaves: %s", (kind, plan) => {
    open([indexOf(kind, { params: plan ? choicesFor({ change: null, sort: null, keep: null, visit: "scan", ...plan }) : {} })]);
    expect(screen.getByRole("button", { name: "Show on the map" })).toBeInTheDocument();
  });

  it.each<[IndexKind, Partial<Plan>?]>([["pq"], ["sq"], ["opq"], ["lsh"], ["custom", { change: "pca", keep: "pq" }]])("do not offer the map to an index that has nothing to draw there: %s", (kind, plan) => {
    open([indexOf(kind, { params: plan ? choicesFor({ change: null, sort: null, keep: null, visit: "scan", ...plan }) : {} })]);
    expect(screen.queryByRole("button", { name: "Show on the map" })).toBeNull();
  });

  it("lead to the benchmark, and to a question for this index", () => {
    const { room } = open([IVF]);
    expect(screen.getByRole("link", { name: "Benchmark" })).toHaveAttribute("href", "#benchmark");
    const ask = screen.getByRole("link", { name: "Try a question" });
    expect(ask).toHaveAttribute("href", "#try");
    fireEvent.click(ask);
    expect(room.show).toHaveBeenCalledWith({ indexId: "ivf" });
  });

  it("say which index each of them is for, where there are several", () => {
    open([IVF, indexOf("hnsw")]);
    const own = line("Clusters");
    for (const name of ["Benchmark", "Try a question"]) expect(own.getByRole("link", { name })).toHaveAccessibleDescription("Clusters, 32 cells");
    expect(own.getByRole("button", { name: "Show on the map" })).toHaveAccessibleDescription("Clusters, 32 cells");
    expect(own.getByRole("button", { name: "Remove Clusters, 32 cells" })).toHaveTextContent("Remove");
  });

  it("remove it after a second press, and keep the keyboard near", () => {
    const { room, rerender } = open([IVF, indexOf("hnsw")]);
    fireEvent.click(line("Clusters").getByRole("button", { name: /^Remove (?!index)/ }));
    expect(room.remove).not.toHaveBeenCalled();
    press(/^Remove index /);
    expect(room.remove).toHaveBeenCalledWith("ivf");
    expect(screen.getByText("Removed Clusters, 32 cells")).toBeInTheDocument();
    expect(document.activeElement).toHaveAttribute("id", "your-indexes");

    rerender(<InRoom room={{ ...room, indexes: [IVF] }}><YourIndexes /></InRoom>);
    press("Remove Clusters, 32 cells");
    press(/^Remove index /);
    rerender(<InRoom room={{ ...room, indexes: [] }}><YourIndexes /></InRoom>);
    expect(document.activeElement).toHaveAttribute("id", "your-indexes"); // the section says that there are none now
  });
});
