import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PassageMap, type MapHit, type MapIndex, type MapPassage, type PassageMapProps } from "@/components/lab/PassageMap";
import { SPARE } from "@/components/lab/map/usePainting";
import { boundsOf, CLEAR, frameFor, home, toScreen, transformOf, zoomAt, type Point } from "@/components/lab/map/view";
import { EVERY_RECIPE, suggestedParams } from "@/lib/lab/recipes";
import { clusteredVectors } from "@/lib/lab/synthetic";
import { row } from "@/lib/lab/vectors";
import { INDEXES } from "@/lib/learn/indexes";

const SIZE = { width: 640, height: 400 };

const FILES: Record<string, string> = { a: "Handbook.pdf", b: "Coffee notes.txt", c: "Tenancy agreement.docx" };
const PLACES: Array<[x: number, y: number, file: string, chunk: number]> = [
  [-0.9, 0.6, "a", 0], [-0.6, 0.6, "a", 1], [-0.3, 0.5, "a", 2], [-0.6, 0.2, "a", 3], [0, 0, "a", 4],
  [0.5, 0.6, "b", 0], [0.7, 0.45, "b", 1], [0.9, 0.7, "b", 2], [0.6, 0, "b", 3],
  [0.3, -0.6, "c", 0], [0.6, -0.7, "c", 1], [-0.2, -0.5, "c", 2],
];
const points = Float32Array.from(PLACES.flatMap(([x, y]) => [x, y]));
const passages: MapPassage[] = PLACES.map(([, , file, chunk], id) => ({ doc_id: file, document_name: FILES[file], chunk_index: chunk, page_number: file === "c" ? 7 : null, preview: `How passage number ${id} begins.` }));

const question = { x: 0.56, y: 0.5, text: "How long do I brew it?" };
const exact: MapHit[] = [{ id: 5, score: 0.92 }, { id: 6, score: 0.88 }, { id: 8, score: 0.71 }];
/** The last one is wrong: 8 is closer, but lies in a cell that was not opened. */
const found: MapHit[] = [{ id: 5, score: 0.92 }, { id: 6, score: 0.88 }, { id: 7, score: 0.64 }];

const cells: MapIndex = {
  anatomy: { kind: "ivf", nlist: 3, centroids: new Float32Array(3), cellOf: Int32Array.from([0, 0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 2]) },
  steps: [{ type: "cells", probed: [1] }],
};

const LINKS = [[1], [0, 3, 2], [1], [4, 1], [3, 11], [6, 7], [5, 7, 8], [6, 5], [6, 9], [10, 8], [9], [4]];
const graph: MapIndex = {
  anatomy: {
    kind: "hnsw", M: 2, levels: 2, entry: 4, levelOf: Uint8Array.from([0, 0, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0]),
    links0: Int32Array.from(LINKS.flatMap((links) => [...links, -1, -1, -1].slice(0, 4))), upper: [Int32Array.from([4, 6, 6, 4, 4, 9, 9, 4])],
  },
  steps: [{ type: "layer", level: 1, entered: 4, left: 6, visited: [4, 6, 9] }, { type: "layer", level: 0, entered: 6, left: 5, visited: [5, 7, 8] }],
};

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(SIZE.width);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(SIZE.height);
  // Someone who asked for less motion: the map is where it is going at once.
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: query === "(prefers-reduced-motion: reduce)" }) as MediaQueryList);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const show = (props: Partial<PassageMapProps> = {}) => render(<PassageMap points={points} passages={passages} {...props} />);
const theMap = () => screen.getByRole("application");
const says = (words: RegExp) => expect(theMap()).toHaveAccessibleDescription(words);
const listed = (name = "Passages found") => within(screen.getByRole("list", { name })).getAllByRole("listitem");
const card = () => document.querySelector("[data-card]");
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
/** Files or the index, with the switch in the corner of the map. */
const switchTo = (name: string) => fireEvent.click(within(screen.getByRole("radiogroup", { name: "What the map shows" })).getByRole("radio", { name }));

/** Where a dot is on the screen with everything in view. */
function dot(id: number, asked: Point | null = question): Point {
  const frame = frameFor(SIZE, boundsOf(points, asked), { x: 30, y: 30 });
  return toScreen(transformOf(home(frame), frame), { x: points[2 * id], y: points[2 * id + 1] });
}
function placeOf(sign: string): Point {
  const [x, y] = (/translate\((.+)px, (.+)px\)/.exec(document.querySelector(sign)?.parentElement?.style.transform ?? "") ?? []).slice(1).map(Number);
  return { x, y };
}
const pointer = (at: Point, more = {}) => ({ clientX: at.x, clientY: at.y, pointerId: 1, pointerType: "mouse", ...more });
function tap(at: Point) {
  fireEvent.pointerDown(theMap(), pointer(at));
  fireEvent.pointerUp(theMap(), pointer(at));
}

