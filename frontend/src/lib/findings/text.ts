/** Reads the text of a post, which may quote the results. The contract in `types.ts` says how. */

import type { Results, Text } from "./types";
import { UNIT_NAMES, isUnit, print, withCommas } from "./units";

export type Piece =
  | { type: "words"; text: string }
  /** The fact called `name`, printed as `unit`. A fact that is a word has none. */
  | { type: "quote"; name: string; unit?: string }
  | { type: "italics" | "code"; pieces: readonly Piece[] }
  /** The way to a term of the glossary: its id there. */
  | { type: "term"; id: string; pieces: readonly Piece[] };

const MARKS = /\{([^{}:]+)(?::([^{}]*))?\}|\*([^*]+)\*|`([^`]+)`|\[([^[\]]+)\]\(([\w-]+)\)/g;
/** Within code, braces are most often only braces. */
const QUOTES_IN_CODE = /\{([\w.-]+)(?::(\w+))?\}/g;

export function readText(text: Text, marks = MARKS): Piece[] {
  const pieces: Piece[] = [];
  let at = 0;
  const wordsUpTo = (end: number) => {
    if (end > at) pieces.push({ type: "words", text: text.slice(at, end) });
  };
  for (const match of text.matchAll(marks)) {
    const [whole, name, unit, italics, code, linked, id] = match;
    wordsUpTo(match.index);
    if (name !== undefined) pieces.push({ type: "quote", name, unit });
    else if (italics !== undefined) pieces.push({ type: "italics", pieces: readText(italics) });
    else if (linked !== undefined) pieces.push({ type: "term", id, pieces: readText(linked) });
    else pieces.push({ type: "code", pieces: readText(code, QUOTES_IN_CODE) });
    at = match.index + whole.length;
  }
  wordsUpTo(text.length);
  return pieces;
}

/** The first sentence of a text: of a short answer, its verdict. A quote is never cut. */
export const firstSentence = (text: Text): Text => /^(?:\{[^{}]*\}|[^{}])*?[.?!](?=\s|$)/.exec(text)?.[0] ?? text;

/** What stands on the page in the place of a quote. */
export function quoted(facts: Results["facts"], name: string, unit?: string): string {
  if (!Object.hasOwn(facts, name)) throw new Error(`A text quotes the fact “${name}”, which the results do not have.`);
  const fact = facts[name];
  if (typeof fact !== "number") return withCommas(fact);
  if (!isUnit(unit)) throw new Error(`A text quotes the number “${name}” ${unit === undefined ? "without a unit" : `with the unit “${unit}”, which there is not`}. The units are ${UNIT_NAMES}.`);
  return print(fact, unit);
}

/** A text without its markup, for where there can be none: the title of a tab, a line in a list of search results. */
export function plainText(text: Text, facts: Results["facts"]): string {
  const say = (pieces: readonly Piece[]): string =>
    pieces.map((piece) => (piece.type === "words" ? piece.text : piece.type === "quote" ? quoted(facts, piece.name, piece.unit) : say(piece.pieces))).join("");
  return say(readText(text));
}
