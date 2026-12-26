import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { RankShift } from "@/components/charts/RankShift";
import { GAP, describeShift, shiftLines, shiftRows, summarizeShifts, type Ranking, type ShiftPassage } from "@/components/charts/shifts";

const passages: ShiftPassage[] = [
  { id: "a", title: "Handbook", detail: "passage 12" }, { id: "b", title: "Travel policy", detail: "passage 3" },
  { id: "c", title: "Handbook", detail: "passage 14" }, { id: "d", title: "Notes" },
];
const word = (order: Ranking["order"]): Ranking => ({ name: "Word search", term: "BM25", said: "in word search", order });
const meaning = (order: Ranking["order"]): Ranking => ({ name: "Meaning search", said: "in meaning search", order });
const merge = (order: Ranking["order"], kept?: number) => ({ name: "Merged", said: "after the merge", order, kept });

describe("the rows", () => {
  it("follow the outcome, and give each passage its place in every ranking", () => {
    const rows = shiftRows(passages, [word(["a", "b"]), meaning(["c", "a"])], merge(["a", "c", "b"]));
    expect(rows.map(({ passage, from, to }) => [passage.id, ...from, to])).toEqual([["a", 1, 2, 1], ["c", null, 1, 2], ["b", 2, null, 3]]);
  });

  it("mark what did not go on, and keep it", () => {
    const rows = shiftRows(passages, [word(["a", "b", "c"])], merge(["b", "a", "c"], 2));
    expect(rows.map(({ passage, dropped }) => [passage.id, dropped])).toEqual([["b", false], ["a", false], ["c", true]]);
  });

  it("put those the outcome does not name last, the best placed first", () => {
    const rows = shiftRows(passages, [word(["d", "a", "b"]), meaning(["c", "b"])], merge(["a"]));
    expect(rows.map(({ passage, to, dropped }) => [passage.id, to, dropped])).toEqual([["a", 1, false], ["d", null, true], ["c", null, true], ["b", null, true]]);
  });

  it("show a passage nobody described by its id, and count the holes in a ranking", () => {
    const [first] = shiftRows([], [word([null, null, "x9"])], merge(["x9"]));
    expect(first).toMatchObject({ passage: { id: "x9", title: "x9" }, from: [3], to: 1 });
  });
});

describe("the lines", () => {
  const rows = shiftRows(passages, [word(["c", "a", "b", "d"])], merge(["a", "b", "c", "d"], 2));

  it("lie with the best on top and the dropped at the bottom", () => {
    expect(shiftLines(rows, 0).map((line) => line.id)).toEqual(["d", "c", "b", "a"]);
  });

  it("run from the middle of a place to the middle of a row, past the gap over the dropped", () => {
    const lines = new Map(shiftLines(rows, 0).map((line) => [line.id, line]));
    expect(lines.get("a")).toMatchObject({ start: 1.5, end: 0.5 });
    expect(lines.get("c")).toMatchObject({ start: 0.5, end: 2.5 + GAP });
  });

  it("leave out a passage without a place", () => {
    const some = shiftRows(passages, [word(["a"]), meaning(["b"])], merge(["a", "b"]));
    expect(shiftLines(some, 0).map((line) => line.id)).toEqual(["a"]);
    expect(shiftLines(some, 1).map((line) => line.id)).toEqual(["b"]);
  });
});

describe("the sentences", () => {
  const say = (from: Ranking[], to: ReturnType<typeof merge>) => shiftRows(passages, from, to).map((row) => describeShift(row, from, to));

  it("give every place of a merged passage", () => {
    expect(say([word(["a", "b"]), meaning(["c", "a"])], merge(["a", "c", "b"], 2))).toEqual([
      "Handbook, passage 12: 1st in word search, 2nd in meaning search, 1st after the merge.",
      "Handbook, passage 14: no place in word search, 1st in meaning search, 2nd after the merge.",
      "Travel policy, passage 3: 2nd in word search, no place in meaning search, 3rd after the merge, left out.",
    ]);
  });

  it("say how far a passage rose or fell", () => {
    expect(say([word(["a", "b", "c", "d"])], merge(["c", "b", "d", "a"]))).toEqual([
      "Handbook, passage 14: 3rd in word search, 1st after the merge, up 2 places.",
      "Travel policy, passage 3: 2nd in word search, 2nd after the merge, the same place.",
      "Notes: 4th in word search, 3rd after the merge, up 1 place.",
      "Handbook, passage 12: 1st in word search, 4th after the merge, down 3 places.",
    ]);
  });

  it("sum up what the chart shows", () => {
    const sum = (from: Ranking[], to: ReturnType<typeof merge>) => summarizeShifts(shiftRows(passages, from, to), from, to);
    expect(sum([word(["a", "b"]), meaning(["c", "a"])], merge(["a", "c", "b"]))).toBe("1 of the 3 passages is in both lists.");
    expect(sum([word(["a", "b"]), meaning(["b", "a"])], merge(["a", "b"]))).toBe("Both lists have the same 2 passages.");
    expect(sum([word(["a"]), meaning(["b"])], merge(["a", "b"]))).toBe("No passage is in both lists.");
    expect(sum([word(["a", "b", "c"])], merge(["c", "a", "b"]))).toBe("Handbook, passage 14 rose the most, from 3rd to 1st.");
    expect(sum([word(["a", "b"])], merge(["a", "b"]))).toBe("Every passage kept its place.");
  });
});

/** The sentence under the chart. Every button has its own as its name, which is not on show. */
const UNDER = { ignore: ".sr-only" };

