import { describe, expect, it } from "vitest";
import {
  boundsOf, cardBeside, centreSize, dotAt, dotRadius, dotTowards, frameFor, home, isHome, MAX_ZOOM, mixed, nudgeTo, panBy, pileAt, placeMarks, refit, sampleIds,
  spread, toMap, toScreen, transformOf, viewOf, zoomAt, type Direction, type Point,
} from "@/components/lab/map/view";
import { rng } from "@/lib/lab/vectors";

const SIZE = { width: 640, height: 400 };
const MARGIN = { x: 30, y: 30 };

function scattered(count: number, seed = 1): Float32Array {
  const next = rng(seed);
  return Float32Array.from({ length: 2 * count }, () => 2 * next() - 1);
}

const points = scattered(300);
const all = sampleIds(300, 300);
const spot = (id: number): Point => ({ x: points[2 * id], y: points[2 * id + 1] });
const frame = frameFor(SIZE, boundsOf(points), MARGIN);
const whole = home(frame);
const close = zoomAt(whole, frame, 3.7, { x: 260, y: 150 });
const aside = panBy(zoomAt(whole, frame, 12, { x: 500, y: 300 }), frame, 80, -45);
const VIEWS = [["with everything in view", whole], ["zoomed in", close], ["zoomed in and moved", aside]] as const;

const near = (a: Point, b: Point, digits = 3) => {
  expect(a.x).toBeCloseTo(b.x, digits);
  expect(a.y).toBeCloseTo(b.y, digits);
};

describe("from the map to the screen and back", () => {
  it("puts the middle of the map in the middle of the frame, and up on the map is up on the screen", () => {
    const square = frameFor({ width: 260, height: 260 }, { minX: -1, maxX: 1, minY: -1, maxY: 1 }, MARGIN);
    const t = transformOf(home(square), square);
    expect(toScreen(t, { x: 0, y: 0 })).toEqual({ x: 130, y: 130 });
    expect(toScreen(t, { x: 1, y: 1 })).toEqual({ x: 230, y: 30 });
    expect(toMap(t, { x: 30, y: 230 })).toEqual({ x: -1, y: -1 });
  });

  it.each(VIEWS)("brings every point back to where it was, %s", (_, view) => {
    const t = transformOf(view, frame);
    for (const id of all) near(toMap(t, toScreen(t, spot(id))), spot(id), 6);
    near(toScreen(t, toMap(t, { x: 17, y: 333 })), { x: 17, y: 333 });
  });

  it.each([["wide", SIZE], ["narrow", { width: 300, height: 480 }]])("fits every dot, and a question that lies outside them, between the margins of a %s frame", (_, size) => {
    const f = frameFor(size, boundsOf(points, { x: 1.6, y: -0.2 }), { x: 30, y: 66 });
    const t = transformOf(home(f), f);
    const seen = [...all].map(spot).concat({ x: 1.6, y: -0.2 }).map((p) => toScreen(t, p));
    const [xs, ys] = [seen.map(({ x }) => x), seen.map(({ y }) => y)];
    const room = [Math.min(...xs) - 30, size.width - 30 - Math.max(...xs), Math.min(...ys) - 66, size.height - 66 - Math.max(...ys)];
    for (const left of room) expect(left).toBeGreaterThan(-0.01);
    expect(Math.min(...room)).toBeLessThan(0.01); // and as large as that allows
  });

  it("finds room for a single dot, which has no width of its own", () => {
    const one = Float32Array.from([0.4, -0.7]);
    const f = frameFor(SIZE, boundsOf(one), MARGIN);
    near(toScreen(transformOf(home(f), f), { x: one[0], y: one[1] }), { x: 320, y: 200 });
  });
});

describe("zooming", () => {
  it("keeps what is under the pointer under the pointer", () => {
    const pointer = { x: 170, y: 260 };
    for (const factor of [1.1, 2.5, 4]) {
      const under = toMap(transformOf(close, frame), pointer);
      near(toScreen(transformOf(zoomAt(close, frame, factor, pointer), frame), under), pointer);
    }
  });

  it("shows everything again once it has been zoomed out all the way, wherever the map was", () => {
    let view = aside;
    expect(isHome(view, frame)).toBe(false);
    for (let i = 0; i < 40; i++) view = zoomAt(view, frame, 0.8, { x: 5, y: 390 });
    expect(isHome(view, frame)).toBe(true);
  });

  it("goes neither closer than the closest nor further out than everything", () => {
    expect(zoomAt(whole, frame, 1e6, { x: 0, y: 0 }).zoom).toBe(MAX_ZOOM);
    expect(zoomAt(close, frame, 1e-6, { x: 0, y: 0 }).zoom).toBe(1);
  });
});