describe("close to what one search found", () => {
  const all = () => { const frame = frameFor(SIZE, boundsOf(points, question), { x: 30, y: 30 }); return transformOf(home(frame), frame).scale; };
  /** Pixels per map unit now, from two dots whose places are known. */
  const scale = () => {
    const [a, b] = [...document.querySelectorAll("[data-ringed]")].map((ring) => Number(ring.getAttribute("cx")));
    return Math.abs(a - b) / Math.abs(points[2 * exact[0].id] - points[2 * exact[1].id]);
  };

  it("starts with the question and the passages found filling the map, and everything one press away", () => {
    show({ question, found: exact, list: false, closeUp: true });
    expect(scale()).toBeGreaterThan(1.3 * all());
    press("Show everything");
    expect(scale()).toBeCloseTo(all(), 0);
    expect(screen.getByRole("button", { name: "Show everything" })).toBeDisabled();
  });

  it("starts with the nearest five, so that one far away does not leave them on a heap", () => {
    const six = [5, 6, 8, 7, 4, 0].map((id) => ({ id }));
    show({ question, found: six, list: false, closeUp: true });
    const inView = () => [...document.querySelectorAll("[data-ringed]")].map((ring) => {
      const [x, y] = ["cx", "cy"].map((at) => Number(ring.getAttribute(at)));
      return x > 20 && x < SIZE.width - 20 && y > 20 && y < SIZE.height - 20;
    });
    expect(inView()).toEqual([true, true, true, true, true, false]);
    press("Go to the question");
    expect(inView()).toEqual([true, true, true, true, true, true]);
  });

  it.each([["in Ask, which starts close up", { closeUp: true }], ["over an index", { index: cells, exact }]])("keeps the dots of what was found in sight, ringed, with a small number beside each: %s", (_, more) => {
    show({ question, found: exact, list: false, ...more });
    const rings = [...document.querySelectorAll("[data-ringed]")];
    const numbers = [...document.querySelectorAll<HTMLElement>("[data-mark]")].slice(0, 3); // then come those of the key
    expect(numbers.map((number) => number.textContent)).toEqual(["1", "2", "3"]);
    numbers.forEach((number, i) => {
      const [x, y] = /translate\((.+)px, (.+)px\)/.exec(number.parentElement!.style.transform)!.slice(1).map(Number);
      const away = Math.hypot(x - Number(rings[i].getAttribute("cx")), y - Number(rings[i].getAttribute("cy")));
      expect(away).toBeGreaterThan(Number(rings[i].getAttribute("r")));
    });
    expect(within(screen.getByRole("list", { name: "What the signs mean" })).getByText("Found, in order")).toBeInTheDocument();
  });

  it("parts dots that lie on each other, and ties each to its place", () => {
    const heap = points.slice();
    for (const id of [6, 8]) heap.set([0.5, 0.6], 2 * id); // where 5 is
    show({ points: heap, question, found: exact, list: false, closeUp: true });
    const rings = [...document.querySelectorAll("[data-ringed]")].map((ring) => ({ x: Number(ring.getAttribute("cx")), y: Number(ring.getAttribute("cy")), r: Number(ring.getAttribute("r")) }));
    rings.forEach((a, i) => { for (const b of rings.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.r + b.r); });
    expect(document.querySelectorAll("[data-leader]").length).toBeGreaterThanOrEqual(2);
    // Each is pressed where it is seen, whichever of them was pressed before.
    for (const [i, { x, y }] of rings.entries()) {
      tap({ x, y });
      expect(document.querySelector("[data-ring]")).toHaveAttribute("data-ring", String(exact[i].id));
      expect(card()).not.toHaveTextContent("on this spot");
    }
  });
});

describe("what the map cannot draw", () => {
  it("is said, for a graph with a layer missing, and the passages are there without it", () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const { anatomy } = graph;
    if (anatomy.kind !== "hnsw") throw new Error("not a graph");
    show({ question, found: exact, index: { ...graph, anatomy: { ...anatomy, upper: [] } } });
    expect(screen.getByText("The graph of this index cannot be drawn, because part of it is missing: a layer above the bottom one. The map shows the passages without it.")).toBeInTheDocument();
    says(/^12 passages from 3 files; your question sits nearest to/);
    expect(said).toHaveBeenCalledWith("The graph of an index is not drawn on the map: a layer above the bottom one is missing or wrong.");
  });

  it("is said, for the part of a way that nobody knows", () => {
    show({ question, found: exact, index: { ...graph, steps: [{ type: "layer", level: 0, entered: 4, left: 5, visited: [5, 7] }] } });
    expect(document.querySelector("[data-gap]")).toHaveAttribute("data-gap", "4 5");
    expect(screen.getByText("Part of the way that is not known")).toBeInTheDocument();
  });

  it("is said, when the browser gives no canvas for the dots", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    show();
    expect(screen.getByText("This browser cannot draw the dots of this map. What they show is said in words below it.")).toBeInTheDocument();
  });
});

describe("what the map says", () => {
  it("has a name", () => {
    show();
    expect(theMap()).toHaveAccessibleName("Map of your passages");
  });

  it("has a sentence that follows what is shown", () => {
    const { rerender } = show();
    says(/^12 passages from 3 files; dots close together usually say similar things\./);
    expect(screen.getByText(/^12 passages from 3 files/)).toHaveClass("max-w-[50ch]"); // a line of about 70 letters
    rerender(<PassageMap points={points} passages={passages} question={question} found={exact} />);
    says(/your question sits nearest to Coffee notes, passage 1\./);
    rerender(<PassageMap points={points} passages={passages} question={question} found={found} exact={exact} index={cells} />);
    says(/^12 passages from 3 files, sorted into 3 cells; the search opened 1 of them, compared your question with 3 passages and missed 1 of the 3 nearest\./);
    switchTo("Files");
    says(/your question sits nearest to Coffee notes, passage 1, and the index missed 1 of the 3 nearest\./);
  });

  it("explains the graph of an HNSW index the same way", () => {
    show({ question, found: exact, exact, index: graph });
    says(/linked into a graph of 2 layers; the search started at Handbook, passage 5, compared your question with 6 of them and found all of the 3 nearest\./);
  });

  const inTheKey = () => within(screen.getByRole("list", { name: "What the signs mean" })).getAllByRole("listitem").map((item) => item.textContent!.replace(/^\d/, ""));

  it("has a key for every sign on it, in the words the explanations use", () => {
    const { unmount } = show({ question, found, exact, index: cells });
    expect(inTheKey()).toEqual(["Your question", "Found, in order", "Missed by the index", "Returned instead of a closer one", "Center of a cell it opened", "Cell left closed"]);
    unmount();
    show({ index: graph });
    expect(inTheKey()).toEqual(expect.arrayContaining(["Link to a neighbor", "Also on an upper layer", "The way it took"]));
  });

  it("does not call a question yours that you did not ask", () => {
    show({ question, questionName: "the example question", found: exact });
    says(/; the example question sits nearest to Coffee notes, passage 1\./);
    expect(inTheKey()[0]).toBe("The example question");
    expect(theMap().parentElement!.parentElement).not.toHaveTextContent(/your question/i);
  });

  it("takes passages of a file without a name", () => {
    show({ passages: passages.map((passage) => (passage.doc_id === "a" ? { ...passage, document_name: null } : passage)), question, found: [{ id: 0 }], startWith: ["a"] });
    expect(listed()[0]).toHaveTextContent(/Untitled file.*Passage 1 · Text/);
    const file = screen.getByRole("button", { name: /^Untitled file/, pressed: true });
    expect(file).not.toHaveAttribute("title");
  });

  it("claims nothing about what was missed as long as there is no exact scan to compare with", () => {
    show({ question, found, index: cells });
    says(/the search opened 1 of them and compared your question with 3 passages\./);
  });
});

