import { readFileSync } from "node:fs";
import path from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LabDemo } from "@/components/home/LabDemo";
import { codeFailed } from "@/components/home/lab/Stage";
import libraryFile from "@/content/example/library.json";
import questionsFile from "@/content/example/questions.json";
import { trueNearest } from "@/lib/lab/bench";
import { flat } from "@/lib/lab/flat";
import { hnsw } from "@/lib/lab/hnsw";
import { ivf } from "@/lib/lab/ivf";
import { recallOver } from "@/lib/lab/metrics";
import { recipeFor, suggestedParams } from "@/lib/lab/recipes";
import type { BuiltIndex, Vectors } from "@/lib/lab/types";
import { fromBase64, row } from "@/lib/lab/vectors";
import { howManyOf } from "@/lib/lab/words";
import { INDEXES, MEASURES, SETTINGS } from "@/lib/learn/indexes";
import { readable } from "@/lib/utils/evidence";
import { ChannelWorker } from "../../unit/lab/channelWorker";

const { count, dimension: dim } = libraryFile;
const file = new Uint8Array(readFileSync(path.join(__dirname, "../../../public", libraryFile.vectors)));
const vectors: Vectors = { data: new Float32Array(file.slice().buffer), dim, count };
const exact = flat.build(vectors, {}, 0);
const questions = questionsFile.map(({ question, vector_b64 }) => ({ text: question, vector: fromBase64(vector_b64, dim).data }));
const titleOf = (id: string) => libraryFile.documents.find(({ doc_id }) => doc_id === id)?.title ?? "";
const K = 5;
/** How many cells the lab offers first. */
const CELLS = suggestedParams(recipeFor("ivf"), count, dim).nlist;

/** How often the lab's own code was asked for, and whether it gets here. Once it has, it stays for the tests that follow. */
const code = vi.hoisted(() => ({ fetched: 0, arrives: true }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ status: "anonymous" }) }));
vi.mock("@/components/home/lab/Bench", async (original) => {
  code.fetched++;
  if (!code.arrives) throw new Error("ChunkLoadError");
  return original();
});

/** What the lab says of an index when it is measured here with the same questions: the example's, and some of its passages. */
function measured(index: BuiltIndex, settings: Record<string, number>): RegExp {
  const asked = [...questions.map(({ vector }) => vector), ...Array.from({ length: 25 }, (_, i) => row(vectors, Math.floor((i * count) / 25)))];
  const results = asked.map((question) => index.search(question, K, settings));
  const recall = recallOver(results.map(({ hits }) => hits), asked.map((question) => trueNearest(exact, question, K)), K).average;
  const compared = results.reduce((sum, result) => sum + result.passages, 0) / results.length;
  return new RegExp(`^On average over ${asked.length} questions it finds ${recall === 1 ? "all" : `${Math.round(recall * 1000) / 10}%`} of the true nearest and compares ${howManyOf(compared, count)} of the passages\\.$`);
}
const clusters = (nlist = CELLS) => ivf.build(vectors, { nlist }, 1);

/** Says that something is near the screen when a test wants it to be. Links ask for that, too. */
class Observer {
  static made: Observer[] = [];
  readonly watched = new Set<Element>();
  constructor(readonly tell: (entries: Array<{ isIntersecting: boolean; target: Element }>) => void) { Observer.made.push(this); }
  observe(element: Element) { this.watched.add(element); }
  unobserve(element: Element) { this.watched.delete(element); }
  disconnect() { this.watched.clear(); }
}
const comeNear = () => act(() => {
  for (const { watched, tell } of Observer.made) tell([...watched].filter((target) => !target.matches("a")).map((target) => ({ isIntersecting: true, target })));
});

