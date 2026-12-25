import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Picture } from "@/components/lab/map/paint";
import { SPARE, usePainting } from "@/components/lab/map/usePainting";
import { boundsOf, frameFor, home, panBy, toScreen, transformOf, zoomAt, type Point, type View } from "@/components/lab/map/view";

const SIZE = { width: 640, height: 400 };
const DENSITY = 2;

// A grid of dots, so that some are in view however close one looks. A small one, as each view is checked dot by dot.
const ACROSS = 9;
const points = Float32Array.from({ length: 2 * ACROSS * ACROSS }, (_, i) => (i % 2 ? Math.floor(i / 2 / ACROSS) : (i / 2) % ACROSS) / 4 - 1);
const ids = Int32Array.from({ length: ACROSS * ACROSS }, (_, i) => i);
const frame = frameFor(SIZE, boundsOf(points), { x: 30, y: 30 });
const picture: Picture = {
  points, ids, ground: "#fff", styleOf: new Uint8Array(ids.length), styles: [{ fill: "#fff", line: "#000", alpha: 1, size: 1 }], strokes: [], links: null, centres: [],
};

let drawings: Point[][];
let canvas: HTMLCanvasElement;

beforeEach(() => {
  drawings = [];
  canvas = document.createElement("canvas");
  vi.useFakeTimers();
  // The canvas of a test environment draws nothing, so this one takes notes: a new drawing starts when the canvas is wiped.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    const notes: Record<string, unknown> = {
      canvas: this,
      clearRect: () => drawings.push([]),
      drawImage: (...[, , , , , x, y, width, height]: number[]) => drawings[drawings.length - 1].push({ x: x + width / 2, y: y + height / 2 }),
    };
    return new Proxy(notes, { get: (all, name: string) => all[name] ?? (() => undefined), set: () => true }) as unknown as RenderingContext;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const pass = (ms: number) => void vi.advanceTimersByTime(ms);

function lookAt(first: View) {
  const ref = { current: canvas };
  const props = (view: View) => ({ transform: transformOf(view, frame), zoom: view.zoom });
  const hook = renderHook(({ transform, zoom }) => usePainting(ref, picture, { size: SIZE, transform, zoom, density: DENSITY, grown: 1 }), { initialProps: props(first) });
  return (view: View) => hook.rerender(props(view));
}

/** Every dot in view is seen where it belongs: where the last drawing has it, carried along by the canvas's own transform. */
function expectInPlace(view: View) {
  const [times, right, down] = canvas.style.transform === "none" ? [1, 0, 0]
    : (/^matrix\((.+), 0, 0, .+, (.+), (.+)\)$/.exec(canvas.style.transform) ?? []).slice(1).map(Number);
  const seen = drawings[drawings.length - 1].map(({ x, y }) => ({ x: (x / DENSITY) * times + right - SPARE, y: (y / DENSITY) * times + down - SPARE }));
  const wanted = [...ids].map((id) => toScreen(transformOf(view, frame), { x: points[2 * id], y: points[2 * id + 1] }))
    .filter(({ x, y }) => x >= 0 && x <= SIZE.width && y >= 0 && y <= SIZE.height);
  expect(wanted.length).toBeGreaterThan(3);
  const off = wanted.map(({ x, y }) => Math.min(...seen.map((dot) => Math.hypot(dot.x - x, dot.y - y))));
  expect(Math.max(...off)).toBeLessThan(0.75);
}

describe("keeping the picture up with the map", () => {
  it("draws every dot where it belongs, on a canvas with an edge to spare", () => {
    lookAt(home(frame));
    expect(drawings).toHaveLength(1);
    expect([canvas.width, canvas.height]).toEqual([(640 + 2 * SPARE) * DENSITY, (400 + 2 * SPARE) * DENSITY]);
    expectInPlace(home(frame));
  });

  it("moves the finished picture instead of drawing it again, as long as it covers the map", () => {
    const start = zoomAt(home(frame), frame, 3, { x: 320, y: 200 });
    const show = lookAt(start);
    for (const [dx, dy] of [[13, -7], [60.3, 40.8], [-90, 100], [SPARE, -SPARE]]) {
      const view = panBy(start, frame, dx, dy);
      show(view);
      expectInPlace(view);
      // On whole pixels of the screen, of which there are two to one of the page's, so that the dots stay sharp.
      expect(canvas.style.transform).toBe(`matrix(1, 0, 0, 1, ${Math.round(2 * dx) / 2}, ${Math.round(2 * dy) / 2})`);
      pass(1000);
    }
    expect(drawings).toHaveLength(1);
  });

  it("draws again when the map is moved past the spare edge", () => {
    const start = zoomAt(home(frame), frame, 3, { x: 320, y: 200 });
    const show = lookAt(start);
    pass(1000);
    const view = panBy(start, frame, SPARE + 20, 0);
    show(view);
    expect(drawings).toHaveLength(2);
    expectInPlace(view);
  });

  /** Zooms for a second, sixty steps of it. */
  function zoomFor(show: (view: View) => void) {
    let view = home(frame);
    for (let i = 0; i < 60; i++) {
      view = zoomAt(view, frame, 1.02, { x: 200, y: 150 });
      pass(16);
      show(view);
      expectInPlace(view);
    }
  }

  it("while someone zooms, scales the last picture and draws only now and then", () => {
    zoomFor(lookAt(home(frame)));
    expect(drawings.length).toBeGreaterThan(3); // so it never gets too coarse
    expect(drawings.length).toBeLessThan(9); // and not for each of the 60 steps
  });

  it.each([[60, 2, 3], [300, 1, 1], [3000, 1, 1]])("draws less often on a device whose next frame comes only after %i ms", (late, least, most) => {
    vi.stubGlobal("requestAnimationFrame", (next: FrameRequestCallback) => setTimeout(() => next(performance.now()), late));
    zoomFor(lookAt(home(frame)));
    expect(drawings.length).toBeGreaterThanOrEqual(least);
    expect(drawings.length).toBeLessThanOrEqual(most);
    pass(10_000);
    expect(canvas.style.transform).toBe("none"); // and still ends with a sharp picture before long
  });

  it("draws at once when there is something else to show, then rests anew, and stops when the map is gone", () => {
    vi.stubGlobal("requestAnimationFrame", (next: FrameRequestCallback) => setTimeout(() => next(performance.now()), 50)); // so a rest lasts 400 ms
    const ref = { current: canvas };
    const at = (view: View, shown: Picture) => ({ shown, transform: transformOf(view, frame), zoom: view.zoom });
    const closer = zoomAt(home(frame), frame, 1.5, { x: 200, y: 150 });
    const { rerender, unmount } = renderHook(({ shown, transform, zoom }) => usePainting(ref, shown, { size: SIZE, transform, zoom, density: DENSITY, grown: 1 }), { initialProps: at(home(frame), picture) });
    pass(300);
    const other = { ...picture };
    rerender(at(home(frame), other));
    expect(drawings).toHaveLength(2);
    rerender(at(closer, other));
    pass(400); // the rest after the first drawing is over by now, but not the one after the second
    expect(drawings).toHaveLength(2);
    unmount();
    pass(10_000);
    expect(drawings).toHaveLength(2);
  });

  it("ends with a sharp picture once the zooming stops", () => {
    const show = lookAt(home(frame));
    const view = zoomAt(home(frame), frame, 1.5, { x: 200, y: 150 });
    show(view);
    expect(drawings).toHaveLength(1);
    expect(canvas.style.transform).toMatch(/^matrix\(1\.5/);
    pass(1000);
    expect(drawings).toHaveLength(2);
    expect(canvas.style.transform).toBe("none");
    expectInPlace(view);
  });
});