describe("the passages found", () => {
  it("are listed in the order of the answer, with the numbers they have on the map", () => {
    show({ question, found });
    expect(listed().map((item) => item.querySelector("[data-mark]")?.textContent)).toEqual(["1", "2", "3"]);
    // A number on a coral ground is a citation of an answer, and those count something else. These stand in a ring at most.
    for (const mark of document.querySelectorAll("[data-mark]")) expect(mark.className).not.toContain("bg-accent");
    expect(listed()[1]).toHaveTextContent(/Coffee notes.*Passage 2 · Text.*similarity 0\.88.*How passage number 6 begins\./);
    expect(document.querySelectorAll("[data-ringed]")).toHaveLength(3);
  });

  it("are told apart from those an index missed and those it returned instead, in the list and on the map", () => {
    show({ question, found, exact });
    expect(listed().map((item) => item.querySelector("[data-mark]")?.getAttribute("data-mark"))).toEqual(["found", "found", "instead", "missed"]);
    expect(listed()[2]).toHaveTextContent("Not one of the 3 nearest");
    expect(listed()[3]).toHaveTextContent(/Coffee notes.*Passage 4.*Missed: 3rd nearest by the exact scan/);
    expect([...document.querySelectorAll("[data-ringed]")].map((ring) => ring.hasAttribute("stroke-dasharray"))).toEqual([false, false, false, true]);
  });

  it("have their dot marked while their list item has the focus", () => {
    show({ question, found });
    const [, second] = listed().map((item) => within(item).getByRole("button"));
    act(() => second.focus());
    expect(document.querySelector("[data-ring]")).toHaveAttribute("data-ring", "6");
    expect(placeOf("[data-ring]").x).toBeCloseTo(dot(6).x, 3);
    expect(placeOf("[data-ring]").y).toBeCloseTo(dot(6).y, 3);
    act(() => second.blur());
    expect(document.querySelector("[data-ring]")).toBeNull();
  });

  it("are brought into view when their list item gets the focus", () => {
    show({ question, found: [{ id: 0 }, { id: 10 }] });
    const dots = () => [...document.querySelectorAll("[data-ringed]")].map((ring) => Number(ring.getAttribute("cx")));
    for (let i = 0; i < 4; i++) press("Zoom in");
    expect(dots()[0]).toBeLessThan(0);
    act(() => within(listed()[0]).getByRole("button").focus());
    expect(dots()[0]).toBeGreaterThan(20);
    expect(dots()[0]).toBeLessThan(SIZE.width - 20);
  });

  it("are left out of the page if it has a list of its own", () => {
    show({ question, found, list: false });
    expect(screen.queryByRole("list", { name: "Passages found" })).toBeNull();
    expect(document.querySelectorAll("[data-mark=found]").length).toBeGreaterThan(3); // still numbered on the map and in its key
  });
});