let requests: string[];
const inPieces = (bytes: Uint8Array, pieces = 4) => new ReadableStream<Uint8Array>({
  start(controller) {
    const size = Math.ceil(bytes.length / pieces);
    for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + size));
    controller.close();
  },
});
const brokenOff = () => new ReadableStream<Uint8Array>({
  pull(controller) { controller.error(new TypeError("network error")); },
  start(controller) { controller.enqueue(file.slice(0, 5000)); },
}, { highWaterMark: 1 });
const answerWith = (answer: () => { ok: boolean; status: number; body: ReadableStream<Uint8Array> | null }) =>
  vi.stubGlobal("fetch", vi.fn(async (url: string) => { requests.push(url); return answer(); }));
const whole = () => ({ ok: true, status: 200, body: inPieces(file) });

beforeEach(() => {
  code.arrives = true;
  requests = [];
  answerWith(whole);
  Observer.made = [];
  vi.stubGlobal("IntersectionObserver", Observer);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  // Someone who asked for less motion: the map is where it is going at once.
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: query === "(prefers-reduced-motion: reduce)", addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The lab does real work here, and takes its time over it on a machine that is busy. */
const SOON = { timeout: 60_000 };
vi.setConfig({ testTimeout: 180_000 });
const PROMISE = "The passages of the example, as dots on a map";
const theMap = () => screen.findByRole("application", { name: "Map of the example passages" }, SOON);
const open = async () => {
  const page = render(<LabDemo />);
  comeNear();
  await theMap();
  return page;
};
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
/** The chip for a question shows what the question is about, and is called that and the question. */
const chip = (question: string) => screen.getByRole("button", { name: (name) => name.endsWith(`: ${question}`) });
const slider = (name: string) => screen.getByRole("slider", { name });
const set = (name: string, value: number) => fireEvent.change(slider(name), { target: { value: String(value) } });
const says = (words: RegExp) => screen.findByText(words, undefined, SOON);
const alert = () => screen.findByRole("alert", undefined, SOON);
/** What went into the browser's console: the failure as the visitor reads it, and what caused it. */
const logged = () => vi.mocked(console.error).mock.calls.map(([, error]) => error as Error);
/** The passages under the map, which are listed when someone asks for them. */
const list = () => press("Show the 5 passages found");
const listed = () => within(screen.getByRole("list", { name: "Passages found" })).getAllByRole("listitem");

describe("before anyone wants it", () => {
  it("fetches nothing, neither its code nor the vectors, and says what it will do", async () => {
    render(<LabDemo />);
    expect(screen.getByRole("heading", { name: "Try it here" })).toBeVisible();
    expect(screen.getByText(PROMISE)).toBeInTheDocument();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(code.fetched).toBe(0);
    expect(requests).toEqual([]);
  });
});

describe("while it loads", () => {
  // Before any test that gets the code, which then stays.
  it("says so when its code breaks, and tries again when asked", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    code.arrives = false;
    render(<LabDemo />);
    comeNear();
    expect(await alert()).toHaveTextContent("Something in the lab itself broke. Load the page again.");
    expect(logged()).toEqual([expect.objectContaining({ cause: expect.any(Error) })]);
    // The vectors did not wait for the code. On a slow line that would add a second.
    expect(requests).toEqual([libraryFile.vectors]);
    code.arrives = true;
    press("Try again");
    await theMap();
    expect(code.fetched).toBe(2);
    expect(requests).toEqual([libraryFile.vectors, libraryFile.vectors]);
  });

  it("blames the connection only for a script that did not load, and then not alone", () => {
    const missing = Object.assign(new Error("Failed to load chunk /_next/static/chunks/a.js"), { name: "ChunkLoadError" });
    expect(codeFailed(missing)).toMatchObject({ message: "The lab did not arrive. Check your connection and try again. If that does not help, load the page again.", cause: missing });
    const mistake = new TypeError("x is not a function");
    expect(codeFailed(mistake)).toMatchObject({ message: "Something in the lab itself broke. Load the page again.", cause: mistake });
  });

  const CONNECTION = "The example did not arrive. Check your connection and try again.";
  it.each([
    ["the server fails", () => ({ ok: false, status: 503, body: null }), "The server could not send the example. Try again in a moment, or load the page again.", "HTTP 503"],
    ["another file is there", () => ({ ok: true, status: 200, body: inPieces(file.slice(0, 5000)) }), "The example on the server does not belong to this page any more. Load the page again.", `5000 bytes in place of ${file.length}`],
    ["a longer file is there", () => ({ ok: true, status: 200, body: inPieces(new Uint8Array(file.length + 4)) }), "The example on the server does not belong to this page any more. Load the page again.", `${file.length + 4} bytes in place of ${file.length}`],
    ["the connection cannot be made", () => { throw new TypeError("Failed to fetch"); }, CONNECTION, new TypeError("Failed to fetch")],
    ["the connection breaks off", () => ({ ok: true, status: 200, body: brokenOff() }), CONNECTION, new TypeError("network error")],
  ])("says so when %s, and tries again when asked", async (_, answer, words, cause) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    answerWith(answer);
    render(<LabDemo />);
    comeNear();
    expect(await alert()).toHaveTextContent(words);
    expect(logged().map((error) => [error.message, error.cause])).toEqual([[words, cause]]);
    answerWith(whole);
    press("Try again");
    expect(screen.queryByRole("alert")).toBeNull();
    await theMap();
  });

  it("has nothing to say when the visitor leaves before it is there", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    let stopped = false;
    vi.stubGlobal("fetch", (_: string, { signal }: { signal: AbortSignal }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => { stopped = true; reject(signal.reason); });
    }));
    const { unmount } = render(<LabDemo />);
    comeNear();
    unmount();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(stopped).toBe(true);
    expect(error).not.toHaveBeenCalled();
  });

  it("starts at the first touch, too", async () => {
    render(<LabDemo />);
    fireEvent.pointerDown(screen.getByText(PROMISE));
    await theMap();
  });

  it("shows how much has arrived", async () => {
    let send!: ReadableStreamDefaultController<Uint8Array>;
    answerWith(() => ({ ok: true, status: 200, body: new ReadableStream({ start(controller) { send = controller; } }) }));
    render(<LabDemo />);
    comeNear();
    await waitFor(() => expect(requests).toHaveLength(1), SOON);
    const bar = screen.getByRole("progressbar", { name: "Loading the lab" });
    expect(bar).not.toHaveAttribute("aria-valuenow");
    send.enqueue(file.slice(0, file.length / 4));
    await waitFor(() => expect(bar).toHaveAttribute("aria-valuenow", "25"));
    send.enqueue(file.slice(file.length / 4));
    send.close();
    await theMap();
  });
});

