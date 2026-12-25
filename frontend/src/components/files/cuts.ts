/**
 * What neighbouring passages repeat of each other. The server puts the end of a passage at the start of the
 * next one and trims white space at both ends of each, and it does not say how much was repeated.
 */

import type { ChunkPreview, DocumentInNumbers, DocumentPassage } from "@/lib/api/study";
import { formatNumber, plural } from "@/lib/utils/format";
import { readingOf } from "./origin";

/** "212 to 498 characters", or "212 characters" when they are all as long. */
export const between = (least: number, most: number): string =>
  least === most ? plural(least, "character") : `${formatNumber(least)} to ${plural(most, "character")}`;

/** How much of a passage came. The server sends no more than the beginning of a very long one, and counts an emoji as one character. */
const sentOf = ({ text }: DocumentPassage): number => [...text].length;

/** How long a passage is, and how much of it is here where that is not all: "the first 20,000 of 45,000 characters". */
export function lengthOf(passage: DocumentPassage): string {
  const [here, all] = [sentOf(passage), plural(passage.chars, "character")];
  return here < passage.chars ? `the first ${formatNumber(here)} of ${all}` : all;
}

/** The longest start of `text`, up to `most` characters, that `before` ends with. */
function repeated(before: string, text: string, most: number): number {
  for (let n = Math.min(most, before.length, text.length); n > 0; n--) {
    if (before.endsWith(text.slice(0, n))) return n;
  }
  return 0;
}

/** Fewer characters than this can be the same by chance. */
const ENOUGH = 8;

/**
 * How many characters at the start of a stored passage repeat the end of the one `before` it. `overlap` is what the
 * server uses now. The file may have been cut with another one, so a start that is not found within it is
 * looked for at any length. With a small overlap half of it is enough: it begins with a whole word, which makes it shorter.
 */
export function carriedOver(passage: DocumentPassage, before: DocumentPassage | undefined, overlap: number): number {
  // Every page is cut on its own, and of a passage that did not come whole the end is not known.
  if (!before || before.page_number !== passage.page_number || sentOf(before) < before.chars) return 0;
  const enough = Math.min(ENOUGH, Math.ceil(overlap / 2) || ENOUGH, before.text.length);
  return [overlap, Infinity].map((most) => repeated(before.text, passage.text, most)).find((n) => n >= enough) ?? 0;
}

/** The first passages of a file put together again. */
export interface Beginning {
  text: string;
  /** How many of them there are. */
  passages: number;
  /** They come from more than one page. */
  acrossPages: boolean;
}

/** The text of the first passages as one, nothing twice: whole passages, until there are `enough` characters. */
export function beginningOf(passages: readonly DocumentPassage[], overlap: number, enough = 3000): Beginning {
  let text = "";
  let i = 0;
  for (; i < passages.length && text.length < enough; i++) {
    const [passage, before] = [passages[i], passages[i - 1]];
    const carried = carriedOver(passage, before, overlap);
    const joint = !before || carried ? "" : before.page_number === passage.page_number ? " " : "\n\n";
    text += joint + passage.text.slice(carried);
  }
  return { text, passages: i, acrossPages: i > 0 && passages[i - 1].page_number !== passages[0].page_number };
}

/**
 * Why cutting the `beginning` of a file with the sizes in use now gives other numbers than the file has, in one
 * sentence. Null where they are the same, and for a trial of other sizes, which gives others anyway.
 */
export function whyOther(doc: DocumentInNumbers, beginning: Beginning, { chunk_size, overlap, passages }: ChunkPreview): string | null {
  if (chunk_size !== doc.cut.chunk_size || overlap !== doc.cut.overlap) return null;
  const lengths = passages.map((passage) => passage.chars);
  if (passages.length === doc.passages && Math.min(...lengths) === doc.shortest_passage && Math.max(...lengths) === doc.longest_passage) return null;
  const page = (readingOf(doc.format).page?.name ?? "Page").toLowerCase();
  const reasons = [
    beginning.passages < doc.passages && "this is only the beginning of the file",
    beginning.acrossPages && `each ${page} of the file was cut on its own`,
  ].filter(Boolean);
  return `The stored passages have other numbers, because ${reasons.join(" and ") || "the file was cut with other sizes or by an earlier version of this site"}.`;
}

/** The text between one cut and the next. */
interface Stretch {
  /** The white space before it. */
  gap: string;
  /** What only this passage has. */
  own: string;
  /** From there to the cut: the next passage begins with this too. */
  shared: string;
}

/**
 * `text` in the stretches that `passages`, cut from it with this `overlap`, divide it into. White space is left out
 * of the comparison, because the server does not keep it as it was around the end of a sentence.
 */
export function stretchesOf(text: string, passages: ReadonlyArray<{ text: string }>, overlap: number): Stretch[] {
  const at: number[] = []; // where in `text` each character of `solid` is
  let solid = "";
  for (const { 0: run, index } of text.matchAll(/\S+/g)) {
    for (let i = 0; i < run.length; i++) at.push(index + i);
    solid += run;
  }
  const startOf = (n: number) => at[n] ?? text.length;
  const endOf = (n: number) => (n > 0 ? at[n - 1] + 1 : 0);

  let end = 0;
  const places = passages.map((passage) => {
    const letters = passage.text.replace(/\s+/g, "");
    let start = Math.max(0, end - overlap);
    while (start < end && !solid.startsWith(letters, start)) start++;
    end = Math.min(solid.length, Math.max(end, start + letters.length));
    return { start, end };
  });

  return places.map(({ end }, i) => {
    const cut = i > 0 ? places[i - 1].end : 0;
    // The next passage can begin before this stretch does, when what this one adds is shorter than the overlap.
    const split = Math.min(end, Math.max(cut, places[i + 1]?.start ?? end));
    return {
      gap: text.slice(endOf(cut), startOf(cut)),
      own: text.slice(startOf(cut), split < end ? startOf(split) : endOf(end)),
      shared: split < end ? text.slice(startOf(split), endOf(end)) : "",
    };
  });
}
