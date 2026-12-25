import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Numbers } from "@/components/indexes/lab/measure/Numbers";
import type { Run } from "@/components/indexes/lab/measure/results";
import type { IndexKind } from "@/lib/lab/types";
import { benchmarkOf, indexOf } from "../madeUp";

const run = (kind: IndexKind, recall: number, median: number | null): Run => {
  const index = indexOf(kind);
  return { id: kind, index, name: index.name, benchmark: median === null ? null : benchmarkOf({ recall, median }) };
};
const rows = () => screen.getAllByRole("row").slice(1);
const names = () => rows().map((row) => row.querySelector("bdi")!.textContent);
/** What stands in one column, from the top. */
const column = (at: number) => rows().map((row) => row.querySelectorAll("td")[at].textContent);
const sortBy = (name: RegExp) => fireEvent.click(within(screen.getByRole("table")).getByRole("button", { name }));
const SAME = "about the same";

describe("the table of a benchmark", () => {
  it("ranks no index before the exact scan, or another one, by less than a measurement can tell", () => {
    render(<Numbers runs={[run("ivf", 0.88, 0.031), run("hnsw", 1, 0.071), run("pq", 0.95, 0.062), run("flat", 1, 0.05)]} />);
    // The one that finds the most comes first, whatever its time.
    expect(names()).toEqual(["Graph, 16 links", "Exact scan", "Compressed, 48 parts", "Clusters, 32 cells"]);
    expect(column(2)).toEqual(["0.071 ms", `0.05 ms${SAME}`, `0.062 ms${SAME}`, `0.031 ms${SAME}`]);
    // No bars of four lengths either: only the first of those that are about the same has one.
    expect(rows().map((row) => row.querySelectorAll("td:nth-child(3) [aria-hidden]").length)).toEqual([1, 0, 0, 0]);
    expect(screen.getByText("Best trade").closest("tr")).toHaveTextContent("Exact scan");
  });

  it("ranks those that are clearly faster, and says of the others that they are about the same", () => {
    render(<Numbers runs={[run("ivf", 0.97, 0.05), run("hnsw", 0.99, 0.09), run("pq", 0.9, 0.35), run("ivfpq", 0.9, 0.9), run("flat", 1, 0.4)]} />);
    expect(names()).toEqual(["Graph, 16 links", "Clusters, 32 cells", "Exact scan", "Compressed, 48 parts", "Clusters + compressed, 32 cells"]);
    expect(column(2)).toEqual(["0.09 ms", `0.05 ms${SAME}`, "0.4 ms", `0.35 ms${SAME}`, "0.9 ms"]);
    expect(screen.getByText("Best trade").closest("tr")).toHaveTextContent("Graph, 16 links");
  });

  it("begins on a phone with the columns that fit, and brings the rest with a press", () => {
    render(<Numbers runs={[run("ivf", 0.97, 0.05), run("flat", 1, 0.4)]} />);
    const onAPhone = () => screen.getAllByRole("columnheader").filter((heading) => !heading.matches(".max-sm\\:hidden")).map((heading) => heading.textContent);
    const cells = () => rows().map((row) => [...row.querySelectorAll("td")].filter((cell) => !cell.matches(".max-sm\\:hidden")).length);
    expect(onAPhone()).toEqual(["Index", "Recall", "Time per question", "Compared"]);
    expect(cells()).toEqual([4, 4]);
    fireEvent.click(screen.getByRole("button", { name: "Show 4 more columns" }));
    expect(onAPhone()).toHaveLength(8);
    expect(cells()).toEqual([8, 8]);
    fireEvent.click(screen.getByRole("button", { name: "Fewer columns" }));
    expect(onAPhone()).toHaveLength(4);
  });

  it("does the same in every column that is about time, and leaves out what was not measured", () => {
    render(<Numbers runs={[run("ivf", 0.97, 0.05), run("hnsw", 0.99, 0.09), run("pq", 0.9, null), run("flat", 1, 0.4)]} />);
    sortBy(/^Questions per second/); // the most first
    expect(names()).toEqual(["Graph, 16 links", "Clusters, 32 cells", "Exact scan", "Compressed, 48 parts"]);
    expect(column(5)).toEqual(["11,111", `20,000${SAME}`, "2,500", ""]);
    sortBy(/^Recall/);
    expect(names()).toEqual(["Exact scan", "Graph, 16 links", "Clusters, 32 cells", "Compressed, 48 parts"]);
    expect(rows().some((row) => row.textContent!.includes(SAME))).toBe(false);
  });
});
