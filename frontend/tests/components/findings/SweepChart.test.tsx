import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SweepChart } from "@/components/findings/SweepChart";
import type { Look, Mark } from "@/components/findings/looks";
import { post as sample } from "../../setup/samplePost";
import type { Sweep } from "@/lib/findings/types";

const { one, five, apart } = sample.results.sweeps;
const LOOKS = (["flat", "ivf", "hnsw", "pq", "ivfpq"] satisfies Mark[]).map((mark): Look => ({ mark, color: "black" }));

const show = (sweep: Sweep) => render(<SweepChart sweep={sweep} looks={LOOKS} />);
const group = () => screen.getByRole("group", { name: /points of the chart/ });
const points = () => within(group()).getAllByRole("button");
const labels = (buttons: readonly HTMLElement[]) => buttons.map((button) => button.getAttribute("aria-label"));
const point = (name: string | RegExp) => screen.getByRole("button", { name });
const focus = (element: HTMLElement) => act(() => element.focus());
const press = (...keys: string[]) => keys.forEach((key) => fireEvent.keyDown(document.activeElement!, { key }));
const focused = () => document.activeElement?.getAttribute("aria-label");
/** The points that the Tab key stops at. */
const stops = () => labels(points().filter(({ tabIndex }) => tabIndex === 0));
/** The sentence under the chart. */
const said = () => screen.getByText(/%\.$/, { selector: "p > span" }).textContent;

describe("the chart of a sweep, for whoever cannot see it", () => {
  it("says what is measured, tells the course of each line, and has every point in words", () => {
    show(one);
    expect(screen.getByText("The answer is among the first 5 passages")).toBeInTheDocument();
    expect(screen.getByText("Merged (RRF), by passage size: 61.2% at 100 characters, 70.3% at 3,200 characters. Highest at 500 characters: 86.4%.")).toBeInTheDocument();
    expect(labels(points())).toEqual([
      "Passage size: 100 characters. Merged (RRF): 61.2%", "Passage size: 200 characters. Merged (RRF): 74.1%", "Passage size: 400 characters. Merged (RRF): 84.2%", "Passage size: 500 characters (by default). Merged (RRF): 86.4%",
      "Passage size: 800 characters. Merged (RRF): 85.8%", "Passage size: 1,600 characters. Merged (RRF): 79%", "Passage size: 3,200 characters. Merged (RRF): 70.3%",
    ]);
  });

  it("does not read the drawing out as well", () => {
    const { container } = show(five);
    const drawings = [...container.querySelectorAll("svg")];
    expect(drawings.length).toBeGreaterThan(0);
    for (const drawing of drawings) expect(drawing.closest("[aria-hidden=true]")).not.toBeNull();
  });
});

describe("the names of the lines", () => {
  /** Those over the chart, and whether they are there only while there is no room beside it. */
  const over = (container: HTMLElement) => {
    const list = container.querySelector("ul[aria-hidden=true]")!;
    return { names: [...list.children].map((item) => item.textContent), onlyWhereNarrow: list.className.includes("hidden") };
  };
  const beside = (container: HTMLElement) => container.querySelectorAll("div[aria-hidden=true] > p").length;

  it("stand over the chart where they would lie on each other at the ends of their lines", () => {
    const { container } = show(five);
    expect(over(container)).toEqual({ names: ["Word searchBM25", "Meaning searchvector search", "MergedRRF", "Merged, read againreranker", "Merged, rewordedmulti-query"], onlyWhereNarrow: false });
    expect(beside(container)).toBe(0);
  });

  it("stand beside it where each is level with its line, and over it only where there is no room", () => {
    const { container } = show(one);
    expect(over(container)).toEqual({ names: ["MergedRRF"], onlyWhereNarrow: true });
    expect(beside(container)).toBe(1);
  });
});

