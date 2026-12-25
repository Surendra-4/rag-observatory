import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LabRoomContext } from "@/components/indexes/lab/room";
import { TryQuestion } from "@/components/indexes/lab/TryQuestion";
import { setToken } from "@/lib/auth/token";
import { choicesFor } from "@/lib/lab/custom";
import { placeOnMap } from "@/lib/lab/pca";
import { INDEXES } from "@/lib/learn/indexes";
import { formatScore } from "@/lib/utils/format";
import { held, json, refusedForNow } from "../../../unit/studyServer";
import { benchmarkOf } from "../madeUp";
import { build, conversation, embedded, InRoom, now, ready, someoneNew, vectorsFor, type Who } from "./person";

const who = vi.hoisted((): Who => ({ id: "", library: [], conversations: [] }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: { id: who.id } }) }));
vi.mock("@/lib/ask/AskContext", () => ({ useAsk: () => who }));

afterEach(() => {
  cleanup(); // before signing out, which empties the room
  setToken(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const QUESTION = "Who pays for repairs?";
const page = <InRoom><TryQuestion /></InRoom>;
async function open() {
  const shown = render(page);
  await ready();
  return shown;
}
const field = () => screen.getByRole("textbox", { name: "Your question" });
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
async function ask(text: string) {
  fireEvent.change(field(), { target: { value: text } });
  await press("Search");
}
const openSettings = (of: string) => press(`Settings of ${of}`);
const slider = (name: string) => screen.getByRole("slider", { name });
const toStart = (name: string) => act(async () => { fireEvent.keyDown(slider(name), { key: "Home" }); });
const chooses = (id: string) => act(async () => { fireEvent.change(screen.getByRole("combobox", { name: "Index" }), { target: { value: id } }); });
/** What came of the question, in a sentence. The map further on has a status of its own. */
const said = () => screen.getAllByRole("status")[0];
const says = (text: string | RegExp) => waitFor(() => expect(said()).toHaveTextContent(text));
/** What stands in one of the two lists: the look of the mark and the text of each passage. */
const found = (name: string) =>
  within(screen.getByRole("region", { name })).getAllByRole("listitem").map((one) => [one.querySelector("[data-mark]")!.getAttribute("data-mark"), one.textContent]);

describe("before a question", () => {
  it("leaves it to the top of the room to say why, when there are no passages or they cannot be read", async () => {
    someoneNew(who);
    await open();
    const nothing = (status: "empty" | "failed") => render(<LabRoomContext.Provider value={{ ...now.room, status }}><TryQuestion /></LabRoomContext.Provider>).container;
    expect(nothing("empty")).toBeEmptyDOMElement();
    expect(nothing("failed")).toBeEmptyDOMElement();
  });

  it("says that the passages are being read, and then what a question costs", async () => {
    someoneNew(who);
    render(page);
    expect(screen.getByText("Reading your passages")).toBeInTheDocument();
    await ready();
    expect(screen.queryByText("Reading your passages")).not.toBeInTheDocument();
    expect(field()).toHaveAccessibleDescription(/^A new question counts as one search toward your limit\./);
  });

  it("says when a question is longer than the server takes, and neither cuts nor sends it", async () => {
    const server = someoneNew(who);
    await open();
    await ask("a".repeat(2001));
    expect(field()).toHaveValue("a".repeat(2001));
    expect(field()).toHaveAccessibleDescription(/^A question can have at most 2,000 characters\. Shorten it to ask it\. 2,001 of 2,000 characters/);
    expect(embedded(server)).toEqual([]);
  });

  it("asks for one when there is none", async () => {
    const server = someoneNew(who);
    await open();
    await ask("   ");
    expect(field()).toBeInvalid();
    expect(screen.getByText("Type a question first.")).toBeInTheDocument();
    fireEvent.change(field(), { target: { value: "W" } });
    expect(screen.queryByText("Type a question first.")).not.toBeInTheDocument();
    expect(embedded(server)).toEqual([]);
  });
});

describe("with only the exact scan", () => {
  it("shows what that finds, puts it on the map, and leads to building an index", async () => {
    someoneNew(who);
    await open();
    expect(screen.getByRole("link", { name: "Build an index" })).toHaveAttribute("href", "#kinds");
    expect(screen.queryByRole("combobox", { name: "Index" })).not.toBeInTheDocument();
    // It is there before it has something to say, or a screen reader would miss the first time.
    expect(said()).toBeEmptyDOMElement();
    await ask(QUESTION);
    await says("The exact scan compared your question with all 120 passages.");
    expect(screen.getByRole("heading", { name: QUESTION })).toBeInTheDocument();
    expect(found("Exact scan").map(([mark]) => mark)).toEqual(Array(5).fill("found"));
    const { shown, projection } = now.room;
    expect(shown).toMatchObject({ indexId: null, question: { text: QUESTION, found: { length: 5 }, truth: { length: 5 } } });
    expect(shown.question!.at).toEqual(placeOnMap(projection!, vectorOf(QUESTION)));
  });
});

/** The vector the server gives for a text. */
function vectorOf(text: string): Float32Array {
  const bytes = Uint8Array.from(atob(vectorsFor([text]).vectors_b64), (letter) => letter.charCodeAt(0));
  return new Float32Array(bytes.buffer);
}

describe("a question in an index", () => {
  it("stands beside the exact scan: what each found, what was missed and why, and how much work it was", async () => {
    someoneNew(who);
    await open();
    const index = await build({ kind: "ivf", params: { nprobe: 1 } });
    await ask(QUESTION);
    await says(/^Clusters, 11 cells found/);

    const own = await now.room.lab!.search(index.id, vectorOf(QUESTION), 5, { nprobe: 1 });
    const truth = await now.room.lab!.search(now.room.exact!.id, vectorOf(QUESTION), 5);
    const right = truth.hits.filter(({ id }) => own.hits.some((hit) => hit.id === id)).length;
    expect(right).toBeGreaterThan(0);
    expect(right).toBeLessThan(5);
    await says(`Clusters, 11 cells found ${right} of the 5 nearest passages, and compared your question with ${own.passages} of your passages.`);
    // The centers it went by are no passages: the list says the same number as the sentence.
    expect(own.passages).toBeLessThan(own.compared);
    expect(screen.getByRole("region", { name: "Clusters, 11 cells" })).toHaveTextContent(`Compared ${own.passages}`);

    expect(found("Clusters, 11 cells")).toHaveLength(own.hits.length);
    const exact = found("Exact scan");
    expect(exact.map(([mark]) => mark)).toEqual(truth.hits.map(({ id }) => (own.hits.some((hit) => hit.id === id) ? "found" : "missed")));
    expect(exact.find(([mark]) => mark === "missed")![1]).toMatch(/Missed\. It is in cell \d+, which was not searched\./);
    const { id, score } = truth.hits[0];
    expect(exact[0][1]).toContain(`How passage ${id} begins.`);
    expect(exact[0][1]).toContain(`Similarity: ${formatScore(score)}`);
    expect(screen.getByRole("region", { name: "Exact scan" })).toHaveTextContent("Compared all 120");

    expect(now.room.shown).toMatchObject({ indexId: index.id, question: { text: QUESTION, found: own.hits, truth: truth.hits, steps: [{ type: "cells" }] } });
    expect(screen.getByRole("link", { name: "See it on the map" })).toHaveAttribute("href", "#question-map");
  });

  it("has what was found right under the search, and the settings of the index above it, closed", async () => {
    someoneNew(who);
    await open();
    await build({ kind: "ivf" });
    expect(screen.queryByRole("slider")).toBeNull();
    await openSettings("Clusters, 11 cells");
    const inOrder = [screen.getByRole("combobox", { name: "Index" }), slider("Passages to find"), slider("Cells searched"), field(), screen.getByRole("button", { name: "Search" }), said()];
    for (const [i, one] of inOrder.slice(1).entries()) expect(inOrder[i].compareDocumentPosition(one) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await openSettings("Clusters, 11 cells"); // the same button closes them
    expect(screen.queryByRole("slider")).toBeNull();
  });

  it("says in steps what the index did", async () => {
    someoneNew(who);
    await open();
    await build({ kind: "hnsw" });
    await ask(QUESTION);
    await says(/^Graph, 16 links found/);
    expect(screen.getByRole("heading", { name: "What this index did" })).toBeInTheDocument();
    expect(screen.getByText(INDEXES.hnsw.idea)).toBeInTheDocument();
    expect(screen.getByText("Bottom layer")).toBeInTheDocument();
    expect(screen.getAllByText(/passages? compared, (staying at|moving from) .+, passage \d+/).length).toBeGreaterThan(0);
  });

  it("says it of the later kinds too: leaves, and the parts of an index someone put together", async () => {
    someoneNew(who);
    await open();
    const trees = await build({ kind: "trees" });
    const own = await build({ kind: "custom", params: choicesFor({ change: "opq", sort: "imi", keep: "sq", visit: "scan" }) });
    await ask(QUESTION);
    const steps = () => within(screen.getByRole("list", { name: "What this index did" })).getAllByRole("listitem").map((step) => [step.querySelector("h4")!.textContent, step.querySelector("p")!.textContent]);
    await says(/^Your own: rotated \+ two-part clusters \+ rounded found/);
    expect(steps()).toEqual([
      ["Change the question", "Turned like the vectors"], ["Compare each half with its centers", expect.stringMatching(/^\d+ centers compared$/)], ["Pick the nearest cells", expect.stringMatching(/^(Cells? \d|All)/)],
      ["Score the rounded vectors in them", expect.stringMatching(/^\d+ rounded vectors? scored$/)], ["Re-check the best", expect.stringMatching(/^\d+ passages compared again in full, 5 returned$/)],
    ]);
    // Its idea is to be put together, which says nothing about this one.
    expect(screen.queryByText(INDEXES.custom.idea)).toBeNull();
    // Every comparison is told of, and none twice.
    const { compared, steps: went = [] } = await now.room.lab!.search(own.id, vectorOf(QUESTION), 5, { explain: true });
    const [centers, scored, again] = [1, 3, 4].map((i) => Number.parseInt(steps()[i][1]!, 10));
    expect(went.map(({ type }) => type)).toEqual(["cells", "codes", "rerank"]);
    expect(centers + scored + again).toBe(compared);

    await chooses(trees.id);
    await says(/^Trees, \d+ trees found/);
    expect(steps().map(([name]) => name)).toEqual(expect.arrayContaining(["Go down the trees", "Compare with what is in them", "Return the best"]));
    expect(steps()[0][1]).toMatch(/^\d+ planes tested, and one leaf opened in (each|\d+) of the \d+ trees$/);
  });

  it("says when the scores are estimates: those of codes that were not checked again", async () => {
    someoneNew(who);
    await open();
    await build({ kind: "pq", params: { rerank: 0 } });
    await ask(QUESTION);
    await says(/^Compressed, \d+ parts found/);
    const scores = (name: string | RegExp) => within(screen.getByRole("region", { name })).getAllByText(/similarity:$/i).map((label) => label.textContent);
    expect(new Set(scores(/^Compressed/))).toEqual(new Set(["Estimated similarity: "]));
    expect(new Set(scores("Exact scan"))).toEqual(new Set(["Similarity: "]));
    await openSettings(now.room.indexes[0].name);
    fireEvent.keyDown(slider("Passages re-checked"), { key: "End" });
    await waitFor(() => expect(new Set(scores(/^Compressed/))).toEqual(new Set(["Similarity: "])));
  });

  it("costs one search, whatever is changed about it afterwards", async () => {
    const server = someoneNew(who);
    await open();
    const graph = await build({ kind: "hnsw" });
    await build({ kind: "ivf" });
    await ask(QUESTION);
    await says(/^Clusters, 11 cells found .+ compared your question with \d+ of your passages\.$/);
    const before = said().textContent;

    await openSettings("Clusters, 11 cells");
    await toStart("Cells searched");
    await waitFor(() => expect(said().textContent).not.toBe(before));
    await toStart("Passages to find");
    await says(/(found|missed) the nearest passage, and compared/);
    expect(found("Exact scan")).toHaveLength(1);
    await chooses(graph.id);
    await says("Graph, 16 links found the nearest passage");
    expect(now.room.shown).toMatchObject({ indexId: graph.id, question: { text: QUESTION, found: { length: 1 } } });
    await ask(QUESTION);
    expect(embedded(server)).toEqual([[QUESTION]]);
  });

  it("goes to the index that is put on the map, or else to the newest", async () => {
    someoneNew(who);
    await open();
    const graph = await build({ kind: "hnsw" });
    const clusters = await build({ kind: "ivf" });
    act(() => now.room.show({ indexId: null }));
    const chosen = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Index" }).value;
    act(() => now.room.show({ indexId: graph.id }));
    expect(chosen()).toBe(graph.id);
    act(() => now.room.show({ indexId: null }));
    expect(chosen()).toBe(graph.id);
    act(() => now.room.remove(graph.id));
    expect(chosen()).toBe(clusters.id);
  });

  it("is asked in another index when its own is removed", async () => {
    someoneNew(who);
    await open();
    await build({ kind: "hnsw" });
    const clusters = await build({ kind: "ivf" });
    await chooses(clusters.id);
    await ask(QUESTION);
    await says(/^Clusters, 11 cells found/);
    await act(async () => { now.room.remove(clusters.id); });
    await says(/^Graph, 16 links found/);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("and also when that happens while it is searched: that is no failure", async () => {
    someoneNew(who);
    await open();
    await build({ kind: "hnsw" });
    const clusters = await build({ kind: "ivf" });
    await chooses(clusters.id);
    const { lab } = now.room;
    const search = lab!.search.bind(lab);
    const searching = held<void>();
    vi.spyOn(lab!, "search").mockImplementation(async (id, ...given) => {
      if (id !== clusters.id) return search(id, ...given);
      await searching.promise;
      throw new DOMException("This was stopped.", "AbortError");
    });
    await ask(QUESTION);
    await act(async () => { searching.give(); });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await act(async () => { now.room.remove(clusters.id); });
    await says(/^Graph, 16 links found/);
  });

  it("is not asked again because its index was measured meanwhile", async () => {
    someoneNew(who);
    await open();
    const index = await build({ kind: "ivf" });
    await ask(QUESTION);
    await says(/^Clusters, 11 cells found/);
    const search = vi.spyOn(now.room.lab!, "search");
    await act(async () => { now.room.setBenchmark(index.id, benchmarkOf({ settings: { nprobe: 4 } })); });
    expect(search).not.toHaveBeenCalled();
    await openSettings("Clusters, 11 cells");
    await toStart("Cells searched");
    expect(search).toHaveBeenCalled();
  });

  it("is back on the map for someone who goes there from its results, after it was taken off", async () => {
    someoneNew(who);
    await open();
    const { id: indexId } = await build({ kind: "ivf" });
    await ask(QUESTION);
    await waitFor(() => expect(now.room.shown.question?.text).toBe(QUESTION));
    act(() => now.room.show({ indexId: null }));
    expect(now.room.shown.question).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "See it on the map" }));
    expect(now.room.shown).toMatchObject({ indexId, question: { text: QUESTION } });
  });

  it("stays off the map once somebody took it off, whatever index is shown then, until they want it back", async () => {
    someoneNew(who);
    await open();
    const graph = await build({ kind: "hnsw" });
    const clusters = await build({ kind: "ivf" });
    await ask(QUESTION);
    await waitFor(() => expect(now.room.shown.question?.text).toBe(QUESTION));
    const link = () => screen.getByRole("link", { name: "See it on the map" });
    expect(link()).toHaveClass("xl:hidden"); // on a wide screen the map is beside it
    act(() => now.room.show({ question: null }));
    expect(link()).not.toHaveClass("xl:hidden");
    await chooses(graph.id);
    await says(/^Graph, 16 links found/);
    await openSettings("Graph, 16 links");
    await toStart("Passages to find");
    await says("Graph, 16 links found the nearest passage");
    expect(now.room.shown).toEqual({ question: null, indexId: graph.id });

    fireEvent.click(link());
    expect(now.room.shown).toMatchObject({ indexId: graph.id, question: { text: QUESTION } });
    act(() => now.room.show({ indexId: clusters.id })); // now it goes along again
    await waitFor(() => expect(now.room.shown).toMatchObject({ indexId: clusters.id, question: { text: QUESTION } }));
  });

  it("does not keep the next question off the map", async () => {
    someoneNew(who);
    await open();
    await ask(QUESTION);
    await waitFor(() => expect(now.room.shown.question?.text).toBe(QUESTION));
    act(() => now.room.show({ question: null }));
    await ask("What is a lease?");
    await waitFor(() => expect(now.room.shown.question?.text).toBe("What is a lease?"));
  });

  it("goes on the map as soon as there is one", async () => {
    someoneNew(who);
    await open();
    const { room } = now;
    const show = vi.fn();
    const at = (projection: typeof room.projection) => <LabRoomContext.Provider value={{ ...room, projection, show }}><TryQuestion /></LabRoomContext.Provider>;
    cleanup();
    const { rerender } = render(at(null));
    await ask(QUESTION);
    await says(/^The exact scan compared/);
    expect(show).not.toHaveBeenCalled();
    rerender(at(room.projection));
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ indexId: null, question: expect.objectContaining({ text: QUESTION }) }));
  });
});

