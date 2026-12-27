import type { TextRange } from "@/components/ui/CodeBlock";
import type { Message, SearchSteps } from "@/lib/api/steps";

/** The parts of a prompt by what is in them, with the usual word for such a message beside it. */
export const PARTS: Record<Message["role"], string> = {
  system: "The rules (system message)",
  user: "The passages and the question (user message)",
  assistant: "An earlier answer (assistant message)",
};

/** From where to where the passages stand in a message: between two lines with the mark that its first line begins with. No text in between holds that mark. */
function blockIn(message: string): (TextRange & { mark: string }) | null {
  const mark = /^=== (\w+) [a-z ]+ begin ===\n/.exec(message)?.[1];
  const begin = `=== ${mark} passages begin ===\n`;
  const at = mark ? message.indexOf(begin) : -1;
  if (!mark || at < 0) return null;
  const end = message.indexOf(`\n=== ${mark} passages end ===`, at);
  return { mark, start: at + begin.length, end: end < 0 ? message.length : end }; // a very long message comes without its end
}

/**
 * Where the kept passages stand in a message to the chat model. The server (`src/prompting.py`) puts each behind its
 * number, "[2] ", with an empty line between them. The steps hold only the first characters of a long one: that ends
 * where the next begins, or where they all end. Where a file has numbers at the start of its lines, a line with the mark
 * stands in front of each passage, and belongs to none.
 */
export function passagesIn(message: string, { sent_on, passages }: SearchSteps): TextRange[] {
  const block = blockIn(message);
  if (!block) return [];
  const found: Array<TextRange & { whole: boolean }> = [];
  let from = block.start;
  for (const { chunk_id, rank } of sent_on.passages) {
    const { text, chars } = passages[chunk_id];
    const number = `[${rank}] `;
    const at = message.indexOf(number + text, from);
    if (at < 0 || at >= block.end) continue;
    const start = at + number.length;
    const last = found.at(-1);
    const line = `=== ${block.mark} passage ${rank} ===\n`;
    if (last && !last.whole) last.end = (message.startsWith(line, at - line.length) ? at - line.length : at) - 2;
    const whole = chars <= Array.from(text).length;
    found.push({ start, end: whole ? start + text.length : block.end, whole });
    from = start + text.length;
  }
  return found.map(({ start, end }) => ({ start, end }));
}

/** What was sent along with the messages, one setting after the other. Some providers want a few of them in a group. */
export function settingsIn(settings: Record<string, unknown>): Array<[name: string, value: unknown]> {
  return Object.entries(settings).flatMap(([name, value]): Array<[string, unknown]> => (
    value && typeof value === "object" && !Array.isArray(value) ? settingsIn(value as Record<string, unknown>) : [[name, value]]
  ));
}

/** Whether a setting is the most tokens the answer may have. Each provider has its own name for it. */
export const isLimit = (name: string) => /^(max\w*tokens|num_predict)$/i.test(name);

/** The most tokens the answer could have, from what was sent along. */
export function roomIn(settings: Record<string, unknown>): number | null {
  for (const [name, value] of settingsIn(settings)) if (isLimit(name) && typeof value === "number") return value;
  return null;
}