describe("the map", () => {
  it("shows the question that was chosen, with the passages the exact scan finds", async () => {
    await open();
    list();
    for (const { text, vector } of [questions[0], questions[3]]) {
      fireEvent.click(chip(text));
      expect(chip(text)).toHaveAttribute("aria-pressed", "true");
      // In full: on a phone's map there is no room for it.
      expect(screen.getByText("Example question:").closest("p")).toHaveTextContent(`Example question: ${text}`);
      const nearest = trueNearest(exact, vector, K).map(({ id }) => libraryFile.passages[id]);
      expect(listed()).toHaveLength(nearest.length);
      nearest.forEach((passage, i) => {
        // By the title it has in the example above the lab.
        expect(within(listed()[i]).getByText(titleOf(passage.doc_id))).toBeVisible();
        expect(listed()[i]).toHaveTextContent(`Passage ${passage.chunk_index + 1} `);
        // Most passages begin inside a word. They are shown from the next one on.
        const { text: begins, before } = readable(passage);
        expect(listed()[i].textContent).toContain(`${before ? "… " : ""}${begins.slice(0, 40)}`);
      });
    }
  });

  it("calls every file by its title, and still says what kind of file it is", async () => {
    await open();
    const files = within(screen.getByRole("group", { name: "Files on the map" })).getAllByRole("button").map((file) => file.textContent);
    expect(files).toHaveLength(libraryFile.documents.length);
    for (const { title, chunk_count } of libraryFile.documents) expect(files).toContain(`${title}${chunk_count} passages`);
    expect(await theMap()).toHaveAccessibleDescription(/the example question sits nearest to From the Earth to the Moon, passage 58\./);
    list();
    fireEvent.click(chip(questions[2].text));
    // The table of launches is a CSV file, and nothing else on the page says so.
    expect(listed().find((one) => one.textContent?.includes("Space missions, 1957 to 2026"))).toHaveTextContent(/· CSV/);
  });

  it("lists what was found when asked, and puts the list away again", async () => {
    await open();
    expect(screen.queryByRole("list", { name: "Passages found" })).toBeNull();
    const line = screen.getByRole("button", { name: "Show the 5 passages found" });
    expect(line).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(line);
    expect(listed()).toHaveLength(K);
    expect(line).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(line.getAttribute("aria-controls") ?? "")).toContainElement(listed()[0]);
    press("Hide the passages");
    expect(screen.queryByRole("list", { name: "Passages found" })).toBeNull();
  });

  it("has the questions under the same short names as the example above the lab", async () => {
    await open();
    const chips = within(screen.getByRole("group", { name: "Example questions" })).getAllByRole("button");
    expect(chips.map((one) => [one.textContent, one.getAttribute("aria-label")])).toEqual(
      ["Food", "Sleep", "Voyager", "Water", "Stars"].map((about, i) => [about, `${about}: ${questions[i].text}`]),
    );
  });

  it("explains itself to someone who wonders why a dot nearby was not found", async () => {
    await open();
    press("How to read this map");
    expect(screen.getByRole("dialog", { name: "How to read this map" })).toHaveTextContent(/dots can look closer than they are\. ?The two directions of the map hold [\d.]+% of the differences between the vectors\./);
  });
});