describe("moving", () => {
  it("moves every dot by as many pixels as the pointer went", () => {
    const before = toScreen(transformOf(close, frame), spot(7));
    const after = toScreen(transformOf(panBy(close, frame, 25, -40), frame), spot(7));
    near(after, { x: before.x + 25, y: before.y - 40 });
  });

  it("never moves the dots out of sight", () => {
    for (const [dx, dy] of [[1e5, 0], [-1e5, 0], [0, 1e5], [0, -1e5]]) {
      const { x, y } = panBy(close, frame, dx, dy);
      const { minX, maxX, minY, maxY } = frame.bounds;
      expect(x).toBeGreaterThanOrEqual(minX);
      expect(x).toBeLessThanOrEqual(maxX);
      expect(y).toBeGreaterThanOrEqual(minY);
      expect(y).toBeLessThanOrEqual(maxY);
    }
  });

  it("brings a dot into view, and leaves the map alone if it can be seen", () => {
    const outside = [...all].find((id) => toScreen(transformOf(aside, frame), spot(id)).x < -50) as number;
    const moved = toScreen(transformOf(nudgeTo(aside, frame, spot(outside)), frame), spot(outside));
    expect(moved.x).toBeGreaterThanOrEqual(28);
    expect(moved.y).toBeGreaterThanOrEqual(28);
    expect(moved.x).toBeLessThanOrEqual(612);
    expect(moved.y).toBeLessThanOrEqual(372);
    for (const id of all) expect(nudgeTo(whole, frame, spot(id))).toBe(whole);
  });

  it("gets close to a few points with all of them in view, but not so close that nothing else is left", () => {
    const some = [3, 40, 41].map((id) => ({ x: 0.2 + points[2 * id] / 10, y: 0.3 + points[2 * id + 1] / 10 }));
    const view = viewOf(frame, some);
    expect(view.zoom).toBeGreaterThan(3);
    for (const p of some) {
      const { x, y } = toScreen(transformOf(view, frame), p);
      expect(x).toBeGreaterThan(20);
      expect(x).toBeLessThan(620);
      expect(y).toBeGreaterThan(20);
      expect(y).toBeLessThan(380);
    }
    expect(viewOf(frame, [{ x: 0, y: 0 }]).zoom).toBe(12);
  });

  it("fits a picture drawn for one view to another by scaling and moving it", () => {
    const [drawn, wanted] = [transformOf(close, frame), transformOf(aside, frame)];
    const { times, right, down } = refit(drawn, wanted);
    for (const id of [0, 11, 250]) {
      const old = toScreen(drawn, spot(id));
      near({ x: old.x * times + right, y: old.y * times + down }, toScreen(wanted, spot(id)));
    }
  });
});

