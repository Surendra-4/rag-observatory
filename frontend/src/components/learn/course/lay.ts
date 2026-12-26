import type { Block } from "@/lib/learn/course";

export type Note = Extract<Block, { type: "note" }>;
/** A table of words with several columns. */
export type WordTable = Extract<Block, { type: "table" }> & { of: "words" };
/** What takes the whole width of the page: it has a margin of its own, is a picture, or needs the room. */
export type Wide = Extract<Block, { type: "step" | "figure" | "kinds" }> | WordTable;
export type Told = Exclude<Block, Note | Extract<Wide, { type: "step" | "figure" | "kinds" }>>;

/** A block of the text column in its row, or the notes beside it, which go down to `end`. */
export type Cell = { block: Told; row: number } | { notes: Note[]; row: number; end: number };
export type Run = { wide: Wide } | { cells: readonly Cell[]; rows: number };

const isWide = (block: Block): block is Wide => block.type === "step" || block.type === "figure" || block.type === "kinds" || (block.type === "table" && block.of === "words" && block.head.length > 3);

/** A section as what is set across the page and, between that, runs of text with the notes beside the blocks they follow. */
export function runsOf(blocks: readonly Block[]): Run[] {
  const runs: ({ wide: Wide } | { cells: Cell[]; rows: number })[] = [];
  for (const block of blocks) {
    if (isWide(block)) {
      runs.push({ wide: block });
      continue;
    }
    let run = runs.at(-1);
    if (!run || "wide" in run) runs.push(run = { cells: [], rows: 0 });
    const last = run.cells.at(-1);
    if (block.type !== "note") run.cells.push({ block, row: ++run.rows });
    else if (last && "notes" in last) last.notes.push(block);
    else {
      const row = Math.max(run.rows, 1);
      const above = run.cells.findLast((cell) => "notes" in cell);
      if (above && "notes" in above) above.end = row;
      run.cells.push({ notes: [block], row, end: -1 });
    }
  }
  return runs;
}