describe("a past question", () => {
  it("is searched as soon as it is picked", async () => {
    const server = someoneNew(who, 120, [conversation("What is a lease?", ["And for pets?", "Who pays for pets?"])]);
    await open();
    await press("Your past questions");
    const panel = screen.getByRole("dialog", { name: "Your past questions" });
    expect(within(panel).getAllByRole("listitem").map((one) => one.textContent)).toEqual(["Who pays for pets?", "What is a lease?"]);
    await press("Who pays for pets?");
    await says(/^The exact scan compared/);
    expect(field()).toHaveValue("Who pays for pets?");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(embedded(server)).toEqual([["Who pays for pets?"]]);
  });

  it("takes the place of one that is still on its way", async () => {
    const server = someoneNew(who, 120, [conversation("What is a lease?")]);
    await open();
    const slow = held<Response>();
    server.onEmbed = (texts) => (texts[0] === QUESTION ? slow.promise : json(vectorsFor(texts)));
    await ask(QUESTION);
    await press("Your past questions");
    await press("What is a lease?");
    await says(/^The exact scan compared/);
    await act(async () => { slow.give(json(vectorsFor([QUESTION]))); });
    expect(screen.getByRole("heading", { name: "What is a lease?" })).toBeInTheDocument();
    expect(field()).toHaveValue("What is a lease?");
  });

  it("is not offered to someone who has none", async () => {
    someoneNew(who);
    await open();
    expect(screen.queryByRole("button", { name: "Your past questions" })).not.toBeInTheDocument();
  });
});