describe("pointing at the map", () => {
  it("puts the question where its coordinates say", () => {
    show({ question });
    const frame = frameFor(SIZE, boundsOf(points, question), { x: 30, y: 30 });
    const wanted = toScreen(transformOf(home(frame), frame), question);
    expect(placeOf("[data-question]").x).toBeCloseTo(wanted.x, 3);
    expect(placeOf("[data-question]").y).toBeCloseTo(wanted.y, 3);
  });

  it("has the question's words beside it, or just what it is where there is no room for them", () => {
    const { unmount } = show({ question });
    expect(theMap()).toHaveTextContent("How long do I brew it?");
    unmount();
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(220);
    show({ question });
    expect(theMap()).not.toHaveTextContent("How long do I brew it?");
    expect(theMap()).toHaveTextContent("Question");
  });

  it("brings up the passage's file, number and first words, for as long as the pointer is on it", () => {
    show({ question });
    fireEvent.pointerMove(theMap(), pointer({ x: dot(9).x + 5, y: dot(9).y }));
    expect(card()).toHaveTextContent(/Tenancy agreement.*Passage 1, page 7 · Word.*How passage number 9 begins\./);
    fireEvent.pointerMove(theMap(), pointer({ x: dot(9).x + 60, y: dot(9).y + 40 }));
    expect(card()).toBeNull();
  });

  it("reports the dot that is pressed and keeps its card until it is closed, which gives the focus back to the map", () => {
    const onSelect = vi.fn();
    show({ question, onSelect });
    tap(dot(3));
    expect(onSelect.mock.calls).toEqual([[3]]);
    fireEvent.pointerLeave(theMap(), pointer({ x: -5, y: 0 }));
    expect(card()).toHaveTextContent("How passage number 3 begins.");
    press("Close");
    expect(onSelect).toHaveBeenLastCalledWith(null);
    expect(card()).toBeNull();
    expect(theMap()).toHaveFocus();
  });

  it("finds no dot under an open card", () => {
    show({ question });
    tap(dot(3));
    const open = card();
    if (!open) throw new Error("no card");
    const marked = () => [...document.querySelectorAll("[data-ring]")].map((ring) => ring.getAttribute("data-ring"));
    fireEvent.pointerMove(open, pointer(dot(1)));
    expect(marked()).toEqual(["3"]);
    fireEvent.pointerDown(open, pointer(dot(1)));
    fireEvent.pointerUp(open, pointer(dot(1)));
    expect(marked()).toEqual(["3"]);
    expect(card()).toHaveTextContent("How passage number 3 begins.");
  });

  it("gets close to the question and everything it found at the press of a button, and shows all again for a new question", () => {
    const { rerender } = show({ question, found });
    const before = placeOf("[data-question]");
    press("Go to the question");
    const shown = [...document.querySelectorAll("[data-question], [data-mark]")].map((sign) => /translate\((.+)px, (.+)px\)/.exec(sign.parentElement?.style.transform ?? "")).filter((match) => match !== null);
    expect(shown).toHaveLength(4);
    for (const [, x, y] of shown) {
      expect(Number(x)).toBeGreaterThan(20);
      expect(Number(x)).toBeLessThan(SIZE.width - 20);
      expect(Number(y)).toBeGreaterThan(20);
      expect(Number(y)).toBeLessThan(SIZE.height - 20);
    }
    expect(screen.getByRole("button", { name: "Show everything" })).toBeEnabled();
    rerender(<PassageMap points={points} passages={passages} question={{ x: 0.57, y: 0.5 }} found={found} />);
    expect(screen.getByRole("button", { name: "Show everything" })).toBeDisabled();
    expect(placeOf("[data-question]").y).toBeCloseTo(before.y, 3);
  });

  it("shows the passage chosen by the page, and leaves the choice to the page", () => {
    const onSelect = vi.fn();
    show({ question, selected: 2, onSelect });
    expect(card()).toHaveTextContent("How passage number 2 begins.");
    tap(dot(3));
    expect(onSelect).toHaveBeenLastCalledWith(3);
    expect(card()).toHaveTextContent("How passage number 2 begins.");
  });

  it("goes through all the passages on one spot, press by press", () => {
    const onSelect = vi.fn();
    const twins = Float32Array.from([...points.slice(0, 22), points[6], points[7]]); // the last passage says the same as number 3
    show({ points: twins, question, onSelect });
    for (let i = 0; i < 3; i++) tap(dot(3));
    expect(onSelect.mock.calls).toEqual([[3], [11], [null]]);
  });

  it("moves everything along when it is dragged, and does not take that for a press", () => {
    const onSelect = vi.fn();
    show({ question, onSelect });
    const before = placeOf("[data-question]");
    const from = dot(4);
    fireEvent.pointerDown(theMap(), pointer(from));
    fireEvent.pointerMove(theMap(), pointer({ x: from.x + 40, y: from.y - 20 }));
    fireEvent.pointerUp(theMap(), pointer({ x: from.x + 40, y: from.y - 20 }));
    expect(placeOf("[data-question]").x).toBeCloseTo(before.x + 40, 3);
    expect(placeOf("[data-question]").y).toBeCloseTo(before.y - 20, 3);
    expect(onSelect).not.toHaveBeenCalled();
    press("Show everything");
    expect(placeOf("[data-question]")).toEqual(before);
  });

  it("zooms with two fingers, about the point between them", () => {
    show({ question, found });
    const reach = () => {
      const [asked, ring] = [placeOf("[data-question]"), document.querySelector("[data-ringed]")!];
      return Math.hypot(asked.x - Number(ring.getAttribute("cx")), asked.y - Number(ring.getAttribute("cy")));
    };
    const before = reach();
    fireEvent.pointerDown(theMap(), pointer({ x: 400, y: 100 }, { pointerId: 1, pointerType: "touch" }));
    fireEvent.pointerDown(theMap(), pointer({ x: 480, y: 100 }, { pointerId: 2, pointerType: "touch" }));
    fireEvent.pointerMove(theMap(), pointer({ x: 560, y: 100 }, { pointerId: 2, pointerType: "touch" }));
    expect(reach()).toBeCloseTo(2 * before, 1);
  });

  it("is not drawn again while it is dragged, however many dots there are", () => {
    const drawn = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
      const known: Record<string, unknown> = { canvas: this, drawImage: drawn };
      return new Proxy(known, { get: (all, name: string) => all[name] ?? (() => undefined), set: () => true }) as unknown as RenderingContext;
    });
    show({ question });
    expect(drawn).toHaveBeenCalledTimes(points.length / 2);
    fireEvent.pointerDown(theMap(), pointer({ x: 300, y: 200 }));
    for (let x = 308; x <= 380; x += 8) fireEvent.pointerMove(theMap(), pointer({ x, y: 200 }));
    expect(drawn).toHaveBeenCalledTimes(points.length / 2);
    expect(document.querySelector("canvas")?.style.transform).toBe("matrix(1, 0, 0, 1, 80, 0)");
  });
});

describe("the page's own scrolling", () => {
  /** Turns the wheel over the map, `when` milliseconds after the page was opened. Returns whether the page is left to scroll. */
  const wheel = (deltaY: number, when = 0) => {
    const event = new WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true });
    Object.defineProperties(event, { clientX: { value: 300 }, clientY: { value: 200 }, timeStamp: { value: when } }); // the test environment leaves the place out
    return fireEvent(theMap(), event);
  };

  it("keeps the wheel until the map is pressed, and gets it back when the pointer leaves", () => {
    show({ question });
    const before = placeOf("[data-question]");
    expect(wheel(-120)).toBe(true);
    expect(placeOf("[data-question]")).toEqual(before);
    tap({ x: 300, y: 200 });
    expect(wheel(-120)).toBe(false);
    expect(placeOf("[data-question]").x).toBeGreaterThan(before.x + 5);
    fireEvent.pointerLeave(theMap(), pointer({ x: 700, y: 200 }));
    expect(wheel(-120)).toBe(true);
  });

  it("gets the wheel once everything is in view again, so nobody is stuck on the map", () => {
    show({ question });
    tap({ x: 300, y: 200 });
    expect(wheel(-60)).toBe(false);
    const turns = Array.from({ length: 20 }, () => wheel(60));
    expect([turns[0], turns.at(-1)]).toEqual([false, true]);
    expect(screen.getByRole("button", { name: "Show everything" })).toBeDisabled();
  });

  it("is not taken away from someone who scrolls past, who is told how to zoom only after moving about on the map", () => {
    vi.useFakeTimers();
    show({ question });
    const hint = () => screen.getAllByRole("status").map((status) => status.textContent).join("");
    const move = (when: number) => {
      const moving = new PointerEvent("pointermove", { bubbles: true, clientX: 300, clientY: 200, pointerType: "mouse" });
      Object.defineProperties(moving, { movementX: { value: 6 }, timeStamp: { value: when } });
      fireEvent(theMap(), moving);
    };
    expect(wheel(-120, 100)).toBe(true);
    expect(hint()).toBe("");
    move(1000);
    expect(wheel(-120, 4000)).toBe(true); // by now the pointer has long been lying still
    expect(hint()).toBe("");
    move(5000);
    expect(wheel(-120, 5500)).toBe(true);
    expect(hint()).toBe("Press the map to zoom with the wheel");
    act(() => void vi.advanceTimersByTime(3000));
    expect(hint()).toBe(""); // and goes away by itself
  });

  it("keeps one finger moving up or down", () => {
    show();
    expect(theMap()).toHaveClass("touch-pan-y");
  });
});