describe("which dot a press is meant for", () => {
  it.each(VIEWS)("is the closest one within reach, %s", (_, view) => {
    const t = transformOf(view, frame);
    const next = rng(4);
    let hits = 0;
    for (let i = 0; i < 300; i++) {
      const { x, y } = toScreen(t, spot(Math.floor(300 * next())));
      const at = { x: x + 40 * next() - 20, y: y + 40 * next() - 20 };
      const distances = [...all].map((id) => { const dot = toScreen(t, spot(id)); return Math.hypot(dot.x - at.x, dot.y - at.y); });
      const least = Math.min(...distances);
      const expected = least < 12 ? distances.indexOf(least) : -1;
      if (expected >= 0) hits++;
      expect(dotAt(points, all, t, at, 12)).toBe(expected);
    }
    expect(hits).toBeGreaterThan(50);
    expect(hits).toBeLessThan(290); // some presses are meant for no dot
  });

  it("measures the reach on the screen, not on the map", () => {
    const one = Float32Array.from([0, 0, 1, 1]);
    const f = frameFor(SIZE, boundsOf(one), MARGIN);
    for (const zoom of [1, 20]) {
      const t = transformOf({ x: 0, y: 0, zoom }, f);
      expect(dotAt(one, [0, 1], t, { x: 331, y: 200 }, 12)).toBe(0);
      expect(dotAt(one, [0, 1], t, { x: 333, y: 200 }, 12)).toBe(-1);
    }
  });

  it("only finds dots that are on the map now", () => {
    const t = transformOf(whole, frame);
    expect(dotAt(points, all, t, toScreen(t, spot(8)), 3)).toBe(8);
    expect(dotAt(points, all.filter((id) => id !== 8), t, toScreen(t, spot(8)), 0.01)).toBe(-1);
  });

  it("names every dot that lies on one spot, the lowest number first", () => {
    const pile = Float32Array.from([0.5, 0.5, 0, 0, 0.5, 0.5, 0.5, 0.4, 0.5, 0.5]);
    expect(pileAt(pile, [4, 3, 2, 1, 0], 2, new Set())).toEqual([0, 2, 4]);
    // One that was found stands apart from the others.
    expect([2, 0].map((id) => pileAt(pile, [4, 3, 2, 1, 0], id, new Set([0])))).toEqual([[2, 4], [0, 2, 4]]);
  });
});

describe("arrow keys", () => {
  it("go to the nearest dot that way rather than to one that lies aside", () => {
    const few = Float32Array.from([0, 0, 0.3, 0.05, 0.1, 0.6, -0.2, 0, 0, -0.9]);
    const from = (direction: Direction) => dotTowards(few, [0, 1, 2, 3, 4], 0, direction);
    expect([from("right"), from("up"), from("left"), from("down")]).toEqual([1, 2, 3, 4]);
  });

  it("lead from any dot to the outermost one on each side, where they stop", () => {
    const outermost: Record<Direction, number> = { left: Infinity, down: Infinity, right: -Infinity, up: -Infinity };
    const value = (id: number, direction: Direction) => (direction === "left" || direction === "right" ? points[2 * id] : points[2 * id + 1]);
    for (const direction of ["left", "right", "up", "down"] as const) {
      for (const id of all) outermost[direction] = (direction === "left" || direction === "down" ? Math.min : Math.max)(outermost[direction], value(id, direction));
      for (const start of [0, 77, 191]) {
        let id = start;
        for (let before = -1, step = 0; id !== before && step < 300; step++) [before, id] = [id, dotTowards(points, all, id, direction)];
        expect(value(id, direction)).toBe(outermost[direction]);
      }
    }
  });
});

describe("a sample", () => {
  const found = [9_999, 12, 4_001];

  it("keeps every passage a question found", () => {
    const sample = new Set(sampleIds(10_000, 1000, found));
    for (const id of found) expect(sample.has(id)).toBe(true);
  });

  it("is as large as asked for, and the same dots whatever was found", () => {
    const plain = sampleIds(10_000, 1000);
    expect(new Set(plain).size).toBe(1000);
    expect(sampleIds(10_000, 1000)).toEqual(plain);
    const more = new Set(sampleIds(10_000, 1000, found));
    expect([...plain].every((id) => more.has(id))).toBe(true);
    expect(more.size).toBeLessThanOrEqual(1003);
  });

  it("takes about as many from every part of the whole", () => {
    const perTenth = new Array<number>(10).fill(0);
    for (const id of sampleIds(10_000, 1000)) perTenth[Math.floor(id / 1000)]++;
    for (const n of perTenth) {
      expect(n).toBeGreaterThan(65);
      expect(n).toBeLessThan(140);
    }
  });

  it("is everything when there is room for everything", () => {
    expect([...sampleIds(5, 5, [2])]).toEqual([0, 1, 2, 3, 4]);
  });

  it("is drawn in an order that puts no file on top of all others", () => {
    const order = mixed(sampleIds(1000, 1000));
    expect([...order].sort((a, b) => a - b)).toEqual([...sampleIds(1000, 1000)]);
    const onTop = [...order.slice(-100)].filter((id) => id >= 900).length; // of the last hundred drawn, those of the last tenth of the passages
    expect(onTop).toBeLessThan(25);
  });
});