describe("RankShift", () => {
  const from = [word(["a", "b"]), meaning(["c", "a"])] as const;

  it("is a named figure with a button for every passage, the dropped too", () => {
    render(<RankShift label="How the searches were merged" passages={passages} from={from} to={merge(["a", "c", "b"], 2)} />);
    const figure = screen.getByRole("figure", { name: "How the searches were merged" });
    expect(within(figure).getAllByRole("button").map((button) => button.querySelector(".sr-only")!.textContent)).toEqual([
      "Handbook, passage 12: 1st in word search, 2nd in meaning search, 1st after the merge.",
      "Handbook, passage 14: no place in word search, 1st in meaning search, 2nd after the merge.",
      "Travel policy, passage 3: 2nd in word search, no place in meaning search, 3rd after the merge, left out.",
    ]);
    expect(figure.textContent).toContain("1 of the 3 passages is in both lists.");
  });

  it("keeps the room of its longest sentence under it, so that nothing below moves while someone points", () => {
    render(<RankShift label="Merge" passages={passages} from={from} to={merge(["a", "c", "b"])} />);
    const sentence = screen.getByText(/^Handbook, passage 12: 1st in word search/, UNDER).parentElement;
    expect(sentence).toHaveAttribute("data-longest", "Travel policy, passage 3: 2nd in word search, no place in meaning search, 3rd after the merge.");
    expect(sentence).toHaveClass("max-w-[50ch]", "after:invisible", "after:content-[attr(data-longest)]");
  });

  it("reports which passage was pressed, and that it was let go", () => {
    const onSelect = vi.fn();
    render(<RankShift label="Merge" passages={passages} from={from} to={merge(["a", "c", "b"])} onSelect={onSelect} />);
    const button = screen.getByRole("button", { name: /^Travel policy/ });
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(onSelect.mock.calls).toEqual([["b"], [null]]);
  });

  it("leaves the choice to a page that holds it", () => {
    const { rerender } = render(<RankShift label="Merge" passages={passages} from={from} to={merge(["a", "c", "b"])} selected={null} />);
    fireEvent.click(screen.getByRole("button", { name: /^Notes|^Travel/ }));
    expect(screen.queryByRole("button", { pressed: true })).toBeNull();
    rerender(<RankShift label="Merge" passages={passages} from={from} to={merge(["a", "c", "b"])} selected="c" />);
    expect(screen.getByRole("button", { pressed: true })).toHaveAccessibleName(/^Handbook, passage 14/);
  });

  it("puts a passage in words and its line over the others while the focus or a pointer is on it", () => {
    const { container } = render(<RankShift label="Merge" passages={passages} from={from} to={merge(["a", "c", "b"])} />);
    const last = () => [...container.querySelectorAll("svg[preserveAspectRatio]")].map((svg) => svg.lastElementChild?.getAttribute("d"));
    const before = last();
    expect(screen.getByText(/^Handbook, passage 12: 1st in word search/, UNDER)).toBeTruthy();
    fireEvent.focus(screen.getByRole("button", { name: /^Travel policy/ }));
    expect(screen.getByText("Travel policy, passage 3: 2nd in word search, no place in meaning search, 3rd after the merge.", UNDER)).toBeTruthy();
    expect(last()[0]).not.toBe(before[0]);
    fireEvent.blur(screen.getByRole("button", { name: /^Travel policy/ }));
    expect(screen.queryByText(/^Travel policy, passage 3: 2nd in word search/, UNDER)).toBeNull();
    fireEvent.pointerOver(container.querySelector('[aria-hidden="true"] [data-item="b"]')!);
    expect(screen.getByText(/^Travel policy, passage 3: 2nd in word search/, UNDER)).toBeTruthy();
  });

  /** The figures beside each passage, for a chart too narrow for lines: its places, and which way it went from there. */
  const figures = (container: HTMLElement) => [...container.querySelectorAll("li:not([aria-hidden])")].map((row) => (
    [...row.querySelectorAll("[data-place]")].map((figure) => {
      const mark = figure.querySelector("svg");
      return [figure.textContent, ...(mark ? [mark.classList.contains("rotate-180") ? "fell" : "rose"] : [])].join(" ");
    })
  ));

  it("has the places of every passage beside it in figures too, with whether it rose or fell", () => {
    const { container } = render(<RankShift label="Merge" passages={passages} from={from} to={merge(["a", "c", "b"], 2)} />);
    expect(figures(container)).toEqual([["1", "2 rose"], ["none", "1 fell"], ["2 fell", "none"]]);
  });

  it("with one ranking says beside the name how far it went, and not again beside its place", () => {
    const { container } = render(<RankShift label="Read again" passages={passages} from={[word(["a", "b", "c"])]} to={merge(["c", "a", "b"])} />);
    expect(figures(container)).toEqual([["3"], ["1"], ["2"]]);
    const seen = (button: HTMLElement) => [...button.querySelectorAll(':scope > [aria-hidden="true"]')].map(({ textContent }) => textContent).join("");
    expect(screen.getAllByRole("button").map(seen)).toEqual(["1Handbookpassage 142", "2Handbookpassage 121", "3Travel policypassage 31"]);
  });

  it("says so when there is nothing to rank", () => {
    render(<RankShift label="Merge" passages={[]} from={[word([])]} to={merge([])} />);
    expect(screen.getByText("No passages to show.")).toBeTruthy();
    expect(screen.queryByRole("figure")).toBeNull();
  });
});
