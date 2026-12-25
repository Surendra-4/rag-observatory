import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StepsThread, detailOf } from "@/components/ask/steps/StepsThread";
import type { PassageMapProps } from "@/components/lab/PassageMap";
import type { DocumentSummary } from "@/lib/api";
import type { LabVectorsPage } from "@/lib/api/lab";
import type { MeaningSearchStep, SearchSteps } from "@/lib/api/steps";
import { setToken } from "@/lib/auth/token";
import { signInAs } from "../setup/accountServer";
import { ChannelWorker } from "../unit/lab/channelWorker";
import { CAMELS, COLONIES, OTTERS, PENGUINS, everythingOn, followUp } from "../unit/penguins";
import { held, json, packed, standInForFetch, type Sent } from "../unit/studyServer";

/** The Ask room around the steps: which file the question was limited to, and the person's files. */
const room = vi.hoisted(() => ({ asked: { lookIn: null as string | null }, library: [] as DocumentSummary[], libraryError: null, refreshLibrary: () => {} }));
vi.mock("@/lib/ask/AskContext", () => ({ useAsk: () => room }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: { id: "asha" } }) }));

/** What the map was given last, and whether its code gets here. Once it has, it stays for the tests that follow. */
const drawn = vi.hoisted(() => ({ with: null as PassageMapProps | null, arrives: true }));
vi.mock("@/components/lab/PassageMap", async (original) => {
  if (!drawn.arrives) throw new Error("ChunkLoadError");
  const { PassageMap } = await original<typeof import("@/components/lab/PassageMap")>();
  return { PassageMap: (props: PassageMapProps) => { drawn.with = props; return <PassageMap {...props} />; } };
});

/** The passages as the lab reads them: by file, so not in the order of any search. The one on penguins has the vector of the question. */
const VECTORS: Record<string, number[]> = { [CAMELS]: [1, 0, 0, 0], [COLONIES]: [0, 1, 0, 0], [OTTERS]: [0, 0, 1, 0], [PENGUINS]: [0.7, 0.7, -0.1, 0.1] };
const ROWS = Object.keys(VECTORS);

let sent: Sent[];
/** The passages on the server, and what a request for them gets in place of them, if anything. */
let stored: string[];
let leftOut: number;
let instead: ((s: Sent) => Promise<unknown> | Response | undefined) | null;
const reads = () => sent.filter((s) => s.path === "/api/v1/lab/vectors").length;

function page(): LabVectorsPage {
  const passages = stored.map((chunk_id) => {
    const { doc_id, document_name, text, chars } = followUp.passages[chunk_id] ?? { ...followUp.passages[OTTERS], doc_id: chunk_id };
    return { chunk_id, doc_id: doc_id!, document_name, chunk_index: 0, page_number: null, chars, preview: text };
  });
  const { model } = followUp.meaning_search;
  return { model, dimension: 4, normalized: true, total: stored.length, left_out: leftOut, offset: 0, count: stored.length, passages, vectors_b64: packed(stored.map((id) => VECTORS[id] ?? [0, 0, 0, 1])) };
}
const filesOf = (ids: string[]): DocumentSummary[] => ids.map((id) => ({ doc_id: id.split(":")[0], document_name: null, chunk_count: 1 }));

