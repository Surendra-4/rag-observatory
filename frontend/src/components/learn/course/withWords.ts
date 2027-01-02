import type { Block, Chapter } from "@/lib/learn/course";
import { STEPS } from "@/lib/learn/steps";
import { firstWords } from "../words";

/** The chapter with the first place of each new word marked, in the order it is read, so that `Say` lets it explain itself. */
export function withWords(chapter: Chapter): Chapter {
  const mark = firstWords((words, id) => `[${words}](help:${id})`);
  const inBlock = (block: Block): Block => {
    switch (block.type) {
      case "p":
      case "note":
      case "example": return { ...block, text: mark(block.text) };
      case "list": return { ...block, items: block.items.map(mark) };
      case "ways": return { ...block, ways: block.ways.map((way) => ({ ...way, text: mark(way.text), ...(way.costs && { costs: mark(way.costs) }) })) };
      // A table of numbers is printed from its quotes, and has no words to mark but its caption.
      case "table": return { ...block, ...(block.of === "words" && { rows: block.rows.map((row) => row.map(mark)) }), ...(block.caption && { caption: mark(block.caption) }) };
      case "figure": return { ...block, caption: mark(block.caption) };
      case "sum": return { ...block, ...(block.costs && { costs: mark(block.costs) }), ...(block.without && { without: mark(block.without) }), ...(block.here && { here: mark(block.here) }) };
      // `StepHere` lets the words of its first line explain themselves: after it they count as met.
      case "step": mark(STEPS[block.id].what); return block;
      default: return block;
    }
  };
  const line = mark(chapter.line);
  const able = mark(chapter.able);
  return { ...chapter, line, able, sections: chapter.sections.map((section) => ({ ...section, blocks: section.blocks.map(inBlock) })) };
}
