import * as React from "react";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CompareBars, bestFirst, type Compared } from "@/components/charts/CompareBars";
import { IndexTag } from "@/components/charts/IndexTag";
import { VectorStrip, describeVector } from "@/components/charts/VectorStrip";
import type { IndexKind } from "@/lib/lab/types";

const row = (kind: IndexKind, value: number, name: string = kind): Compared => ({ id: name, kind, name, value });
const TIMES = [row("flat", 0.4, "Exact scan"), row("pq", 0.8, "Compressed"), row("hnsw", 0.1, "Graph"), row("ivf", 0.2, "Clusters")];

describe("CompareBars", () => {
  const texts = () => screen.getAllByRole("listitem").map((item) => item.textContent);
  /** The x of the dashed line through the bars. */
  const lines = (container: HTMLElement) => [...container.querySelectorAll("line")].map((line) => line.getAttribute("x1"));

  it("puts the best first: the least time or size, the most recall", () => {
    expect(bestFirst(TIMES, "time").map((r) => r.name)).toEqual(["Graph", "Clusters", "Exact scan", "Compressed"]);
    expect(bestFirst(TIMES, "size").map((r) => r.name)).toEqual(["Graph", "Clusters", "Exact scan", "Compressed"]);
    expect(bestFirst(TIMES, "share").map((r) => r.name)).toEqual(["Compressed", "Exact scan", "Clusters", "Graph"]);
  });

  it("keeps equal ones in the order they came in", () => {
    expect(bestFirst([row("pq", 1, "x"), row("ivf", 1, "y"), row("flat", 1, "z")], "time").map((r) => r.name)).toEqual(["x", "y", "z"]);
  });

  it("is a named figure whose list reads as names and numbers", () => {
    render(<CompareBars label="Time per question" measure="time" rows={TIMES} />);
    expect(within(screen.getByRole("figure", { name: "Time per question" })).getAllByRole("listitem")).toHaveLength(4);
    expect(texts()).toEqual(["Graph0.1 ms", "Clusters0.2 ms", "Exact scan0.4 ms", "Compressed0.8 ms"]);
  });

  it("compares plain counts, where fewer is better, and how many in a second, where more is", () => {
    const compared = [row("flat", 2000, "Exact scan"), row("hnsw", 311.6, "Graph"), row("ivf", 24.6, "Clusters")];
    const { unmount } = render(<CompareBars label="Compared" measure="count" rows={compared} />);
    expect(texts()).toEqual(["Clusters25", "Graph312", "Exact scan2,000"]);
    unmount();
    const { container } = render(<CompareBars label="Questions per second" measure="rate" rows={[row("flat", 4000.4, "Exact scan"), row("hnsw", 16_001.6, "Graph")]} />);
    expect(texts()).toEqual(["Graph16,002", "Exact scan4,000"]);
    expect(lines(container)).toEqual(["25%", "25%"]);
  });

  it("draws a line at the exact scan through every row", () => {
    const { container } = render(<CompareBars label="Time per question" measure="time" rows={TIMES} />);
    expect(lines(container)).toEqual(["50%", "50%", "50%", "50%"]);
  });

  it("has no line where the exact scan is zero, missing or alone", () => {
    for (const rows of [[row("flat", 0), row("ivf", 5)], [row("ivf", 5), row("pq", 6)], [row("flat", 5)]]) {
      expect(lines(render(<CompareBars label="Size" measure="size" rows={rows} />).container)).toEqual([]);
    }
  });

  it("measures a share against the whole, not against the best", () => {
    const { container } = render(<CompareBars label="Recall" measure="share" rows={[row("flat", 0.5), row("ivf", 0.25)]} />);
    expect(lines(container)).toEqual(["50%", "50%"]);
  });

  it("says so when there is nothing to compare", () => {
    render(<CompareBars label="Size" measure="size" rows={[]} />);
    expect(screen.getByText("Nothing to compare yet.")).toBeTruthy();
  });
});

describe("IndexTag", () => {
  it("shows the plain name with the usual term, a person's own name, or no term", () => {
    const said = (ui: React.ReactElement) => render(ui).container.textContent;
    expect(said(<IndexTag kind="hnsw" />)).toBe("GraphHNSW");
    expect(said(<IndexTag kind="hnsw" name="Graph, 16 links" />)).toBe("Graph, 16 linksHNSW");
    expect(said(<IndexTag kind="ivf" term={null} />)).toBe("Clusters");
  });
});

describe("VectorStrip", () => {
  /** The top of every bar, from −1 at the highest to 1 at the lowest. */
  const bars = (container: HTMLElement) => [...container.querySelectorAll("path")].filter((_, i) => i % 2).flatMap((path) => [...path.getAttribute("d")!.matchAll(/V(-?[\d.]+)/g)].map(([, top]) => Number(top)));

  it("draws a bar for each number, up for more than zero and down for less, the furthest at full height", () => {
    expect(bars(render(<VectorStrip label="A vector" values={[0.5, -1, 0.25, 0]} />).container)).toEqual([-0.5, 1, -0.25, 0]);
  });

  it("draws every number of a long vector, on as many lines as it takes", () => {
    const { container } = render(<VectorStrip label="A vector" values={Float32Array.from({ length: 1536 }, (_, i) => Math.sin(i))} />);
    expect(container.querySelectorAll("svg")).toHaveLength(3);
    expect(bars(container)).toHaveLength(1536);
  });

  it("says in words how many numbers there are and what they are like", () => {
    expect(describeVector([0.0312, -0.142, 0.088, 0.167, 0.007, 0.1])).toBe("6 numbers, from −0.142 to 0.167. The first five: 0.031, −0.142, 0.088, 0.167, 0.007.");
    expect(describeVector([0.8, -0.6])).toBe("2 numbers: 0.800, −0.600.");
    expect(describeVector([0.4])).toBe("1 number, 0.400.");
    expect(describeVector(new Float32Array(384))).toBe("384 numbers, all 0.000.");
  });

  it("is a named figure, and holds with nothing in it", () => {
    render(<VectorStrip label="The vector of passage 12" values={new Float32Array(384)} />);
    expect(screen.getByRole("figure", { name: "The vector of passage 12" })).toBeTruthy();
    render(<VectorStrip label="None" values={[]} />);
    expect(screen.getByText("No numbers to show.")).toBeTruthy();
  });
});