beforeEach(() => {
  window.localStorage.clear();
  signInAs("asha");
  stored = ROWS;
  leftOut = 0;
  instead = null;
  Object.assign(room, { asked: { lookIn: null }, library: filesOf(ROWS) });
  Object.assign(drawn, { with: null, arrives: true });
  ChannelWorker.made = [];
  ChannelWorker.mood = "works";
  vi.stubGlobal("Worker", ChannelWorker);
  sent = standInForFetch(async (s) => {
    const answer = await instead?.(s);
    return answer instanceof Response ? answer : page();
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  // Someone who asked for less motion: everything on the map is in its place at once.
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: query === "(prefers-reduced-motion: reduce)", addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
});
afterEach(() => {
  cleanup();
  setToken(null); // what was read is one account's, and goes with its sign-in
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const thread = (steps: SearchSteps) => <StepsThread question={steps.question.asked} steps={steps} standing="over" />;
const press = (name: string) => fireEvent.click(screen.getByText(name, { selector: "button" }));
/** Shows the steps with "Meaning search" open, and its map. */
const open = (steps: SearchSteps = followUp) => {
  const { rerender } = render(thread(steps));
  press("Meaning search");
  press("Show the map");
  return (next: SearchSteps) => rerender(thread(next));
};
const SOON = { timeout: 20_000 };
const NAME = { name: "Map of your passages" };
const theMap = () => screen.findByRole("application", NAME, SOON);
const says = (words: string) => screen.findByText(words, undefined, SOON);
const alert = () => screen.findByRole("alert", undefined, SOON);
const question = () => document.querySelector("[data-question]");
const meaning = (change: Partial<MeaningSearchStep>): SearchSteps => ({ ...followUp, meaning_search: { ...followUp.meaning_search, ...change } });

describe("the map in meaning search", () => {
  // Before any test that gets the code of the map, which then stays.
  it("says so when the map does not arrive, and tries again when asked", async () => {
    drawn.arrives = false;
    open();
    expect(await alert()).toHaveTextContent("The map could not be drawn" + "The map did not arrive. Check your connection and try again. If that does not help, load the page again.");
    drawn.arrives = true;
    fireEvent.click(within(await alert()).getByRole("button", { name: "Try again" }));
    await theMap();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(reads()).toBe(1); // the passages were here already
  });

  it("comes at the press of a button, and not with the step: until then nothing is asked for, and nothing is left running", async () => {
    render(thread(followUp));
    press("Word search");
    press("Meaning search");
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.getByRole("list", { name: "Passages, most similar first" })).toBeInTheDocument();
    expect(screen.queryByText("On the map of your passages")).toBeNull();
    expect(sent).toEqual([]);
    expect(ChannelWorker.made).toEqual([]);

    const button = screen.getByRole("button", { name: "Show the map", expanded: false });
    button.focus();
    fireEvent.click(button);
    expect(screen.getByRole("status")).toHaveTextContent("Reading your passages");
    await theMap();
    expect(reads()).toBe(1);
    expect(ChannelWorker.made.map(({ ended }) => ended)).toEqual([true]);

    expect(button).toHaveFocus(); // the same button puts it away
    expect(button).toHaveAccessibleName("Hide the map");
    fireEvent.click(button);
    expect(screen.queryByRole("application")).toBeNull();
  });

  it("shows the question where it landed among the passages, and what was found, by the numbers of the list", async () => {
    open();
    expect(await theMap()).toHaveAccessibleDescription(/^4 passages from 4 files; your question sits nearest to Penguins, passage 1\./);
    const { points, question: asked, found, closeUp } = drawn.with!;
    expect(closeUp).toBe(true); // it starts on these, and not on everything there is
    const [x, y] = points.slice(2 * ROWS.indexOf(PENGUINS));
    expect(asked).toEqual({ x: expect.closeTo(x, 5), y: expect.closeTo(y, 5), text: "What do penguins eat?" });
    expect(found!.map(({ id }) => ROWS[id])).toEqual([PENGUINS, COLONIES, CAMELS, OTTERS]);
    const list = within(screen.getByRole("list", { name: "Passages, most similar first" }));
    expect(list.getAllByRole("listitem").map((row) => /^Place (\d)(\D+)/.exec(row.textContent!)!.slice(1))).toEqual([["1", "Penguins"], ["2", "Colonies"], ["3", "Camels"], ["4", "Otters"]].map(([n, name]) => [n, expect.stringContaining(name)]));
    expect(question()).toBeInTheDocument();
  });

  it("says how much of what sets the passages apart it can show", async () => {
    open();
    await theMap();
    expect(screen.getByText(/^The two directions of the map hold [\d.]+% of the differences between the vectors\.$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "PCA: what it means" }));
    expect(within(screen.getByRole("dialog")).getByRole("link", { name: "Read more" })).toHaveAttribute("href", "/learn#map");
  });

  it("lets only the file stand out that the question was limited to", async () => {
    room.asked.lookIn = COLONIES.split(":")[0];
    open();
    await theMap();
    const files = within(screen.getByRole("group", { name: "Files on the map" }));
    expect(files.getAllByRole("button", { pressed: true }).map((file) => file.textContent)).toEqual([expect.stringMatching(/^Colonies/)]);
  });

  it("marks what another wording found, and says why that has no dot", async () => {
    const NO_DOT = "Only your question came with its vector, so this wording has no dot of its own.";
    const variant = { ...everythingOn.meaning_search.lists[1], passages: [{ chunk_id: OTTERS, rank: 1, score: 0.7 }, { chunk_id: CAMELS, rank: 2, score: 0.6 }] };
    const [first, , imagined] = everythingOn.meaning_search.lists;
    open({ ...everythingOn, meaning_search: { ...everythingOn.meaning_search, lists: [first, variant, imagined] } });
    await theMap();
    expect(screen.queryByText(NO_DOT, { exact: false })).toBeNull();
    const choose = (value: string) => fireEvent.change(screen.getByLabelText("Searched for"), { target: { value } });
    choose("variant_1");
    expect(screen.getByText(NO_DOT, { exact: false })).toBeInTheDocument();
    expect(question()).toBeNull();
    expect(drawn.with!.found!.map(({ id }) => ROWS[id])).toEqual([OTTERS, CAMELS]);
    choose("original");
    expect(question()).toBeInTheDocument();
  });

  it("is drawn once, also for the next answer", async () => {
    const show = open();
    await theMap();
    const before = drawn.with!.question;
    show(meaning({ question_vector: { ...followUp.meaning_search.question_vector!, text: "Where do otters float?", vectors_b64: packed([VECTORS[OTTERS]]) } }));
    expect(screen.getByRole("application", NAME)).toBeInTheDocument();
    expect(drawn.with!.question).toMatchObject({ text: "Where do otters float?" });
    expect(drawn.with!.question!.x).not.toBeCloseTo(before!.x, 3);
    expect([reads(), ChannelWorker.made.length]).toEqual([1, 1]);
  });

  it("stays while the files are read again after a change, and then has the new one too", async () => {
    const show = open();
    await theMap();
    const next = held<void>();
    instead = () => next.promise;
    stored = [...ROWS, "doc_new:0:0000"];
    room.library = filesOf(stored);
    show(followUp);
    await waitFor(() => expect(reads()).toBe(2));
    expect(screen.getByRole("application", NAME)).toHaveAccessibleDescription(/^4 passages from 4 files; /);
    await act(async () => { next.give(); });
    await waitFor(() => expect(screen.getByRole("application", NAME)).toHaveAccessibleDescription(/^5 passages from 5 files; /), SOON);
  });

  it("says why the passages could not be read, and reads them again when asked", async () => {
    instead = () => json({ code: "service_unavailable", message: "The database is asleep." }, 503);
    open();
    expect(await alert()).toHaveTextContent("Your passages could not be loaded" + "The database is asleep.");
    instead = null;
    fireEvent.click(within(await alert()).getByRole("button", { name: "Try again" }));
    expect(document.activeElement).toContainElement(screen.getByRole("status")); // the button is gone, the keyboard is still here
    await theMap();
  });

  it("is not worked out on the page's own thread", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    ChannelWorker.mood = "does not load";
    open();
    expect(await alert()).toHaveTextContent("The map could not be drawn" + "It is worked out in the background, and that did not start in this browser.");
    ChannelWorker.mood = "works";
    fireEvent.click(within(await alert()).getByRole("button", { name: "Try again" }));
    await theMap();
  });

  describe("where there is none to show", () => {
    const { question_vector } = followUp.meaning_search;
    const OTHER_MODEL = "Your question and your passages have vectors from two different models, and those cannot be compared. Load the page again and ask once more.";
    it.each<[string, Partial<MeaningSearchStep>, string]>([
      ["the question came without its vector", { question_vector: null }, "This question came without its vector, so nobody can say where it belongs on the map."],
      ["the question was turned into a vector by another model", { question_vector: { ...question_vector!, model: "BAAI/bge-small-en-v1.5" } }, OTHER_MODEL],
      ["its vector is longer than those of the passages", { question_vector: { ...question_vector!, dimension: 8, vectors_b64: packed([Array(8).fill(0.35)]) } }, OTHER_MODEL],
    ])("says so when %s", async (_, change, words) => {
      open(meaning(change));
      await says(words);
      expect(screen.queryByRole("application")).toBeNull();
      expect(ChannelWorker.made).toEqual([]);
    });

    it("says so when a passage it found has been deleted since", async () => {
      stored = ROWS.filter((id) => id !== CAMELS);
      room.library = filesOf(stored);
      open();
      await says("Your files have changed since you asked, and not all that was found is still there. Ask again to see it on the map.");
    });

    it("says so when there are too few passages for a map", async () => {
      stored = [PENGUINS, COLONIES];
      room.library = filesOf(stored);
      open(meaning({ lists: [{ ...followUp.meaning_search.lists[0], passages: followUp.meaning_search.lists[0].passages.slice(0, 2) }] }));
      await says("A map takes at least 3 passages, and you have 2.");
    });

    it("counts only passages that can be on it, when a change of model left the others without a place", async () => {
      stored = [PENGUINS];
      leftOut = 3;
      room.library = filesOf(ROWS);
      open(meaning({ left_out: 3, lists: [{ ...followUp.meaning_search.lists[0], passages: followUp.meaning_search.lists[0].passages.slice(0, 1) }] }));
      await says("A map takes at least 3 passages with vectors from the model in use, and you have 1.");
    });

    it("asks for nothing when meaning search did not run", async () => {
      render(thread(meaning({ ran: false, reason: "nothing_to_read", question_vector: null, lists: [] })));
      await act(async () => {});
      expect(screen.queryByText("Meaning search", { selector: "button" })).toBeNull(); // nothing to open
      expect(screen.queryByText("On the map of your passages")).toBeNull();
      expect(sent).toEqual([]);
    });
  });

  it("is only there where a page draws one", async () => {
    render(<>{detailOf("meaning_search", { steps: everythingOn }, null)}</>);
    await act(async () => {});
    expect(screen.getByRole("list", { name: "Passages, most similar first" })).toBeInTheDocument();
    expect(screen.queryByText("On the map of your passages")).toBeNull();
    expect(sent).toEqual([]);
  });
});