describe("the chart of a sweep, by keyboard", () => {
  it("is one stop for the Tab key, at the value the site starts with, and later where it was left", () => {
    show(five);
    expect(stops()).toEqual(["Passages fetched: 10 (by default). Word search (BM25): 83%"]);
    focus(point(/^Passages fetched: 10 .* Word search/));
    press("ArrowRight");
    expect(stops()).toEqual(["Passages fetched: 20. Word search (BM25): 90.1%"]);
  });

  it("goes along a line and from line to line with the arrow keys, and says where it is", () => {
    show(five);
    focus(point(/^Passages fetched: 10 .* Word search/));
    press("ArrowLeft");
    expect(focused()).toBe("Passages fetched: 5. Word search (BM25): 75.2%");
    press("ArrowUp");
    expect(focused()).toBe("Passages fetched: 5. Meaning search (vector search): 77.4%");
    // Under the lowest line there is nothing, and the focus stays.
    press("ArrowDown", "ArrowDown");
    expect(focused()).toBe("Passages fetched: 5. Word search (BM25): 75.2%");
    press("End");
    expect(focused()).toBe("Passages fetched: 20. Word search (BM25): 90.1%");
    press("Home");
    expect(focused()).toBe("Passages fetched: 1. Word search (BM25): 51%");
    expect(said()).toBe("Passages fetched: 1. Word search (BM25): 51%.");
  });

  it("finds the nearest point of the next line where the lines share no values", () => {
    show(apart);
    focus(point("Time per question: 12 ms. Exact scan (Flat): 100%"));
    press("ArrowDown");
    expect(focused()).toBe("Time per question: 0.71 ms. Graph (HNSW): 99.6%");
  });

  it("leaves other keys to the page", () => {
    show(one);
    focus(point(/: 500 characters/));
    expect(fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" })).toBe(false);
    expect(fireEvent.keyDown(document.activeElement!, { key: "PageDown" })).toBe(true);
  });
});

describe("the chart of a sweep, by pointer", () => {
  /** The plot, as 400 by 300 pixels at the corner of the window. */
  const plot = () => {
    const element = group();
    element.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
    return element;
  };

  it("says the point nearest to the pointer, and before that and after it the value the site starts with", () => {
    show(one);
    expect(said()).toBe("Passage size: 500 characters (by default). Merged (RRF): 86.4%.");
    fireEvent.pointerMove(plot(), { clientX: 395, clientY: 200 });
    expect(said()).toBe("Passage size: 3,200 characters. Merged (RRF): 70.3%.");
    fireEvent.pointerLeave(plot());
    expect(said()).toBe("Passage size: 500 characters (by default). Merged (RRF): 86.4%.");
  });

  it("keeps a point that was pressed, as a tap on a phone does, until it is pressed again", () => {
    show(one);
    fireEvent.click(plot(), { clientX: 2, clientY: 290 });
    expect(said()).toBe("Passage size: 100 characters. Merged (RRF): 61.2%.");
    expect(point(/: 100 characters/)).toHaveAttribute("aria-pressed", "true");
    // Enter on the point itself comes without a place on the screen.
    fireEvent.click(point(/3,200 characters/), { clientX: 0, clientY: 0 });
    expect(said()).toBe("Passage size: 3,200 characters. Merged (RRF): 70.3%.");
    fireEvent.click(point(/3,200 characters/), { clientX: 0, clientY: 0 });
    expect(said()).toBe("Passage size: 500 characters (by default). Merged (RRF): 86.4%.");
  });
});

describe("the table behind a chart", () => {
  const table = () => document.querySelector("details")!;
  const rows = () => [...table().querySelectorAll("tr")].map((row) => [...row.children].map((cell) => cell.textContent));
  const press = (words: string) => fireEvent.click(within(table()).getByText(words, { selector: "summary" }));

  it("is on the page from the start, closed, with the same numbers in line and the value the site starts with", () => {
    show(one);
    expect(table().open).toBe(false);
    expect(table().querySelector("caption")).toHaveTextContent(one.title);
    expect(rows().slice(0, 5)).toEqual([["Passage size, in characters", "Merged"], ["100", "61.2%"], ["200", "74.1%"], ["400", "84.2%"], ["by default500", "86.4%"]]);
    expect(rows()[6]).toEqual(["1,600", "79.0%"]);
  });

  it("takes the place of the chart at a press, and gives it back at the next", async () => {
    show(one);
    // The stylesheet leaves the chart out while the table before it is open.
    expect(table()).toHaveClass("peer");
    expect(table().nextElementSibling).toHaveClass("peer-open:hidden");
    expect(table().nextElementSibling).toContainElement(group());
    press("Show as a table");
    expect(table().open).toBe(true);
    await waitFor(() => press("Show as a chart"));
    expect(table().open).toBe(false);
    await waitFor(() => expect(table().querySelector("summary")).toHaveTextContent("Show as a table"));
  });

  it("has a row for each point where the lines share no values", () => {
    show(apart);
    expect(rows().slice(0, 3)).toEqual([["Line", "Time per question", apart.y.label], ["Exact scan", "12 ms", "100.0%"], ["Clusters", "0.31 ms", "62.0%"]]);
  });

  it("says where a line was not tried at a value", () => {
    show({ ...five, series: [five.series[0], { name: "Short", points: five.series[1].points.slice(1) }] });
    expect(rows()[1]).toEqual(["1", "51.0%", "–not tried"]);
  });
});
