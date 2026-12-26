import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LabRoomValue, Shown } from "@/components/indexes/lab/room";
import { Vectors } from "@/components/indexes/lab/Vectors";
import type { LabVectors } from "@/lib/hooks/useLabVectors";
import type { Lab } from "@/lib/lab/client";
import type { Anatomy } from "@/lib/lab/types";
import { held } from "../../unit/studyServer";
import { indexOf, InRoom, mapOf, passagesOf, roomOf } from "./madeUp";

const fetched = vi.hoisted(() => ({ now: {} as Partial<LabVectors> }));
vi.mock("@/lib/hooks/useLabVectors", () => ({ useLabVectors: () => fetched.now }));

const DATA = passagesOf(12);
/** What the map says with nothing but the passages on it. */
const PLAIN = "12 passages from 3 files; dots close together usually say similar things";
const MAP = mapOf(12);
/** Sorted into cells by file. */
const CELLS: Anatomy = { kind: "ivf", nlist: 3, centroids: new Float32Array(3), cellOf: Int32Array.from({ length: 12 }, (_, i) => i % 3) };
const QUESTION: NonNullable<Shown["question"]> = {
  text: "How long do I brew it?", at: { x: 0.8, y: 0.82 }, found: [{ id: 1, score: 0.9 }, { id: 0, score: 0.4 }], truth: [{ id: 1, score: 0.9 }, { id: 4, score: 0.8 }],
};

beforeEach(() => {
  fetched.now = { status: "ready", data: DATA, progress: { done: 12, total: 12 }, error: null, reload: vi.fn() };
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: query === "(prefers-reduced-motion: reduce)", addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList);
});
afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/indexes");
});

const labOf = (anatomy: (id: string) => Promise<Anatomy>) => ({ anatomy: vi.fn(anatomy) }) as unknown as Lab;
function open(more: Partial<LabRoomValue> = {}) {
  const room = roomOf({ data: DATA, projection: MAP, ...more });
  const page = render(<InRoom room={room}><Vectors /></InRoom>);
  return { room, now: (next: Partial<LabRoomValue>) => page.rerender(<InRoom room={{ ...room, ...next }}><Vectors /></InRoom>) };
}
const section = () => screen.getByRole("region", { name: "Your passages as vectors" });
const map = () => screen.getByRole("application", { name: "Map of your passages" });
/** What the map says it shows. After that it says which keys it answers to. */
const mapSays = (words: string) => expect(map()).toHaveAccessibleDescription(expect.stringContaining(`${words}.`));
const settle = () => act(async () => {});