describe("by keyboard alone", () => {
  const key = (name: string, more = {}) => fireEvent.keyDown(theMap(), { key: name, ...more });
  const said = () => screen.getAllByRole("status").map((status) => status.textContent).join("");

  it("goes from dot to dot, starting at the question, and says which passage each one is", () => {
    show({ question });
    expect(theMap()).toHaveAttribute("tabindex", "0");
    act(() => theMap().focus());
    key("ArrowRight");
    expect(said()).toContain("Coffee notes, passage 1. How passage number 5 begins.");
    key("ArrowRight");
    expect(said()).toContain("Coffee notes, passage 2.");
    key("ArrowLeft");
    expect(said()).toContain("Coffee notes, passage 1.");
  });

  it("keeps a card with Enter and lets go of it with Escape", () => {
    const onSelect = vi.fn();
    show({ question, onSelect });
    key("ArrowRight");
    key("Enter");
    expect(onSelect).toHaveBeenLastCalledWith(5);
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
    key("Escape");
    expect(onSelect).toHaveBeenLastCalledWith(null);
    expect(card()).toBeNull();
  });

  it("moves and zooms, and shows everything again", () => {
    show({ question });
    const before = placeOf("[data-question]");
    key("ArrowRight", { shiftKey: true });
    expect(placeOf("[data-question]").x).toBeCloseTo(before.x - SIZE.width / 6, 3);
    key("0");
    key("+");
    const zoomed = placeOf("[data-question]");
    expect(zoomed.x - SIZE.width / 2).toBeCloseTo((before.x - SIZE.width / 2) * 1.6, 2);
    key("0");
    expect(placeOf("[data-question]")).toEqual(before);
  });

  it("leaves the browser's own shortcuts alone", () => {
    show({ question });
    expect(key("+", { ctrlKey: true })).toBe(true);
    expect(key("Tab")).toBe(true);
  });
});

/** Where the question is on a map of this size, after these zooms around its middle. */
function questionAt(size: typeof SIZE, zooms: number[] = [], margin = { x: 30, y: 30 }): Point {
  const frame = frameFor(size, boundsOf(points, question), margin);
  const view = zooms.reduce((last, factor) => zoomAt(last, frame, factor, { x: size.width / 2, y: size.height / 2 }), home(frame));
  return toScreen(transformOf(view, frame), question);
}
function expectQuestionAt(wanted: Point) {
  expect(placeOf("[data-question]").x).toBeCloseTo(wanted.x, 3);
  expect(placeOf("[data-question]").y).toBeCloseTo(wanted.y, 3);
}

describe("moving, for someone who did not ask for less motion", () => {
  beforeEach(() => {
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false } as MediaQueryList);
    vi.useFakeTimers();
  });
  const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

  it("glides to where a button takes it, and stays there", () => {
    show({ question });
    expectQuestionAt(questionAt(SIZE));
    press("Zoom in");
    expectQuestionAt(questionAt(SIZE));
    pass(100);
    const { x } = placeOf("[data-question]");
    expect(x).toBeGreaterThan(questionAt(SIZE).x);
    expect(x).toBeLessThan(questionAt(SIZE, [1.7]).x);
    pass(400);
    expectQuestionAt(questionAt(SIZE, [1.7]));
    pass(1000);
    expectQuestionAt(questionAt(SIZE, [1.7]));
  });

  it("counts a press made on the way in full", () => {
    show({ question });
    press("Zoom in");
    pass(100);
    press("Zoom in");
    pass(1000);
    expectQuestionAt(questionAt(SIZE, [1.7, 1.7]));
  });

  it("stops where it is when someone takes hold of it", () => {
    show({ question });
    press("Zoom in");
    pass(100);
    const before = placeOf("[data-question]");
    fireEvent.pointerDown(theMap(), pointer({ x: 300, y: 200 }));
    fireEvent.pointerMove(theMap(), pointer({ x: 310, y: 200 }));
    pass(1000);
    expect(placeOf("[data-question]").x).toBeCloseTo(before.x + 10, 3);
    expect(placeOf("[data-question]").y).toBeCloseTo(before.y, 3);
  });
});

describe("the room the map has", () => {
  it("is taken up again when it changes: everything is in view, and each dot is found where it is now", () => {
    const resized: Array<() => void> = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(look: () => void) { resized.push(look); }
      observe() {}
      disconnect() {}
    });
    show({ question });
    expectQuestionAt(questionAt(SIZE));
    const narrow = { width: 360, height: 450 };
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(narrow.width);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(narrow.height);
    act(() => resized.forEach((look) => look()));
    const now = questionAt(narrow, [], { x: 30, y: CLEAR }); // its controls are above and below the dots
    expectQuestionAt(now);
    const nearest = { x: points[10], y: points[11] };
    const frame = frameFor(narrow, boundsOf(points, question), { x: 30, y: CLEAR });
    fireEvent.pointerMove(theMap(), pointer(toScreen(transformOf(home(frame), frame), nearest)));
    expect(card()).toHaveTextContent("How passage number 5 begins.");
  });

  it("is drawn in the pixels of the screen it is on, also once it is moved to another", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(new Proxy({}, { get: () => () => undefined, set: () => true }) as RenderingContext);
    vi.stubGlobal("devicePixelRatio", 2);
    const { container } = show({ question });
    const canvas = container.querySelector("canvas")!;
    const across = { width: SIZE.width + 2 * SPARE, height: SIZE.height + 2 * SPARE };
    expect([canvas.width, canvas.height]).toEqual([2 * across.width, 2 * across.height]);
    expect(canvas).toHaveStyle({ width: `${across.width}px`, height: `${across.height}px` });
    vi.stubGlobal("devicePixelRatio", 1.5);
    fireEvent(window, new Event("resize"));
    expect([canvas.width, canvas.height]).toEqual([1.5 * across.width, 1.5 * across.height]);
  });
});

