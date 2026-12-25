import { describe, expect, it } from "vitest";
import { runsOf } from "@/components/findings/runs";
import type { Block } from "@/lib/findings/types";

const p = (text: string): Block => ({ type: "p", text });
const note = (title: string): Block => ({ type: "note", title, text: "" });
const chart: Block = { type: "sweep", of: "a", caption: "" };

/** Where everything goes, in short: "p1@1", "n1@1-3". */
const places = (blocks: Block[]) => runsOf(blocks).map((run) => ("drawn" in run ? run.drawn.type : [
  ...run.cells.map((cell) => ("notes" in cell ? `${cell.notes.map(({ title }) => title).join("+")}@${cell.row}-${cell.end}` : `${"text" in cell.block ? cell.block.text : cell.block.type}@${cell.row}`)), `of ${run.rows}`,
].join(" ")));

describe("the blocks of a section", () => {
  it("are text in runs, with each chart between them on its own", () => {
    expect(places([p("a"), p("b"), chart, chart, p("c")])).toEqual(["a@1 b@2 of 2", "sweep", "sweep", "c@1 of 1"]);
  });

  it("have a note beside the text before it, down to the end of the run", () => {
    expect(places([p("a"), p("b"), note("n"), p("c")])).toEqual(["a@1 b@2 n@2-5 c@3 of 3"]);
  });

  it("have two notes on one text under each other, and a later one below the first", () => {
    expect(places([p("a"), note("n"), note("m"), p("b"), p("c"), note("o")])).toEqual(["a@1 n+m@1-3 b@2 c@3 o@3-5 of 3"]);
  });

  it("have a note that comes first beside the text after it, and one alone beside nothing", () => {
    expect(places([note("n"), p("a")])).toEqual(["n@1-3 a@1 of 1"]);
    expect(places([note("n"), p("a"), note("m")])).toEqual(["n@1-2 a@1 m@2-3 of 1"]);
    expect(places([chart, note("n"), chart])).toEqual(["sweep", "n@1-2 of 0", "sweep"]);
  });
});