describe("your passages as vectors", () => {
  it("says how many there are, from how many files, and what they are made of", () => {
    const { now } = open();
    expect(section()).toHaveTextContent("12 passages from 3 files. Each is 384 numbers, made by all-MiniLM-L6-v2.");
    expect(screen.getByText("all-MiniLM-L6-v2.")).toHaveClass("whitespace-nowrap"); // it has hyphens, and is one name
    now({ data: passagesOf(1), projection: null });
    expect(section()).toHaveTextContent("1 passage from 1 file. Each is 384 numbers, made by all-MiniLM-L6-v2.");
  });

  it("says how much of what sets them apart the map can show", () => {
    open();
    expect(section()).toHaveTextContent("The map shows 30.6% of their differences.");
    fireEvent.click(screen.getByRole("button", { name: "PCA: what it means" }));
    expect(within(screen.getByRole("dialog")).getByRole("link", { name: "Read more" })).toHaveAttribute("href", "/learn/glossary#map");
  });

  it("shows how far they are on their way", () => {
    fetched.now = { status: "loading", data: null, progress: { done: 0, total: null }, error: null };
    const { now } = open({ status: "loading", data: null, projection: null });
    expect(screen.getByRole("progressbar", { name: "Reading your passages" })).not.toHaveAttribute("aria-valuenow");
    expect(screen.getByText("Placing your passages on the map")).toBeInTheDocument();
    fetched.now = { ...fetched.now, progress: { done: 1000, total: 4000 } };
    now({});
    expect(screen.getByRole("progressbar", { name: "Reading your passages: 1,000 of 4,000" })).toHaveAttribute("aria-valuenow", "25");
    fetched.now = { ...fetched.now, data: DATA, progress: { done: 6, total: 24 } };
    now({ status: "ready", data: DATA, projection: MAP });
    expect(screen.getByRole("progressbar", { name: "Reading your passages again: 6 of 24" })).toHaveAttribute("aria-valuenow", "25");
    expect(map()).toBeInTheDocument();
  });

  it("says why they could not be loaded, and tries again", () => {
    const { room } = open({ status: "failed", data: null, projection: null, error: new Error("The database is asleep.") });
    expect(screen.getByRole("alert")).toHaveTextContent("Your passages could not be loaded" + "The database is asleep.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(room.retry).toHaveBeenCalled();
  });

  it("says how many are left out because another model made their vectors, and what brings them back", () => {
    const { now } = open({ data: { ...DATA, leftOut: 1240 } });
    expect(section()).toHaveTextContent(/of their differences\. PCA.*1,240 more passages are left out until their files are added again, because another model made their vectors\./);
    now({ data: { ...DATA, leftOut: 1 } });
    expect(section()).toHaveTextContent("1 more passage is left out until its file is added again, because another model made its vector.");
    now({ data: DATA });
    expect(section()).not.toHaveTextContent("left out");
    now({ status: "empty", data: { ...passagesOf(0), leftOut: 5 }, projection: null });
    expect(section()).toHaveTextContent("5 passages are left out until their files are added again, because another model made their vectors.");
  });

  it("says what to do when there are none yet", () => {
    open({ status: "empty", data: passagesOf(0), projection: null });
    expect(screen.getByText("No passages yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Add a file" })).toHaveAttribute("href", "/files");
    expect(section()).not.toHaveTextContent("0 passages");
  });

});