describe("the legend", () => {
  const legend = () => within(screen.getByRole("group", { name: "Files on the map" }));

  it("names every file with its number of passages, the largest first", () => {
    show();
    expect(legend().getAllByRole("button").map((file) => file.textContent)).toEqual(["Handbook5 passages", "Coffee notes4 passages", "Tenancy agreement3 passages"]);
  });

  it("is a filter too: only the files pressed stand out, and only their dots can be pointed at", () => {
    show();
    fireEvent.click(legend().getByRole("button", { name: /Handbook/ }));
    expect(legend().getByRole("button", { name: /Handbook/ })).toHaveAttribute("aria-pressed", "true");
    says(/only those of Handbook stand out\./);
    fireEvent.pointerMove(theMap(), pointer(dot(9, null)));
    expect(card()).toBeNull();
    fireEvent.pointerMove(theMap(), pointer(dot(2, null)));
    expect(card()).toHaveTextContent("How passage number 2 begins.");
    press("Show all");
    fireEvent.pointerMove(theMap(), pointer(dot(9, null)));
    expect(card()).toHaveTextContent("How passage number 9 begins.");
  });

  it("folds a long list of files, but never one that is picked", () => {
    const many = passages.map((passage, id) => ({ ...passage, doc_id: `file-${id}`, document_name: `Paper ${id + 1}.pdf` }));
    show({ passages: many, startWith: ["file-10"] });
    const buttons = () => legend().getAllByRole("button").map((file) => file.textContent);
    expect(buttons()).toEqual([...Array.from({ length: 8 }, (_, i) => `Paper ${i + 1}1 passages`), "Paper 111 passages", "3 more files", "Show all"]);
    fireEvent.click(legend().getByRole("button", { name: "3 more files" }));
    expect(buttons().filter((words) => words?.startsWith("Paper"))).toHaveLength(12);
  });

  it("can start with the file a person came from", () => {
    show({ startWith: ["b"] });
    expect(legend().getByRole("button", { name: /Coffee notes/ })).toHaveAttribute("aria-pressed", "true");
    says(/only those of Coffee notes stand out\./);
    press("Show all");
    says(/dots close together/);
  });
});

describe("an index over the dots", () => {
  it("can be switched off to see the files, and on again", () => {
    show({ question, found, exact, index: cells });
    expect(screen.getByRole("radio", { name: "Clusters (IVF)" })).toBeChecked();
    expect(screen.queryByRole("group", { name: "Files on the map" })).toBeNull();
    switchTo("Files");
    expect(screen.getByRole("radio", { name: "Files" })).toBeChecked();
    expect(screen.getByRole("group", { name: "Files on the map" })).toBeInTheDocument();
    expect(screen.queryByRole("slider")).toBeNull();
    switchTo("Clusters (IVF)");
    expect(screen.getByRole("slider")).toBeInTheDocument();
  });

  it("has its switch inside the map however long the name of the index is", () => {
    show({ index: { ...cells, kind: "opqivfpq" } });
    expect(screen.getByRole("radiogroup", { name: "What the map shows" }).parentElement).toHaveClass("left-3", "max-w-[calc(100%-1.5rem)]");
  });

  it("takes its name from its kind, which is what the page says it is", () => {
    const { rerender } = show({ index: graph });
    expect(screen.getByRole("radio", { name: "Graph (HNSW)" })).toBeChecked();
    rerender(<PassageMap points={points} passages={passages} index={{ ...graph, kind: "custom" }} />);
    expect(screen.getByRole("radio", { name: "Your own" })).toBeChecked();
  });

  it.each(EVERY_RECIPE)("knows $name by its name and shows what is inside, if there is anything to see", (recipe) => {
    const { kind, name } = recipe;
    const vectors = clusteredVectors(60, 16, 4, 2);
    const settings = suggestedParams(recipe, vectors.count, vectors.dim);
    const built = recipe.build(vectors, settings, 1);
    const asked = row(vectors, 7);
    const { hits, steps } = built.search(asked, 3, { ...settings, explain: true });
    const spots = Float32Array.from({ length: 2 * vectors.count }, (_, i) => vectors.data[(i >> 1) * vectors.dim + (i % 2)]);
    const anatomy = built.anatomy();
    show({ points: spots, passages: undefined, question: { x: asked[0], y: asked[1] }, found: hits, index: { anatomy, steps } });
    const shown = screen.queryByRole("radio", { name: kind === "custom" ? /^Your own \(IVF\d+,SQ8,Refine\(Flat\)\)$/ : `${name} (${INDEXES[kind].term})` });
    if (["flat", "sq", "pq", "opq", "lsh"].includes(kind)) {
      expect(screen.queryByRole("radio")).toBeNull();
      expect(screen.queryByRole("slider")).toBeNull();
      says(/^60 made-up vectors; the question sits nearest to vector \d+\./);
      return;
    }
    expect(shown).toBeChecked();
    expect(Number((screen.getByRole("slider") as HTMLInputElement).max)).toBeGreaterThan(0);
    says(/^60 made-up vectors, (sorted into|linked into) .+; the search (opened|started at) .+ compared the question with (the signatures of )?\d+ /);
    tap({ x: -100, y: -100 }); // beside every dot: nothing is chosen, and nothing breaks
    expect(card()).toBeNull();
  });

  it("says of a dot which cell it is in and whether the search opened it", () => {
    show({ question, found, exact, index: cells });
    tap(dot(8));
    expect(card()).toHaveTextContent("Missed: 3rd nearest by the exact scan");
    expect(card()).toHaveTextContent("In cell 3 with 3 others, not opened");
    tap(dot(6));
    expect(card()).toHaveTextContent("In cell 2 with 2 others, opened 1st");
  });

  it("says of a dot how it is linked and when the search compared it", () => {
    show({ question, found: exact, exact, index: graph });
    tap(dot(6));
    expect(card()).toHaveTextContent("3 links, on 2 layers");
    expect(card()).toHaveTextContent("Compared 2nd");
    tap(dot(0));
    expect(card()).toHaveTextContent("1 link, on the bottom layer only");
    expect(card()).toHaveTextContent("Not compared in this search");
  });

  it("does without a search: the index alone can be shown", () => {
    show({ index: { anatomy: graph.anatomy } });
    says(/linked into a graph of 2 layers; the larger a dot, the more layers it is on\./);
    expect(screen.queryByRole("slider")).toBeNull();
  });

  it("shows nothing for an index that has no picture", () => {
    show({ index: { anatomy: { kind: "flat" } } });
    expect(screen.queryByRole("radiogroup", { name: "What the map shows" })).toBeNull();
    says(/^12 passages from 3 files; dots/);
  });
});

