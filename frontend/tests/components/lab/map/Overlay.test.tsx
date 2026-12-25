import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Overlay } from "@/components/lab/map/Overlay";
import { placeTags } from "@/components/lab/map/tags";
import type { Point } from "@/components/lab/map/view";

/** How wide Chrome draws the words on the map, in Castoro italic and with the ground behind them, in pixels. */
const WIDTHS: Record<string, number> = {
  Start: 44.6, Question: 71.8, "Who pays?": 83, "MMMM WWWW": 130.2, "illicit filling till lift": 130.9, "Où est la caution ?": 131.9,
  "Who pays for repairs?": 154.7, "How long do I brew it?": 157, "Кто платит за ремонт?": 169.5, "When do I get my deposit back?": 215.4,
};
/** A map on a phone. */
const FRAME = { width: 358, height: 448, margin: { x: 24, y: 64 }, bounds: { minX: -1, maxX: 1, minY: -1, maxY: 1 }, unit: 100 };

type Box = { left: number; top: number; right: number; bottom: number };

/** The words that are shown, with the room they take, and how wide they may get. */
function wordsOn({ asked, start, chips = [], text }: { asked: Point; start?: Point; chips?: Point[]; text?: string }) {
  const { container, unmount } = render(
    <Overlay
      frame={FRAME} place={() => start ?? asked} question={{ x: 0, y: 0, text }} asked={asked}
      marked={chips.map((at, i) => ({ mark: { id: i, kind: "found", place: i + 1 }, spot: at, at, number: at, radius: 6, look: null }))}
      way={start ? { paths: [[0, 1]], gaps: [], start: 0, at: null } : null} ties={null} waits={false} rings={[]}
    />,
  );
  const words = new Map([...container.querySelectorAll<HTMLElement>("span[dir=auto]")].map((tag): [string, Box & { most: number }] => {
    const [left, top] = /translate\((.+)px, (.+)px\)/.exec(tag.style.transform)!.slice(1).map(Number);
    return [tag.textContent!, { left, top, right: left + WIDTHS[tag.textContent!], bottom: top + 26, most: parseFloat(tag.style.maxWidth) }];
  }));
  unmount();
  return words;
}

const apart = (a: Box, b: Box) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
/** A dot, 24 pixels wide. */
const dot = ({ x, y }: Point): Box => ({ left: x - 12, right: x + 12, top: y - 12, bottom: y + 12 });