describe("the map", () => {
  it("shows a passage as its numbers once it is chosen", () => {
    open();
    fireEvent.keyDown(map(), { key: "ArrowRight" });
    fireEvent.keyDown(map(), { key: "Enter" });
    const [, id] = /How passage (\d+) begins\./.exec(document.querySelector("[data-card]")!.textContent!)!;
    const heading = screen.getByRole("heading", { name: /^The vector of/ });
    expect(heading).toHaveTextContent(["Handbook", "Coffee notes", "Tenancy agreement"][Number(id) % 3] + `, passage ${Math.floor(Number(id) / 3) + 1}`);
    expect(screen.getByRole("figure", { name: "Its numbers" })).toHaveTextContent(`384 numbers, all ${Number(id) + 1}`);
  });

  it("has a name for a passage whose file has none", () => {
    const passages = passagesOf(1);
    open({ data: { ...passages, passages: [{ ...passages.passages[0], document_name: null }] }, projection: mapOf(1) });
    fireEvent.keyDown(map(), { key: "PageDown" });
    fireEvent.keyDown(map(), { key: "Enter" });
    expect(screen.getByRole("heading", { name: /^The vector of/ })).toHaveTextContent("The vector of Untitled file, passage 1");
  });

  it("starts with the file standing out that a person came from", () => {
    window.history.replaceState(null, "", "/indexes?file=file-1");
    open();
    expect(map()).toHaveAccessibleDescription(/^12 passages from 3 files; only those of Coffee notes stand out\./);
  });

  it("draws the inside of the index that is shown, and takes it off", async () => {
    const lab = labOf(async () => CELLS);
    const { room, now } = open({ lab, indexes: [indexOf("ivf")] });
    expect(screen.getByText("On the map: your passages")).toBeInTheDocument();
    now({ shown: { question: null, indexId: "ivf" } });
    await settle();
    expect(within(screen.getByRole("list", { name: "On the map" })).getAllByRole("listitem").map((one) => one.textContent)).toEqual(["Clusters, 32 cells"]);
    expect(lab.anatomy).toHaveBeenCalledWith("ivf");
    expect(map()).toHaveAccessibleDescription(/^12 passages from 3 files, sorted into 3 cells; each line ties a dot to /);
    const off = screen.getByRole("button", { name: "Take Clusters, 32 cells off the map" });
    off.focus();
    fireEvent.click(off);
    expect(room.show).toHaveBeenCalledWith({ indexId: null });
    now({ shown: { question: null, indexId: null } });
    mapSays(PLAIN);
    expect(document.activeElement).toHaveAttribute("id", "vectors"); // the button is gone, the keyboard is still here
  });

  it("calls an index of the person's own by its name, also where it has the parts of a named kind", async () => {
    const plan = { change: null, sort: "ivf", keep: null, visit: "scan" } as const;
    const cells = { nlist: 3, cellOf: Int32Array.from({ length: 12 }, (_, i) => i % 3) };
    const { now } = open({ lab: labOf(async () => ({ kind: "composed", plan, factory: "IVF3,Flat", built: [], cells, graph: null })), indexes: [indexOf("custom", { name: "Your own: clusters" })] });
    now({ shown: { question: null, indexId: "custom" } });
    await settle();
    expect(screen.getByRole("radio", { name: "Your own: clusters" })).toBeChecked();
    expect(screen.queryByRole("radio", { name: /^Clusters/ })).toBeNull();
  });

  it("never draws the inside of another index than the one shown", async () => {
    const slow = held<Anatomy>();
    const lab = labOf((id) => (id === "slow" ? slow.promise : Promise.resolve(CELLS)));
    const indexes = [indexOf("ivf", { id: "slow" }), indexOf("ivf", { id: "next" })];
    const { now } = open({ lab, indexes, shown: { question: null, indexId: "slow" } });
    now({ shown: { question: null, indexId: "next" } });
    await settle();
    expect(map()).toHaveAccessibleDescription(/sorted into 3 cells/);
    await act(async () => slow.give({ ...CELLS, nlist: 2, centroids: new Float32Array(2), cellOf: CELLS.cellOf.map((cell) => cell % 2) }));
    expect(map()).toHaveAccessibleDescription(/sorted into 3 cells/);
    now({ shown: { question: null, indexId: "slow" } });
    mapSays(PLAIN); // until it is there
    await settle();
    expect(map()).toHaveAccessibleDescription(/sorted into 2 cells/);
  });

  it("says so when the inside of the index that is shown cannot be had, and asks for none where there is none", async () => {
    const lab = labOf(async () => { throw new Error("The lab could not finish this: its worker stopped."); });
    const { now } = open({ lab, indexes: [indexOf("ivf"), indexOf("pq")], shown: { question: null, indexId: "ivf" } });
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent("Clusters, 32 cells could not be drawn" + "The lab could not finish this: its worker stopped.");
    mapSays(PLAIN);
    now({ shown: { question: null, indexId: "pq" } });
    await settle();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(lab.anatomy).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Take Compressed, 48 parts off the map" })).toBeInTheDocument();
  });

  it("says nothing of an index that was removed before it could be drawn", async () => {
    let fail!: (error: Error) => void;
    const lab = labOf(() => new Promise((_, reject) => { fail = reject; }));
    const { now } = open({ lab, indexes: [indexOf("ivf")], shown: { question: null, indexId: "ivf" } });
    now({ indexes: [], shown: { question: null, indexId: null } });
    await act(async () => fail(new Error("This index is no longer here.")));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows a question with what the index found and missed, and takes it off", async () => {
    const lab = labOf(async () => CELLS);
    const { room, now } = open({ shown: { question: QUESTION, indexId: null } });
    mapSays("12 passages from 3 files; your question sits nearest to Coffee notes, passage 1, and the index missed 1 of the 2 nearest");
    now({ lab, indexes: [indexOf("ivf")], shown: { question: { ...QUESTION, steps: [{ type: "cells", probed: [1] }] }, indexId: "ivf" } });
    await settle();
    mapSays("12 passages from 3 files, sorted into 3 cells; the search opened 1 of them, compared your question with 4 passages and missed 1 of the 2 nearest");
    expect(within(screen.getByRole("list", { name: "On the map" })).getAllByRole("listitem").map((one) => one.textContent)).toEqual(["Clusters, 32 cells", "Your question"]);
    fireEvent.click(screen.getByRole("button", { name: "Take your question off the map" }));
    expect(room.show).toHaveBeenCalledWith({ question: null });
  });
});
