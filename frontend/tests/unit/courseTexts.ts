/** Reads the texts of a chapter as an author wrote them, for the tests that hold them to something. */

import { saidLast, type Block, type Chapter } from "@/lib/learn/course";

/** Every text of a block that a reader takes in at once: a number and the source it is from stand in the same one. */
export function textsIn(block: Block): string[] {
  switch (block.type) {
    case "p": case "note": case "example": return [block.text];
    case "list": return [...block.items];
    case "ways": return block.ways.flatMap(({ text, costs }) => [text, costs ?? ""]);
    // A row of words is read as one: its name leads to the page that the rest of it is from.
    case "table": return [block.caption ?? "", ...(block.of === "words" ? block.rows.map((row) => row.join(" · ")) : [])];
    case "figure": return [block.caption];
    case "sum": return saidLast(block);
    case "step": case "kinds": return [];
  }
}
export const blocksOf = ({ sections }: Chapter): Block[] => sections.flatMap(({ blocks }) => [...blocks]);
export const textsOf = (chapter: Chapter): string[] => [
  chapter.line, chapter.able, ...blocksOf(chapter).flatMap(textsIn), ...chapter.leavesOut, chapter.build ?? "", chapter.evaluate ?? "", chapter.measured.not, "text" in chapter.tryIt ? chapter.tryIt.text : "",
].filter(Boolean);
