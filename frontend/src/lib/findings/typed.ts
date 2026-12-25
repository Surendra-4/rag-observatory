/** Finds numbers that were typed into a text by hand, where they should have been quoted from the results. */

const NUMBER = String.raw`\d+(?:[.,]\d+)*`;
const UNIT = [
  "%", "×", String.raw`(?:x|percent|per cent|(?:percentage )?points?|times|thousand|million|billion|characters?)\b`,
  String.raw`(?:ms|sec|min|h|(?:milli)?seconds?|minutes?|hours?|days?|[KMG]?B|(?:kilo|mega|giga)?bytes?|[kKM])\b`,
].join("|");
/** Digits that are no part of a name, as those of BM25, recall@5, L6 and top-5 are. An "s" for seconds needs its space: the 1990s are years. */
const TYPED = new RegExp(String.raw`(?<![\p{L}\d@_.,]|\p{L}-)(${NUMBER})((?:[\s-]?(?:${UNIT})|\ss\b)?)`, "gu");
/** One number out of another, of which the first may be a quote. */
const PART = new RegExp(String.raw`(?<![\p{L}\d@_.,]|\p{L}-)(?:${NUMBER}|\uFFFC) (?:out of|of|in) (?:the |all |its )?(${NUMBER})`, "gu");
const YEAR = /^(?:19|20)\d\d$/;
const MONTH = /^ (?:January|February|March|April|May|June|July|August|September|October|November|December)\b/;

/** A quote, in the words that `typedNumbers` is given. */
export const QUOTED = "\uFFFC";

/**
 * The rule that every text of a post is held to. Digits are refused
 * - with a percent sign or a unit after them (86%, 1.4 ms, 500 characters, 3 times, 5 points), or with a decimal (0.73);
 * - where they are one number out of another (14 of 300, 1 in 5);
 * - from 10 up, whatever follows (300 questions).
 *
 * It lets through one digit on its own ("the best 5 passages"), years and dates, and digits that belong to a name. It
 * cannot see a number that is written as a word ("half of them", "twice"): only its author can hold that to the results.
 */
export function typedNumbers(words: string): string[] {
  const parts = [...words.matchAll(PART)].filter(([, whole]) => !YEAR.test(whole)).map((match) => ({ at: match.index, text: match[0] }));
  const alone = [...words.matchAll(TYPED)].flatMap((match) => {
    const [text, number, unit] = match;
    const inPart = parts.some((part) => match.index >= part.at && match.index < part.at + part.text.length);
    const isDate = YEAR.test(number) || MONTH.test(words.slice(match.index + number.length));
    const refused = unit !== "" || (!isDate && (number.length > 1));
    return refused && !inPart ? [{ at: match.index, text }] : [];
  });
  return [...parts, ...alone].sort((a, b) => a.at - b.at).map(({ text }) => text.replace(QUOTED, "…"));
}