describe("the trees of an index", () => {
  /** Three trees over the same passages. The search below ends before it comes to the third. */
  const trees: MapIndex = {
    anatomy: {
      kind: "trees", leafSize: 6, trees: [
        { leafOf: Int32Array.from([0, 0, 0, 0, 1, 2, 2, 2, 2, 1, 1, 1]), leafSizes: Int32Array.from([4, 4, 4]), depth: 2 },
        { leafOf: Int32Array.from([0, 0, 0, 1, 1, 1, 1, 1, 1, 0, 0, 0]), leafSizes: Int32Array.from([6, 6]), depth: 1 },
        { leafOf: Int32Array.from([1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0]), leafSizes: Int32Array.from([6, 6]), depth: 1 },
      ],
    },
    steps: [
      { type: "leaf", tree: 0, leaf: 2, crossed: 0, planes: 2, members: [5, 6, 7, 8] },
      { type: "leaf", tree: 1, leaf: 1, crossed: 0, planes: 1, members: [3, 4, 5, 6, 7, 8] },
      { type: "leaf", tree: 0, leaf: 1, crossed: 0.05, planes: 0, members: [4, 9, 10, 11] },
    ],
  };
  const slider = () => screen.getByRole("slider") as HTMLInputElement;

  it("are looked at one after another, round and round, each with the leaves the search opened in it", () => {
    show({ question, found: exact, exact, index: trees });
    expect(screen.getByText("Tree 1 of 3")).toHaveAttribute("aria-live", "polite");
    says(/^12 passages from 3 files, sorted into 3 leaves by tree 1 of 3; the search opened 2 of them and 1 in the other trees, compared your question with 9 passages and found all of the 3 nearest\./);
    expect(slider()).toHaveAttribute("aria-valuetext", "2 of 2 leaves opened in this tree: 8 of 12 passages");
    press("Next tree");
    expect(screen.getByText("Tree 2 of 3")).toBeInTheDocument();
    says(/sorted into 2 leaves by tree 2 of 3; the search opened 1 of them and 2 in the other trees, compared your question with 9 passages/);
    expect(slider()).toHaveAttribute("aria-valuetext", "1 of 1 leaf opened in this tree: 6 of 12 passages");
    press("Next tree");
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.getByText("The search ended before it opened a leaf of this tree.")).toBeInTheDocument();
    press("Next tree");
    expect(screen.getByText("Tree 1 of 3")).toBeInTheDocument();
    press("Previous tree");
    expect(screen.getByText("Tree 3 of 3")).toBeInTheDocument();
  });

  it("say of a dot which leaf of this tree it is in, and whether the search met it there or in another", () => {
    show({ question, found: exact, exact, index: trees });
    tap(dot(6));
    expect(card()).toHaveTextContent("In leaf 3 with 3 others, opened 1st");
    tap(dot(3));
    expect(card()).toHaveTextContent("In leaf 1 with 3 others, not opened");
    expect(card()).toHaveTextContent("Compared in tree 2");
    press("Next tree");
    expect(card()).toHaveTextContent("In leaf 2 with 5 others, opened 1st");
    expect(card()).not.toHaveTextContent("Compared in");
  });

  it("show a search whole again in the next tree, also when the last one was gone through by hand", () => {
    show({ question, found: exact, exact, index: trees });
    press("One step back");
    expect(slider().value).toBe("1");
    press("Next tree");
    press("Previous tree");
    expect(slider().value).toBe("2");
  });

  it("can be looked at without a search, and are out of the way while the map shows the files", () => {
    show({ index: { anatomy: trees.anatomy } });
    says(/by tree 1 of 3; each line ties a dot to the middle of its leaf\./);
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.queryByText(/The search ended/)).toBeNull();
    press("Next tree");
    says(/by tree 2 of 3;/);
    switchTo("Files");
    expect(screen.queryByRole("button", { name: "Next tree" })).toBeNull();
    switchTo("Trees (Annoy)");
    expect(screen.getByText("Tree 2 of 3")).toBeInTheDocument();
  });

  it("start with the first in every index, which may have fewer than the last one had", () => {
    const { rerender } = show({ index: { anatomy: trees.anatomy } });
    press("Previous tree");
    expect(screen.getByText("Tree 3 of 3")).toBeInTheDocument();
    if (trees.anatomy.kind !== "trees") throw new Error("no trees");
    const [first] = trees.anatomy.trees;
    rerender(<PassageMap points={points} passages={passages} index={{ anatomy: { ...trees.anatomy, trees: [first] } }} />);
    says(/sorted into 3 leaves by one tree;/);
    expect(screen.queryByRole("button", { name: "Next tree" })).toBeNull(); // there is nothing to choose
  });
});