describe("round marks on the map", () => {
  const round = (dots: Point[], reach = 14) => dots.map((dot) => ({ ...dot, reach }));
  const apart = (placed: Point[]) => Math.min(...placed.flatMap((a, i) => placed.slice(i + 1).map((b) => Math.hypot(a.x - b.x, a.y - b.y))));

  it("stay on their dots where there is room", () => {
    const dots = [{ x: 10, y: 10 }, { x: 60, y: 10 }, { x: 10, y: 200 }];
    expect(spread(round(dots))).toEqual(dots);
  });

  it("never cover each other or the question, even from one and the same spot, and stay near their dots", () => {
    const next = rng(2);
    const dots = [...Array.from({ length: 6 }, () => ({ x: 100 + 12 * next(), y: 100 + 12 * next() })), { x: 100, y: 100 }, { x: 100, y: 100 }];
    const question = { x: 104, y: 98, reach: 11 };
    const placed = spread(round(dots), [question]);
    expect(apart(placed)).toBeGreaterThan(27);
    placed.forEach((p, i) => {
      expect(Math.hypot(p.x - question.x, p.y - question.y)).toBeGreaterThan(24);
      expect(Math.hypot(p.x - dots[i].x, p.y - dots[i].y)).toBeLessThan(90);
    });
  });

  it("are not moved under the controls of a narrow map, but to the side", () => {
    const within = { top: 76, bottom: 369 };
    // Five on one spot at the lower end, with the question right above them.
    const dots = Array.from({ length: 5 }, () => ({ x: 170, y: 366 }));
    const question = { x: 170, y: 350, reach: 11 };
    const placed = spread(round(dots), [question], within);
    expect(Math.max(...spread(round(dots), [question]).map(({ y }) => y))).toBeGreaterThan(380);
    expect(Math.max(...placed.map(({ y }) => y))).toBeLessThan(369.1);
    expect(apart(placed)).toBeGreaterThan(26);
    // A dot that is out of there itself, as from close by, keeps its number.
    expect(spread(round([{ x: 40, y: 430 }]), [], within)).toEqual([{ x: 40, y: 430 }]);
  });
});

describe("the dots of what was found, and their numbers", () => {
  const RADIUS = 6;
  const dotsAt = (...places: [x: number, y: number][]) => places.map(([x, y]) => ({ x, y, radius: RADIUS }));
  const far = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

  it("stay where the passages are, each number on the far side of the question, off the line from there", () => {
    const spots = dotsAt([200, 100], [100, 180]);
    const { dots, numbers: [right, below] } = placeMarks(spots, { x: 100, y: 100 });
    dots.forEach((dot, i) => near(dot, spots[i]));
    near(right, { x: 217, y: 100 });
    near(below, { x: 100, y: 197 });
    expect(placeMarks(dotsAt([200, 100]), null).numbers[0].x).toBeGreaterThan(210);
  });

  it("cover no other dot, number, question or centre of a cell, and no dot goes further than it must", () => {
    const next = rng(4);
    const asked = { x: 120, y: 100 };
    const centres = [{ x: 206, y: 103, reach: 5 }];
    const crowds = [dotsAt([200, 100], [212, 104], [222, 100], [260, 140]), dotsAt([124, 102], [124, 102], [205, 102]), dotsAt(...Array.from({ length: 10 }, (): [number, number] => [190 + 30 * next(), 90 + 30 * next()]))];
    for (const spots of crowds) {
      const { dots, numbers } = placeMarks(spots, asked, centres);
      const ring = RADIUS + 2.5;
      dots.forEach((dot, i) => {
        expect(far(dot, spots[i])).toBeLessThan(45);
        for (const other of dots.slice(i + 1)) expect(far(dot, other)).toBeGreaterThan(2 * ring);
        expect(far(dot, asked)).toBeGreaterThan(12 + ring);
        expect(far(dot, centres[0])).toBeGreaterThan(centres[0].reach + ring);
      });
      numbers.forEach((number, i) => {
        for (const dot of dots) expect(far(number, dot)).toBeGreaterThan(RADIUS + 9);
        // Further from every other dot than from its own, or tied to its own by a line.
        if (far(number, dots[i]) < RADIUS + 20) expect(Math.min(...dots.map((dot) => far(number, dot)))).toBeCloseTo(far(number, dots[i]));
        for (const other of numbers.slice(i + 1)) expect(far(number, other)).toBeGreaterThan(17);
        expect(far(number, centres[0])).toBeGreaterThan(centres[0].reach + 8);
      });
    }
  });

  it("keep out of the controls of a narrow map", () => {
    const { numbers } = placeMarks(dotsAt([170, 366], [170, 366], [180, 368]), { x: 170, y: 330 }, [], { top: 76, bottom: 369 });
    for (const { y } of numbers) expect(y).toBeLessThan(369.1);
    // Nor on its own dot, where the controls are on the far side of it.
    const { dots: [dot], numbers: [number] } = placeMarks(dotsAt([240, 77]), { x: 245, y: 190 }, [], { top: 76, bottom: 369 });
    expect(number.y).toBeGreaterThanOrEqual(76);
    expect(far(number, dot)).toBeGreaterThan(RADIUS + 9);
  });
});

