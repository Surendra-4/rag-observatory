import type { TextRange } from "@/components/ui/CodeBlock";
import type { SearchSteps } from "@/lib/api/steps";

/**
 * Where the kept passages stand in a message to the chat model. The server puts each behind its number, "[2] ", with
 * an empty line between them. The steps hold only the first characters of a long one: that ends where the next begins.
 */
export function passagesIn(message: string, { sent_on, passages }: SearchSteps): TextRange[] {
  const found: Array<TextRange & { whole: boolean }> = [];
  let from = 0;
  for (const { chunk_id, rank } of sent_on.passages) {
    const { text, chars } = passages[chunk_id];
    const number = `[${rank}] `;
    const at = message.indexOf(number + text, from);
    if (at < 0) continue;
    const start = at + number.length;
    const last = found.at(-1);
    if (last && !last.whole) last.end = at - 2;
    const whole = chars <= Array.from(text).length;
    found.push({ start, end: whole ? start + text.length : message.length, whole });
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