describe("a search, step by step", () => {
  it("keeps the room its longest words need, so that nothing moves while it plays", () => {
    show({ question, found, exact, index: cells });
    const words = screen.getAllByText(/cell centers? compared|cells? opened/).filter((element) => element.tagName === "SPAN");
    expect(words.map((element) => [element.textContent, element.getAttribute("aria-hidden")])).toEqual([
      ["3 cell centers compared, to choose the nearest", "true"], ["1 of 1 cell opened: 3 of 12 passages compared", "true"], ["1 of 1 cell opened: 3 of 12 passages compared", null],
    ]);
    for (const element of words.slice(0, 2)) expect(element).toHaveClass("invisible");
  });

  const ways = () => [...document.querySelectorAll("[data-way]")].map((line) => line.getAttribute("data-way"));
  const slider = () => screen.getByRole("slider") as HTMLInputElement;

  it("is shown whole at first, from the entry point down", () => {
    show({ question, found: exact, exact, index: graph });
    expect([slider().value, slider().max]).toEqual(["6", "6"]);
    expect(ways()).toEqual(["4 6", "6 5"]);
    expect(slider()).toHaveAttribute("aria-valuetext", "Done: 6 of 12 passages compared");
  });

  it("can be played from its beginning, paused, and gone on with", () => {
    vi.useFakeTimers();
    show({ question, found: exact, exact, index: graph });
    press("Play the search");
    expect(slider().value).toBe("0");
    expect(ways()).toEqual([]);
    act(() => void vi.advanceTimersByTime(400));
    const reached = Number(slider().value);
    expect(reached).toBeGreaterThan(0);
    expect(reached).toBeLessThan(6);
    press("Pause");
    act(() => void vi.advanceTimersByTime(5000));
    expect(Number(slider().value)).toBe(reached);
    press("Play the search");
    act(() => void vi.advanceTimersByTime(8000));
    expect(slider().value).toBe("6");
    expect(ways()).toEqual(["4 6", "6 5"]);
    expect(screen.getByRole("button", { name: "Play the search" })).toBeInTheDocument();
  });

  it("can be gone through by hand", () => {
    show({ question, found: exact, exact, index: graph });
    fireEvent.change(slider(), { target: { value: "2" } });
    expect(slider()).toHaveAttribute("aria-valuetext", "Layer 1: 2 of 12 passages compared");
    expect(ways()).toEqual([]);
    press("One step on");
    expect(slider()).toHaveAttribute("aria-valuetext", "Bottom layer: 3 of 12 passages compared");
    expect(ways()).toEqual(["4 6"]);
    press("One step back");
    expect(slider().value).toBe("2");
  });

  it("counts the passages in the cells it opened", () => {
    show({ question, found, exact, index: cells });
    expect(slider()).toHaveAttribute("aria-valuetext", "1 of 1 cell opened: 3 of 12 passages compared");
    press("One step back");
    expect(slider()).toHaveAttribute("aria-valuetext", "3 cell centers compared, to choose the nearest");
  });

  it("starts over, shown whole, when another question is asked", () => {
    const { rerender } = show({ question, found: exact, exact, index: graph });
    fireEvent.change(slider(), { target: { value: "2" } });
    rerender(<PassageMap points={points} passages={passages} question={{ x: 0.5, y: 0.3 }} found={exact} exact={exact} index={graph} />);
    expect(slider().value).toBe("6");
  });

  it("starts over for an index that was built again, however like the last one its search is, and for nothing less", () => {
    const { rerender } = show({ question, found: exact, exact, index: graph });
    const again = (index: MapIndex) => rerender(<PassageMap points={points} passages={passages} question={{ ...question }} found={exact} exact={exact} index={index} />);
    fireEvent.change(slider(), { target: { value: "2" } });
    again({ ...graph }); // the page was only drawn again
    expect(slider().value).toBe("2");
    again({ anatomy: { ...graph.anatomy }, steps: [...graph.steps!] });
    expect(slider().value).toBe("6");
  });
});

describe("when there is little or a great deal to show", () => {
  it("says what to do while there are no passages", () => {
    show({ points: new Float32Array(), passages: [], emptyAction: <button type="button">Add a file</button> });
    expect(screen.getByText("No passages yet")).toBeInTheDocument();
    expect(screen.getByText(/Add a file, and each of its passages becomes a dot/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add a file" })).toBeInTheDocument();
    expect(screen.queryByRole("application")).toBeNull();
  });

  it("says that it is loading", () => {
    show({ loading: true });
    expect(screen.getByRole("status")).toHaveTextContent("Placing your passages on the map");
    expect(screen.queryByRole("application")).toBeNull();
  });

  it("draws a single passage in the middle", () => {
    const onSelect = vi.fn();
    show({ points: points.slice(0, 2), passages: passages.slice(0, 1), onSelect });
    says(/^1 passage from 1 file\./);
    tap({ x: SIZE.width / 2, y: SIZE.height / 2 });
    expect(onSelect).toHaveBeenLastCalledWith(0);
  });

  it("draws a sample of a great many, says of how many, and leaves out nothing that was found", () => {
    const count = 20_000;
    const many = Float32Array.from({ length: 2 * count }, (_, i) => Math.sin(i * 12.9898) * (i % 2 ? 0.6 : 1));
    const hits = [count - 1, 77, 4242].map((id) => ({ id }));
    show({ points: many, passages: undefined, question: { x: 0, y: 0 }, found: hits });
    expect(theMap()).toHaveAccessibleName("Map of made-up vectors");
    // 6,000, and those of the three found that were not among them.
    says(/^A sample of 6,00[1-3] from 20,000 made-up vectors; the question sits nearest to vector 20,000\./);
    expect(listed("Vectors found").map((item) => item.querySelector("bdi")?.textContent)).toEqual(["Vector 20,000", "Vector 78", "Vector 4,243"]);
  });
});