describe("when it goes wrong", () => {
  it("says why in the server's words, keeps the earlier results under their own question, and tries again", async () => {
    const server = someoneNew(who);
    await open();
    await ask(QUESTION);
    await says(/^The exact scan compared/);
    server.onEmbed = () => refusedForNow();
    await ask("What is a lease?");
    expect(screen.getByRole("alert")).toHaveTextContent("Your question was not searchedToo many searches. Try again in 20 seconds.");
    expect(screen.getByRole("heading", { name: QUESTION })).toBeInTheDocument();

    const answer = held<Response>();
    server.onEmbed = () => answer.promise;
    await press("Try again");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await act(async () => { answer.give(json(vectorsFor(["What is a lease?"]))); });
    await waitFor(() => expect(screen.getByRole("heading", { name: "What is a lease?" })).toBeInTheDocument());
    expect(screen.queryByRole("heading", { name: QUESTION })).not.toBeInTheDocument();
  });

  it("reads the passages again when the server has another model now", async () => {
    const server = someoneNew(who);
    await open();
    server.onEmbed = (texts) => json(vectorsFor(texts, "another-model"));
    await ask(QUESTION);
    expect(screen.getByRole("alert")).toHaveTextContent(/They have to be read again first\./);
    const reads = () => server.sent.filter(({ path }) => path === "/api/v1/lab/vectors").length;
    expect(reads()).toBe(1);
    await press("Try again");
    await waitFor(() => expect(reads()).toBe(2));
  });

  it("says that a search failed, though the question was not refused", async () => {
    someoneNew(who);
    await open();
    vi.spyOn(now.room.lab!, "search").mockRejectedValue(new Error("Your device is out of memory."));
    await ask(QUESTION);
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Your device is out of memory."));
  });

  it("shows only what the latest question found, though an earlier one is answered after it", async () => {
    someoneNew(who);
    await open();
    const { lab } = now.room;
    const search = lab!.search.bind(lab);
    const late = held<void>();
    vi.spyOn(lab!, "search").mockImplementationOnce(async (...given) => { await late.promise; return search(...given); });
    await ask(QUESTION);
    await ask("What is a lease?");
    await waitFor(() => expect(screen.getByRole("heading", { name: "What is a lease?" })).toBeInTheDocument());
    await act(async () => { late.give(); });
    expect(screen.queryByRole("heading", { name: QUESTION })).not.toBeInTheDocument();
  });
});

describe("after a look at another room", () => {
  it("the question, its settings and what was found are still there, and cost nothing", async () => {
    const server = someoneNew(who);
    const { unmount } = await open();
    await build({ kind: "ivf" });
    await openSettings("Clusters, 11 cells");
    await toStart("Cells searched");
    await toStart("Passages to find");
    await ask(QUESTION);
    await says(/the nearest passage, and compared/);
    const before = said().textContent;
    unmount();

    render(page);
    expect(field()).toHaveValue(QUESTION);
    await openSettings("Clusters, 11 cells");
    expect(slider("Passages to find")).toHaveValue("1");
    expect(slider("Cells searched")).toHaveAttribute("aria-valuetext", "1");
    await says(before!);
    expect(embedded(server)).toHaveLength(1);
  });
});
