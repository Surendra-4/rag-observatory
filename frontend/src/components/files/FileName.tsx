import { fileTitle } from "./kinds";

/** Hebrew, Arabic and the scripts beside them. */
const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;

/** A word with a hyphen or a dash inside, where a line could break. */
const HYPHENATED = /(\S+\p{Pd}\S+)/u;

/**
 * A file's name as people say it. "verne-moon-novel" stays in one piece: a line breaks between words, and at a hyphen
 * only when the word alone is wider than the line. `oneLine`: for a line that never breaks and ends in "…" where the name is
 * too long. There it is plain text, because a browser cuts a box short without the "…".
 */
export function FileName({ name, oneLine, className }: { name: string | null | undefined; oneLine?: boolean; className?: string }) {
  const title = fileTitle(name);
  // A box has no direction of its own, so in a name that mixes two scripts boxes would put the words in the wrong order.
  const parts = oneLine || RIGHT_TO_LEFT.test(title) ? [title] : title.split(HYPHENATED);
  return <bdi dir="auto" className={className}>{parts.map((part, i) => (i % 2 ? <span key={i} className="inline-block max-w-full">{part}</span> : part))}</bdi>;
}
