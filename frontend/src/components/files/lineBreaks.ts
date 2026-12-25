/**
 * Line breaks in a stored passage. Some were meant: a heading, the items of a list, the rows of a table. Others come
 * from the width of the page the text stood on, and in a narrower place each of those lines breaks twice.
 */

/** By what read the file: the shortest line that the width of a page can have ended. In every other file a line is a row or a paragraph. */
const SHORTEST: Record<string, number> = { pdf: 25, image_ocr: 25, text: 50, markdown: 50 };

/** What reads a file on the server (src/loaders), by the ending of its name, where the two are not the same word. */
const READ_BY: Record<string, string> = {
  txt: "text", log: "text", md: "markdown", mdown: "markdown",
  png: "image_ocr", jpg: "image_ocr", jpeg: "image_ocr", tiff: "image_ocr", tif: "image_ocr", bmp: "image_ocr", webp: "image_ocr",
};

/** What read a file of this name, for where the server does not say it. Null for text that was pasted in: its name has no ending. */
export function formatOf(name: string | null | undefined): string | null {
  const ending = name?.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
  return ending === undefined ? null : READ_BY[ending] ?? ending;
}

/** How a line begins that was meant to be one: as an item of a list, a heading, a quotation or a row. */
const OWN_LINE = /^(?:[>|]|(?:[-–*+•▪◦‣]|#{1,6}|\(?(?:\d{1,3}\s?[.)]|[a-z]\)))(?:\s|$))/i;

/** Where no space belongs: after the hyphen of a word that the break divided, and between Chinese or Japanese characters. */
const NO_SPACE = /\p{L}-\n\p{Ll}|[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\u3000-\u303f\uff00-\uffef]\n[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\u3000-\u303f\uff00-\uffef]/u;

/** How a line begins that goes on with the one before. */
const SMALL = /^[^\p{L}\p{Nd}]*\p{Ll}/u;
/** How most words of a sentence begin. A script without capitals has no other words. */
const RUNNING = /^[^\p{L}\p{Nd}]*[\p{Ll}\p{Lo}]/u;
const DIGIT = /\p{Nd}/u;

/** Whether a line can be the cells of a row, one after the other: names and numbers, not a sentence. */
function likeCells(line: string): boolean {
  const words = line.split(/\s+/);
  const running = words.filter((word) => RUNNING.test(word)).length;
  return words.length > 1 && !SMALL.test(line) && (2 * running <= words.length || DIGIT.test(words[words.length - 1]));
}

/** This many of them on end, each with a number in it, are a table. Fewer turn up in running text too. */
const ROWS = 3;

/** Of each line, whether it is part of a table: one of its rows, or the headings above the first. */
function tableLines(lines: readonly string[]): boolean[] {
  const inTable = lines.map(() => false);
  const isRow = lines.map((line) => DIGIT.test(line) && likeCells(line));
  for (let from = 0; from < lines.length; from++) {
    let to = from;
    while (isRow[to]) to++;
    if (to - from < ROWS) continue;
    inTable.fill(true, from && likeCells(lines[from - 1]) ? from - 1 : from, to);
    from = to;
  }
  return inTable;
}

/** How a line ends that is not finished: with a comma, or in the middle of a word. */
const UNFINISHED = /(?:,|\p{L}-)$/u;
/** The same for a line of running text, which can end after any word of a sentence. */
const MID_SENTENCE = /(?:^|\s)\p{Ll}[\p{L}'’-]*$/u;

/**
 * A passage as it reads best, in two parts: the `carried` characters that it repeats from the one before, and the rest.
 * A break stays after a line that is clearly shorter than most, before one that was meant to begin there, and around
 * the rows of a table. Any other becomes a space, or nothing.
 */
export function forReading(text: string, format: string | null, carried: number): [carried: string, own: string] {
  const shortest = SHORTEST[format ?? "text"];
  if (shortest === undefined) return [text.slice(0, carried), text.slice(carried)];
  const lines = text.split("\n").map((line) => line.trim());
  const lengths = lines.map((line) => line.length).filter(Boolean).sort((a, b) => a - b);
  // The lower middle: the server joins sentences, which makes some lines longer than the page was wide.
  const full = Math.max(shortest, 0.75 * lengths[(lengths.length - 1) >> 1]);
  const inTable = tableLines(lines);
  let split = carried;
  let at = 0;
  const read = text.replace(/\n/g, (kept, position: number) => {
    const [before, after] = [lines[at], lines[at + 1]];
    const [row, beforeRow] = [inTable[at], inTable[at + 1]];
    // Of the first line only the end may be here, so its length says nothing.
    const long = before.length >= full || (at === 0 && carried > 0);
    at++;
    if (!long || !after || OWN_LINE.test(after)) return kept;
    const goesOn = UNFINISHED.test(before) || SMALL.test(after) || (!row && MID_SENTENCE.test(before));
    if ((row || beforeRow) && !goesOn) return kept;
    if (!NO_SPACE.test(`${before}\n${after}`)) return " ";
    if (position < carried) split--;
    return "";
  });
  return [read.slice(0, split), read.slice(split)];
}
