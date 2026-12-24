import type { RetrievalResult } from "@/lib/api";
import { formatPlace } from "./format";

const COMMON = new Set(
  ("a an and are as at be been but by can could did do does for from had has have how i if in into is it its " +
    "may me my no not of on or our shall she should so some such than that the their them then there these they " +
    "this to was we were what when where which who why will with would you your").split(" "),
);

function contentWords(text: string): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words.filter((w) => !COMMON.has(w)).map((w) => (w.length > 3 ? w.replace(/s$/, "") : w)));
}

function sentences(text: string): string[] {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    return Array.from(new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(text), (s) => s.segment);
  }
  return text.match(/[^.!?\n]+[.!?]*\s*/g) ?? [text];
}

/** A code or number such as "F1" says more than an ordinary word. */
const weigh = (words: Iterable<string>) => [...words].reduce((sum, w) => sum + (/\d/.test(w) ? 2 : 1), 0);

/**
 * The sentence in a passage that shares the most words with `reference` (the
 * question, plus the answer once there is one). This is matching by wording
 * only, done in the browser, and the interface says so. A wrong mark costs trust,
 * so a sentence needs two words in common, and those have to make up most of the
 * sentence or half of the reference. Otherwise nothing is marked.
 */
export function closestSentence(passage: string, reference: string): { before: string; marked: string; after: string } | null {
  const wanted = contentWords(reference);
  const total = weigh(wanted);
  const enough = Math.min(2, total);
  let best = { score: 0, start: 0, text: "" };
  let start = 0;
  for (const sentence of sentences(passage)) {
    const words = contentWords(sentence);
    const shared = weigh([...words].filter((w) => wanted.has(w)));
    const score = shared / Math.sqrt(words.size + 4); // a long sentence should not win on length alone
    const related = shared >= enough && (shared > 0.6 * weigh(words) || shared >= 0.5 * total);
    if (related && score > best.score) best = { score, start, text: sentence };
    start += sentence.length;
  }
  if (!best.score) return null;
  const marked = best.text.trim();
  const from = best.start + best.text.indexOf(marked);
  return { before: passage.slice(0, from), marked, after: passage.slice(from + marked.length) };
}

/**
 * Passages are cut to length, so many begin or end inside a word. Drop the broken
 * word and say with an ellipsis that there is more.
 */
export function readable({ text, chunk_index }: Pick<RetrievalResult, "text" | "chunk_index">): { text: string; before: boolean; after: boolean } {
  const before = !!chunk_index && /^\s*[\p{Ll},;)]/u.test(text) && /\s/.test(text.trim());
  const after = text.length > 400 && /[\p{L},]\s*$/u.test(text);
  let shown = before ? text.trimStart().replace(/^\S+\s+/, "") : text;
  if (after) shown = shown.trimEnd().replace(/\s+\S+$/, "");
  return { text: shown, before, after };
}

/** A passage of a saved answer whose file has been deleted since. It keeps its place, because the answer cites it by number. */
export const isGone = ({ text }: Pick<RetrievalResult, "text">): boolean => !text;

/** Why a passage was picked, in words instead of scores. */
export function foundBy(source: Pick<RetrievalResult, "bm25_rank" | "vector_rank">): string {
  const { bm25_rank: words, vector_rank: meaning } = source;
  if (words != null && meaning != null) {
    return `Placed ${formatPlace(words)} for your words and ${formatPlace(meaning)} for your meaning`;
  }
  if (words != null) return `Placed ${formatPlace(words)} for your words`;
  if (meaning != null) return `Placed ${formatPlace(meaning)} for your meaning`;
  return "Found by the RAG Observatory";
}


/**
 * What to look for in the sources. An answer usually opens with the point and then
 * explains it, so match the opening first and the whole answer only if that fails.
 */
export function referenceFor(question: string, answer: string, sources: RetrievalResult[]): string {
  const opening = `${question} ${sentences(answer).slice(0, 2).join("")}`;
  return sources.some((s) => closestSentence(readable(s).text, opening)) ? opening : `${question} ${answer}`;
}

const ROOM = 110; // characters of context kept on each side of the marked sentence

/** The marked sentence with a little around it, or the opening of the passage when nothing is marked. */
export function excerpt(text: string, found: { before: string; after: string } | null): { before: string; after: string; cutBefore: boolean; cutAfter: boolean } {
  const head = (s: string, n: number) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, "") : s);
  if (!found) {
    const before = head(text, 2 * ROOM);
    return { before, after: "", cutBefore: false, cutAfter: before.length < text.length };
  }
  const { before, after } = found;
  const near = before.length > ROOM ? before.slice(-ROOM).replace(/^\S*\s+/, "") : before;
  const next = head(after, ROOM);
  return { before: near, after: next, cutBefore: near.length < before.length, cutAfter: next.length < after.length };
}
