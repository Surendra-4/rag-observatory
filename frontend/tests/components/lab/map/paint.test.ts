import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPainter, type Camera, type Picture } from "@/components/lab/map/paint";

const SIZE = { width: 400, height: 300 };

let dots: Array<{ x: number; y: number }>;
let lines: Array<{ from: number[]; to: number[]; width: number; alpha: number }>;

/** Takes notes of what is drawn: the canvas of a test environment draws nothing. */
function notes(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  let at = [0, 0];
  const pen: Record<string, unknown> = {
    canvas,
    drawImage: (...[, , , , , x, y, width, height]: number[]) => dots.push({ x: x + width / 2, y: y + height / 2 }),
    moveTo: (x: number, y: number) => { at = [x, y]; },
    lineTo: (x: number, y: number) => lines.push({ from: at, to: [x, y], width: pen.lineWidth as number, alpha: pen.globalAlpha as number }),
  };
  return new Proxy(pen, { get: (all, name: string) => all[name] ?? (() => undefined) }) as unknown as CanvasRenderingContext2D;
}

beforeEach(() => {
  [dots, lines] = [[], []];
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null); // for the small canvas that holds one dot of each kind
});

/** A row of dots, one map unit apart, each linked to the next one and to the one after that. */
const COUNT = 1000;
const row: Picture = {
  points: Float32Array.from({ length: 2 * COUNT }, (_, i) => (i % 2 ? 0 : i / 2)),
  ids: Int32Array.from({ length: COUNT }, (_, i) => i), styleOf: new Uint8Array(COUNT), styles: [{ fill: "#fff", line: "#000", alpha: 1, size: 1 }],
  ground: "#fff", strokes: [], centres: [],
  links: {
    pairs: Int32Array.from([1, 2].flatMap((far) => Array.from({ length: COUNT - far }, (_, i) => [i, i + far]).flat())),
    ends: [2 * (COUNT - 1), 2 * (COUNT - 1) + 2 * (COUNT - 2)], colour: "#000", alpha: 0.2, width: 1,
  },
};
const camera: Camera = { size: SIZE, transform: { scale: 0.4, left: 0, top: 150 }, radius: 4, centre: 5, links: 500, density: 1, grown: 1 };
const paint = (picture: Picture, more: Partial<Camera>) => createPainter()(notes(document.createElement("canvas")), picture, { ...camera, ...more });

describe("drawing the map", () => {
  it("draws every dot that can be seen where it belongs, and none that cannot", () => {
    paint(row, { transform: { scale: 40, left: -4000, top: 150 } });
    expect(dots).toEqual(Array.from({ length: 11 }, (_, i) => ({ x: 40 * i, y: 150 })));
  });

  it("leaves out the dots of what was found, which the page draws over the others", () => {
    paint({ ...row, lifted: new Set([101, 104]) }, { transform: { scale: 40, left: -4000, top: 150 } });
    expect(dots.map(({ x }) => x)).toEqual([0, 80, 120, 200, 240, 280, 320, 360, 400]);
  });

  it("says when the browser gave nothing to draw the dots with, and tries again at the next drawing", () => {
    const painter = createPainter();
    const draw = () => painter(notes(document.createElement("canvas")), row, camera);
    expect(draw()).toBe(false);
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(function (this: HTMLCanvasElement) { return notes(this); } as never);
    expect(draw()).toBe(true);
  });

  it("draws the shortest links alone where all would run into each other, and more from close by", () => {
    const longest = () => Math.max(...lines.map(({ from, to }) => to[0] - from[0]));
    paint(row, {});
    expect(lines).toHaveLength(COUNT - 1);
    expect(longest()).toBeCloseTo(0.4);
    lines = [];
    paint(row, { transform: { scale: 4, left: 0, top: 150 } });
    expect(lines.length).toBeLessThan(210);
    expect(longest()).toBeCloseTo(8);
  });

  it("draws thin lines as thin as the screen can, and stronger for it", () => {
    paint(row, { density: 3 });
    expect(lines[0].width).toBeCloseTo(1 / 3);
    expect(lines[0].alpha).toBeCloseTo(0.6);
  });

  it("draws a center as a diamond as large as there is room for, with a line thin enough to see into a small one", () => {
    const diamond = (centre: number) => {
      lines = [];
      paint({ ...row, links: null, centres: [{ at: [250, 0], fill: "#fff", line: "#000", size: 0.8 }] }, { centre });
      return { corners: lines.map(({ to }) => to), line: lines[0].width };
    };
    expect(diamond(5)).toEqual({ corners: [[104, 150], [100, 154], [96, 150]], line: expect.closeTo(1.6) });
    expect(diamond(10).line).toBe(2);
    expect(diamond(3).line).toBeCloseTo(0.96);
  });

  it("lets the lines to the dots grow out from their centre", () => {
    paint({ ...row, links: null, strokes: [{ colour: "#000", alpha: 1, width: 2, ends: [100, 0, 200, 0] }] }, { transform: { scale: 1, left: 0, top: 150 }, grown: 0.25 });
    expect(lines.map(({ from, to }) => [from, to])).toEqual([[[100, 150], [125, 150]]]);
  });
});
