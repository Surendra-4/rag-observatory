import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { OneRow } from "@/components/ui/OneRow";

afterEach(() => vi.restoreAllMocks());

/** Six filters of 100px in a row with room for three and a half. */
const [ROOM, WIDTH] = [350, 100];
const KINDS = ["All", "Text", "Notes", "PDF", "Word", "CSV"];

function draw(chosen: string) {
  const row = () => screen.getByRole("group", { name: "Type of file" });
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(KINDS.length * WIDTH);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(ROOM);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const at = KINDS.indexOf(this.textContent ?? "");
    const left = at < 0 ? 0 : at * WIDTH - row().scrollLeft;
    return { left, right: left + (at < 0 ? ROOM : WIDTH) } as DOMRect;
  });
  HTMLElement.prototype.scrollBy = function (this: HTMLElement, to?: ScrollToOptions | number) {
    this.scrollLeft = Math.min(KINDS.length * WIDTH - ROOM, Math.max(0, this.scrollLeft + ((to as ScrollToOptions).left ?? 0)));
    fireEvent.scroll(this);
  } as typeof HTMLElement.prototype.scrollBy;
  const shown = (on: string) => <OneRow chosen={on} role="group" aria-label="Type of file">{KINDS.map((k) => <button key={k} type="button" aria-pressed={k === on}>{k}</button>)}</OneRow>;
  const { rerender } = render(shown(chosen));
  return { row, choose: (next: string) => rerender(shown(next)) };
}

describe("a row of filters with no room for all", () => {
  it("says on which side there is more", () => {
    const { row } = draw("All");
    expect(row().dataset.more).toBe("after");
    row().scrollLeft = 120;
    fireEvent.scroll(row());
    expect(row().dataset.more).toBe("before after");
    row().scrollLeft = 250;
    fireEvent.scroll(row());
    expect(row().dataset.more).toBe("before");
  });

  it("has the chosen one in sight from the start, and after each choice", () => {
    const { row, choose } = draw("CSV");
    expect(row().scrollLeft).toBe(250); // the end of the row
    choose("Text");
    expect(row().scrollLeft).toBe(60); // clear of the part that fades out
    choose("Notes");
    expect(row().scrollLeft).toBe(60); // in sight already
  });
});

it("says nothing where all of them fit", () => {
  render(<OneRow chosen="All" role="group" aria-label="Type of file"><button type="button" aria-pressed>All</button></OneRow>);
  expect(screen.getByRole("group")).not.toHaveAttribute("data-more");
});