describe("the words on the map", () => {
  it("stand beside the question and beside the start of a way, with neither on the other", () => {
    const [asked, start] = [{ x: 120, y: 200 }, { x: 160, y: 204 }];
    const words = wordsOn({ asked, start });
    expect([...words.keys()].sort()).toEqual(["Question", "Start"]);
    expect(apart(words.get("Question")!, words.get("Start")!)).toBe(true);
  });

  it("never cover each other or either dot, wherever the two are", () => {
    const wrong: string[] = [];
    let both = 0;
    const places = [90, 160, 230, 300].flatMap((x) => [130, 200, 270].map((y) => ({ x, y })));
    const around = [16, 40, 80].flatMap((far) => [0, 1, 2, 3, 4, 5, 6, 7].map((turn) => ({ x: far * Math.cos((turn * Math.PI) / 4), y: far * Math.sin((turn * Math.PI) / 4) })));
    for (const asked of places) {
      for (const { x, y } of around) {
        const start = { x: asked.x + x, y: asked.y + y };
        for (const text of [undefined, "Who pays for repairs?"]) {
          const words = wordsOn({ asked, start, text });
          const beside = words.get("Start");
          const said = words.get("Question") ?? words.get("Who pays for repairs?");
          if ((said && beside && !apart(said, beside)) || (said && !apart(said, dot(start))) || (beside && !apart(beside, dot(asked)))) wrong.push(JSON.stringify({ asked, start, text }));
          if (said && beside) both++;
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(both).toBeGreaterThan(0.95 * places.length * around.length * 2);
  });

  it("are not cut short where there is room, however wide their letters are", () => {
    for (const [text, width] of Object.entries(WIDTHS)) {
      const [[, { most }]] = wordsOn({ asked: { x: 170, y: 200 }, text }).entries();
      expect(most, text).toBeGreaterThanOrEqual(width);
    }
  });

  it("go to another side where a number is in the way, and are left out where every side has one", () => {
    const asked = { x: 170, y: 200 };
    const [right, left, above, below] = [{ x: 215, y: 200 }, { x: 125, y: 200 }, { x: 170, y: 170 }, { x: 170, y: 230 }];
    expect(wordsOn({ asked }).get("Question")!.left).toBeGreaterThan(asked.x);
    expect(wordsOn({ asked, chips: [right] }).get("Question")!.right).toBeLessThan(asked.x);
    expect(wordsOn({ asked, chips: [right, left] }).get("Question")!.bottom).toBeLessThan(asked.y);
    expect(wordsOn({ asked, chips: [right, left, above] }).get("Question")!.top).toBeGreaterThan(asked.y);
    expect(wordsOn({ asked, chips: [right, left, above, below] }).size).toBe(0);
  });
});

describe("the words beside the question", () => {
  const at = { x: 170, y: 200 };
  const words = ["Who pays for repairs?", "Question"];

  it("go where the fewest dots are, and are the short ones where the long ones would lie on many", () => {
    expect(placeTags(FRAME, [], { at, words }, null).question!.left).toBeGreaterThan(at.x);
    const below = placeTags(FRAME, [], { at, words }, null, ({ y }) => (y < 200 ? 2 : 0)).question!;
    expect([below.text, below.top > 200]).toEqual([words[0], true]);
    expect(placeTags(FRAME, [], { at, words }, null, ({ width }) => (width > 100 ? 9 : 1)).question!.text).toBe("Question");
    expect(placeTags(FRAME, [], { at, words }, null, () => 9).question).not.toBeNull();
  });
});

describe("a passage that was found", () => {
  const look = { fill: "rgb(1 2 3)", line: "rgb(4 5 6)", alpha: 1, size: 1 };
  const drawn = (kind: "found" | "instead" | "missed", at: Point) => {
    const spot = { x: 200, y: 200 };
    const { container } = render(
      <Overlay
        frame={FRAME} place={() => spot} question={{ x: 0, y: 0 }} asked={{ x: 100, y: 200 }} way={null} ties={null} waits={false} rings={[]}
        marked={[{ mark: { id: 7, kind, place: 3 }, spot, at, number: { x: at.x + 17, y: at.y }, radius: 6, look }]}
      />,
    );
    const dot = container.querySelector("[data-dot='7']")!;
    return { dot, ring: dot.querySelector("[data-ringed]")!, leader: dot.querySelector("[data-leader]"), number: container.querySelector("[data-mark]")!, lines: container.querySelectorAll("line, polyline") };
  };

  it("has its dot in its own colours in a ring, and its number beside it", () => {
    const { dot, ring, leader, number } = drawn("found", { x: 200, y: 200 });
    expect([...dot.querySelectorAll("circle")].map((circle) => circle.getAttribute("fill"))).toEqual(expect.arrayContaining([look.line, look.fill]));
    expect([ring.getAttribute("cx"), ring.getAttribute("r")]).toEqual(["200", "8.5"]);
    expect(number).toHaveTextContent("3");
    expect(leader).toBeNull();
  });

  it.each(["found", "instead", "missed"] as const)("has no line from the question to it, as its distance says enough: %s", (kind) => {
    expect(drawn(kind, { x: 200, y: 200 }).lines).toHaveLength(0);
  });

  it("is tied to its place by a short line where its dot stands beside it", () => {
    const { ring, leader } = drawn("found", { x: 200, y: 220 });
    expect(ring.getAttribute("cy")).toBe("220");
    expect(["x1", "y1", "x2", "y2"].map((end) => leader!.getAttribute(end))).toEqual(["200", "200", "200", "211.5"]);
  });

  it("can be told from one that was missed and from one that was returned instead", () => {
    const [found, instead, missed] = (["found", "instead", "missed"] as const).map((kind) => drawn(kind, { x: 200, y: 200 }));
    expect([found, instead, missed].map(({ ring }) => ring.hasAttribute("stroke-dasharray"))).toEqual([false, false, true]);
    expect(instead.ring.getAttribute("stroke")).not.toBe(found.ring.getAttribute("stroke"));
    expect([found, instead, missed].map(({ number }) => number.textContent)).toEqual(["3", "3", ""]);
    expect(missed.number.querySelector("svg")).not.toBeNull();
  });
});