describe("building an index", () => {
  it("builds it for real, shows it on the map and measures it", async () => {
    await open();
    // One thing to do, and nothing that waits for an index: what it is set, searched and measured with comes with it.
    expect(screen.getAllByRole("button", { name: /^Build/ }).map((one) => one.textContent)).toEqual([expect.stringContaining("Build Clusters")]);
    expect(screen.queryByRole("slider")).toBeNull();
    for (const later of ["Cells", "Cells searched", MEASURES.recall.label, "What the numbers mean"]) expect(screen.queryByText(later)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Exact scan" })).toBeNull();
    // What the map shows until then explains itself.
    expect(screen.getByText(/^Until then the map shows what the/)).toHaveTextContent("Until then the map shows what the exact scan finds.");
    expect(screen.getByText("Start here: build it, then look at the map.")).toBeInTheDocument(); // and what to press is said
    press("exact scan: what it means");
    expect(screen.getByRole("dialog")).toHaveTextContent(INDEXES.flat.idea);
    press("exact scan: what it means");
    press("Build Clusters");
    expect(await says(new RegExp(`^Built with ${CELLS} cells`))).toHaveTextContent(/ cells in .+ m?s, .+ KB/);
    await says(measured(clusters(), { nprobe: 1 }));
    expect(await theMap()).toHaveAccessibleDescription(new RegExp(`sorted into ${CELLS} cells; the search opened 1 of them`));
    // On a phone the map is a screen further down.
    const place = screen.getByRole("link", { name: "See it on the map" }).getAttribute("href")?.slice(1) ?? "";
    expect(document.getElementById(place)).toContainElement(await theMap());
    // The time comes a moment later, beside that of the exact scan.
    await says(/^Time per question of Clusters:/);
    // The exact scan needs no building: it is there to be measured against.
    await says(new RegExp(`^Finds 100%, compares all ${count}, takes .+ m?s$`));
    expect(slider("Cells")).toHaveValue(String(CELLS));
  });

  it("lists what the index missed beside what it found", async () => {
    await open();
    press("Build Clusters");
    await says(measured(clusters(), { nprobe: 1 }));
    const search = clusters().search(questions[0].vector, K, { nprobe: 1 }).hits.map(({ id }) => id);
    const nearest = trueNearest(exact, questions[0].vector, K).map(({ id }) => id);
    const missed = nearest.filter((id) => !search.includes(id));
    expect(missed).not.toHaveLength(0);
    fireEvent.click(await screen.findByRole("button", { name: "Show what was found and missed" }, SOON));
    expect(listed().filter((one) => /Missed: /.test(one.textContent ?? ""))).toHaveLength(missed.length);
  });

  it("shows how far it is, builds once however often it is pressed, and leaves the keyboard where it is", async () => {
    const building = vi.spyOn(ivf, "build");
    await open();
    const button = screen.getByRole("button", { name: "Build Clusters" });
    fireEvent.click(button);
    expect(screen.getByRole("progressbar", { name: "Building Clusters" })).toBeInTheDocument();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button).toBeEnabled(); // switched off, it would lose the focus
    fireEvent.click(button);
    await says(/^Time per question of Clusters:/);
    expect(building).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("progressbar", { name: "Building Clusters" })).toBeNull();
  });

  it("measures again when a search setting changes, and does not build again for it", async () => {
    const building = vi.spyOn(ivf, "build");
    await open();
    press("Build Clusters");
    await says(measured(clusters(), { nprobe: 1 }));
    const time = async () => (await says(/^Time per question of Clusters:/)).parentElement;
    await waitFor(async () => expect(await time()).toHaveClass("font-semibold"), SOON);
    const four = measured(clusters(), { nprobe: 4 });
    building.mockClear();
    set("Cells searched", 4);
    await says(four);
    expect(await theMap()).toHaveAccessibleDescription(/the search opened 4 of them/);
    // The time of the setting before stays, lighter, until this one has been timed.
    expect(await time()).not.toHaveClass("font-semibold");
    await waitFor(async () => expect(await time()).toHaveClass("font-semibold"), SOON);
    expect(building).not.toHaveBeenCalled();
  });

  it("says how many passages it compared, and never more than there are", async () => {
    await open();
    press("Build Clusters");
    await says(measured(clusters(), { nprobe: 1 }));
    set("Cells searched", CELLS);
    // Before the passages it compares the center of every cell, and those are not passages.
    await says(new RegExp(`compares all ${count} of the passages\\.$`));
    expect((await says(/^Compared by Clusters:/)).parentElement).toHaveTextContent(new RegExp(`: ${count}, the exact scan ${count}$`));
  });

  it("says so when the exact scan cannot be timed, shows the time of an index all the same, and times it when asked", async () => {
    // The first is the one that says which passages are nearest, the second is timed.
    const real = flat.build;
    let built = 0;
    vi.spyOn(flat, "build").mockImplementation((...input) => {
      if (++built === 2) throw new Error("no room left");
      return real(...input);
    });
    await open();
    await waitFor(() => expect(built).toBe(2), SOON);
    press("Build Clusters");
    // It is said where its time would be.
    expect(await alert()).toHaveTextContent("The exact scan could not be timedThe lab could not finish this: no room left.");
    const time = await says(/^Time per question of Clusters:/);
    expect(time.parentElement).toHaveTextContent(/ m?s$/); // and no time of the exact scan after it
    press("Try again");
    await says(new RegExp(`^Finds 100%, compares all ${count}, takes .+ m?s$`));
    expect(screen.queryByRole("alert")).toBeNull();
    expect((await says(/^Time per question of Clusters:/)).parentElement).toHaveTextContent(/, the exact scan .+ m?s$/);
  });

  it("waits for the button when a build setting changes", async () => {
    await open();
    press("Build Clusters");
    await says(new RegExp(`^Built with ${CELLS} cells`));
    set("Cells", 8);
    expect(screen.getByText(new RegExp(`^Built with ${CELLS} cells`))).toBeInTheDocument();
    press("Build again");
    await says(/^Built with 8 cells/);
    expect(slider("Cells searched")).toHaveAttribute("max", "8");
    await says(measured(clusters(8), { nprobe: 1 }));
  });

  it("keeps the numbers of one recipe in sight while the other is open", async () => {
    await open();
    press("Build Clusters");
    await says(/^Time per question of Clusters:/);
    press("Graph");
    expect(screen.queryByRole("slider", { name: "Cells" })).toBeNull();
    expect(screen.getByRole("button", { name: "Clusters" }).closest("li")).toHaveTextContent(/Finds [\d.]+%, compares \d+, takes .+ m?s/);
    // It is not built yet, so there is nothing of it to show.
    expect(await theMap()).not.toHaveAccessibleDescription(/sorted into|linked into/);
    press("Build Graph");
    await says(measured(hnsw.build(vectors, { M: 4 }, 1), { efSearch: K }));
    expect(await theMap()).toHaveAccessibleDescription(/linked into a graph/);
  });

  it("explains every word and number of it where it stands", async () => {
    await open();
    const explains = (button: string, words: string) => {
      press(button);
      expect(screen.getByRole("dialog")).toHaveTextContent(words);
      press(button);
    };
    const leadsOn = (button: string, to: string) => {
      press(button);
      expect(screen.getByRole("link", { name: "Read more" })).toHaveAttribute("href", to);
      press(button);
    };
    explains("IVF: what it means", INDEXES.ivf.origin);
    explains("IVF: what it means", INDEXES.ivf.search[0]);
    press("Build Clusters");
    await says(measured(clusters(), { nprobe: 1 }));
    explains("nlist: what it means", SETTINGS.nlist.raising.accuracy.text);
    explains("nprobe: what it means", SETTINGS.nprobe.raising.accuracy.text);
    leadsOn("IVF: what it means", "/learn/glossary#ivf");
    leadsOn("nlist: what it means", "/learn/glossary#nlist");
    for (const measure of [MEASURES.recall, MEASURES.compared, MEASURES.time]) explains("What the numbers mean", measure.what);
    explains("What the numbers mean", "No index here will feel faster.");
    explains("What the numbers mean", `Measured with the ${questions.length} questions of the example and 25 passages used as questions.`);
  });

  it("says what went wrong, and builds when asked again", async () => {
    await open();
    vi.spyOn(ivf, "build").mockImplementationOnce(() => { throw new Error("no room left"); });
    press("Build Clusters");
    expect(await screen.findByRole("alert", undefined, SOON)).toHaveTextContent("The lab could not finish this: no room left.");
    press("Try again");
    await says(new RegExp(`^Built with ${CELLS} cells`));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("a visitor without an account", () => {
  it("can do all of it without a request to the server, and leaves nothing running", async () => {
    ChannelWorker.made = [];
    vi.stubGlobal("Worker", ChannelWorker);
    const { unmount } = render(<LabDemo />);
    expect(ChannelWorker.made).toEqual([]);
    comeNear();
    await theMap();
    press("Build Clusters");
    await says(/^Time per question of Clusters:/);
    fireEvent.click(chip(questions[1].text));
    press("Graph");
    press("Build Graph");
    await says(/^Time per question of Graph:/);
    expect(requests).toEqual([libraryFile.vectors]);
    unmount();
    expect(ChannelWorker.made.length).toBeGreaterThan(2);
    expect(ChannelWorker.made.filter(({ ended }) => !ended)).toEqual([]);
  });

  it("is told in one line where to read on", () => {
    render(<LabDemo />);
    // In one line, because How it works says it under the same words.
    expect(screen.getByRole("link", { name: "What these indexes are for" })).toHaveAttribute("href", "/learn/vector-indexes#indexes");
    expect(screen.queryByText(/With a million vectors/)).toBeNull();
  });
});
