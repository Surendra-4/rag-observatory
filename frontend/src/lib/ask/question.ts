import { formatNumber } from "@/lib/utils/format";

/** The most characters a question may have. The server refuses a longer one: QUESTION_CHARS in src/api/schemas.py. */
export const QUESTION_CHARS = 2000;
/**
 * The same for the title of a pasted text. The server takes 10,000 bytes of all that is said about a text (METADATA_BYTES
 * in src/metadata.py), and a character has four at most.
 */
export const TITLE_CHARS = 2000;
/** With this much room left, a field begins to say how much is taken. */
const NEAR = 200;

const KINDS = {
  question: { most: QUESTION_CHARS, refusal: `A question can have at most ${formatNumber(QUESTION_CHARS)} characters. Shorten it to ask it.` },
  title: { most: TITLE_CHARS, refusal: `A title can have at most ${formatNumber(TITLE_CHARS)} characters. Shorten it to add the text.` },
} as const;

/** How long a text is as the server counts it: an emoji is one character, and what is blank around it is not sent. */
function lengthOf(text: string): number {
  let n = 0;
  for (const _ of text.trim()) n++;
  return n;
}

/** What a field says of the length of its text. `refusal`: why it is not sent. Both null while there is plenty of room. */
export function roomFor(kind: keyof typeof KINDS, text: string): { count: string | null; refusal: string | null } {
  const { most, refusal } = KINDS[kind];
  if (text.length <= most - NEAR) return { count: null, refusal: null };
  const n = lengthOf(text);
  return {
    count: n > most - NEAR ? `${formatNumber(n)} of ${formatNumber(most)} characters` : null,
    refusal: n > most ? refusal : null,
  };
}