describe("the card of a dot", () => {
  const PHONE = { width: 356, height: 445 };
  /** The card on the screen, with as much to say as fills `tall` pixels. */
  const boxOf = (at: Point, marks: Point[], size = SIZE, tall = 180) => {
    const place = cardBeside(at, size, marks);
    const height = Math.min(tall, place.maxHeight);
    const top = "top" in place ? place.top : size.height - place.bottom - height;
    return { left: place.left, right: place.left + place.width, top, bottom: top + height };
  };
  const covers = ({ left, right, top, bottom }: ReturnType<typeof boxOf>, { x, y }: Point, around = 0) =>
    x > left - around && x < right + around && y > top - around && y < bottom + around;

  it("goes to a side where it covers neither the question nor a number", () => {
    const at = { x: 500, y: 300 };
    const marks = [{ x: 500, y: 200 }, { x: 470, y: 160 }];
    for (const mark of marks) expect(covers(boxOf(at, marks), mark, 12)).toBe(false);
    expect(boxOf(at, []).bottom).toBeLessThan(at.y); // with nothing in the way it stands above
  });

  it.each([["a wide map or its zoom buttons", SIZE, 66], ["a phone's map", PHONE, 8]])("never covers the dot itself, nor the edge of %s, however much it has to say", (_, size, free) => {
    const wrong: string[] = [];
    for (const tall of [100, 180, 1000]) {
      for (let x = 5; x < size.width; x += 35) {
        for (let y = 5; y < size.height; y += 15) {
          const box = boxOf({ x, y }, [], size, tall);
          if (covers(box, { x, y }, 16)) wrong.push(`${tall} tall, it covers its dot at ${x}, ${y}`);
          if (Math.min(box.left, box.top, size.width - free - box.right + 8, size.height - box.bottom) < 8) wrong.push(`${tall} tall, for the dot at ${x}, ${y} it leaves the map`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it("stays clear of the controls of a phone's map, but would rather cover them than the dot", () => {
    expect(boxOf({ x: 100, y: 400 }, [], PHONE)).toMatchObject({ top: 66 });
    expect(boxOf({ x: 100, y: 40 }, [], PHONE)).toMatchObject({ bottom: PHONE.height - 66 });
    expect(boxOf({ x: 100, y: 230 }, [], PHONE)).toMatchObject({ top: 8, bottom: 188 });
  });
});

it.each([["dots", dotRadius, 2, 1000], ["the centers of cells", centreSize, 2.75, 100]])("draws %s smaller the more there are and the less room, and larger from close by", (_, sizeOf, least, some) => {
  const [phone, desktop] = [{ width: 340, height: 425 }, { width: 1000, height: 625 }];
  expect(sizeOf(3000, SIZE, 1)).toBeLessThan(sizeOf(20, SIZE, 1));
  expect(sizeOf(some, phone, 1)).toBeLessThan(sizeOf(some, desktop, 1));
  expect(sizeOf(3000, SIZE, 8)).toBeGreaterThan(sizeOf(3000, SIZE, 1));
  expect(sizeOf(100_000, SIZE, 1)).toBe(least);
  expect(sizeOf(0, SIZE, 1)).toBeLessThanOrEqual(6);
});
