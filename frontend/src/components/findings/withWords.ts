import type { Block, Post } from "@/lib/findings/types";
import { firstWords } from "@/components/learn/words";

/** The post with the first place of each new word marked as a term, in the order it is read: its answer, then its parts. */
export function withWords(post: Post): Post {
  const mark = firstWords((words, id) => `[${words}](${id})`);
  const inBlock = (block: Block): Block => {
    switch (block.type) {
      case "p":
      case "note":
      case "try": return { ...block, text: mark(block.text) };
      case "list": return { ...block, items: block.items.map(mark) };
      case "table": return block.caption ? { ...block, caption: mark(block.caption) } : block;
      default: return { ...block, caption: mark(block.caption) };
    }
  };
  const answer = mark(post.answer);
  return { ...post, answer, sections: post.sections.map((section) => ({ ...section, blocks: section.blocks.map(inBlock) })) };
}
