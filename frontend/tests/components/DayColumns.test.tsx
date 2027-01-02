import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DayColumns, dayName } from "@/components/dashboard/DayColumns";

// On a phone a day's column is far narrower than a finger, so a finger can slide along them.

const DAYS = Array.from({ length: 10 }, (_, i) => `2026-12-${String(i + 10)}`);
const COUNTS = DAYS.map((_, i) => i + 1);
const named = (i: number) => `${dayName(DAYS[i])}: ${COUNTS[i]} accounts.`;

beforeEach(() => {
  // The columns are 100px across: ten to a column, and the chart begins at the left edge.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100, x: 0, y: 0, toJSON: () => ({}) });
});
afterEach(() => vi.restoreAllMocks());

function open() {
  render(<DayColumns label="Accounts" days={DAYS} counts={COUNTS} say={(n) => `${n} accounts`} />);
  const column = (i: number) => screen.getByRole("button", { name: named(i) });
  const pressed = () => screen.queryAllByRole("button", { pressed: true }).map((b) => b.getAttribute("aria-label"));
  return { column, pressed, caption: () => screen.getByRole("figure").querySelector("figcaption")!.textContent };
}

const touch = { pointerType: "touch" };

describe("a finger on a day chart", () => {
  it("reads the days it slides over, and leaves the last one chosen", () => {
    const { column, pressed, caption } = open();
    // A finger stays with the column it went down on, wherever it goes after.
    fireEvent.pointerDown(column(0), { ...touch, clientX: 5 });
    fireEvent.pointerMove(column(0), { ...touch, clientX: 45 });
    expect(caption()).toContain(named(4));
    fireEvent.pointerMove(column(0), { ...touch, clientX: 75 });
    expect(caption()).toContain(named(7));

    fireEvent.pointerUp(column(0), { ...touch, clientX: 75 });
    fireEvent.click(column(0)); // some browsers end a slide with a press where it began
    expect(pressed()).toEqual([named(7)]);
    expect(caption()).toContain(named(7));
  });

  it("stays on the last day past either end", () => {
    const { column, caption } = open();
    fireEvent.pointerDown(column(5), { ...touch, clientX: 55 });
    fireEvent.pointerMove(column(5), { ...touch, clientX: 300 });
    expect(caption()).toContain(named(9));
    fireEvent.pointerMove(column(5), { ...touch, clientX: -40 });
    expect(caption()).toContain(named(0));
  });

  it("presses one column where it does not slide, and again to let it go", () => {
    const { column, pressed } = open();
    const tap = () => {
      fireEvent.pointerDown(column(3), { ...touch, clientX: 35 });
      fireEvent.pointerMove(column(3), { ...touch, clientX: 38 }); // a finger is never quite still
      fireEvent.pointerUp(column(3), { ...touch, clientX: 38 });
      fireEvent.click(column(3));
    };
    tap();
    expect(pressed()).toEqual([named(3)]);
    tap();
    expect(pressed()).toEqual([]);
  });

  it("chooses nothing when the page takes the finger to scroll", () => {
    const { column, pressed } = open();
    fireEvent.pointerDown(column(0), { ...touch, clientX: 5 });
    fireEvent.pointerMove(column(0), { ...touch, clientX: 45 });
    fireEvent.pointerCancel(column(0), touch);
    expect(pressed()).toEqual([]);
  });

  it("is not a mouse, which points by hovering", () => {
    const { column, pressed } = open();
    fireEvent.pointerDown(column(0), { pointerType: "mouse", clientX: 5 });
    fireEvent.pointerMove(column(0), { pointerType: "mouse", clientX: 75 });
    fireEvent.pointerUp(column(0), { pointerType: "mouse", clientX: 75 });
    expect(pressed()).toEqual([]);
  });
});
