import type { Block } from "@/lib/findings/types";

export type Drawn = Extract<Block, { type: "sweep" | "bars" | "sets" | "table" }>;
export type Said = Exclude<Block, Drawn>;

/** A piece of text and its place in the two columns of a run: the text down the first, the notes in the second. */
export type Cell =
  | { block: Exclude<Said, { type: "note" }>; row: number }
  /** Notes that follow each other stand under each other, beside the text before them and as far down as `end`. */
  | { notes: Extract<Said, { type: "note" }>[]; row: number; end: number };

/** What comes between two charts, or a chart itself, which takes the whole width. */
type Run = { drawn: Drawn } | { cells: Cell[]; rows: number };

const isDrawn = (block: Block): block is Drawn => block.type === "sweep" || block.type === "bars" || block.type === "sets" || block.type === "table";

export function runsOf(blocks: readonly Block[]): Run[] {
  const runs: ({ drawn: Drawn } | { said: Said[] })[] = [];
  for (const block of blocks) {
    const last = runs.at(-1);
    if (isDrawn(block)) runs.push({ drawn: block });
    else if (last && "said" in last) last.said.push(block);
    else runs.push({ said: [block] });
  }
  return runs.map((run) => ("said" in run ? placed(run.said) : run));
}

/**
 * The last row, after `rows` rows of text, holds nothing. A note that is longer than the text beside it reaches into it,
 * and so never pulls that text apart.
 */
function placed(said: readonly Said[]): Run {
  const cells: Cell[] = [];
  const rows = said.filter(({ type }) => type !== "note").length;
  let row = 0;
  for (const block of said) {
    const last = cells.at(-1);
    if (block.type !== "note") cells.push({ block, row: ++row });
    else if (last && "notes" in last) last.notes.push(block);
    else {
      const above = cells.findLast((cell) => "notes" in cell);
      const start = Math.max(row, 1, above ? above.row + 1 : 0);
      if (above && "notes" in above) above.end = start;
      cells.push({ notes: [block], row: start, end: rows + 2 });
    }
  }
  return { cells, rows };
}
