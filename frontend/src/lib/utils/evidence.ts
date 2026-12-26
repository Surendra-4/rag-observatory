import type { RetrievalResult } from "@/lib/api";
import { formatOf, forReading } from "@/components/files/lineBreaks";
import { formatNumber, formatPlace, plural } from "./format";

const COMMON = new Set(
  ("a an and are as at be been but by can could did do does for from had has have how i if in into is it its " +
    "may me my no not of on or our shall she should so some such than that the their them then there these they " +
    "this to was we were what when where which who why will with would you your").split(" "),
);

function contentWords(text: string): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words.filter((w) => !COMMON.has(w)).map((w) => (w.length > 3 ? w.replace(/s$/, "") : w)));
}

/** Ends with a stop that ends no sentence: after "Dr.", or after the first letter of a name. */
const SHORTENED = /(?:^|[\s(“"‘])(?:Mrs?|Ms|Dr|Prof|St|\p{Lu})\.\s+$/u;

function sentences(text: string): string[] {
  const parts = typeof Intl !== "undefined" && "Segmenter" in Intl
    ? Array.from(new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(text), (s) => s.segment)
    : text.match(/[^.!?\n]+[.!?]*\s*/g) ?? [text];
  return parts.reduce<string[]>((whole, part) => {
    if (SHORTENED.test(whole.at(-1) ?? "")) whole[whole.length - 1] += part;
    else whole.push(part);
    return whole;
  }, []);
}

/** A code or number such as "F1" says more than an ordinary word. */
const weigh = (words: Iterable<string>) => [...words].reduce((sum, w) => sum + (/\d/.test(w) ? 2 : 1), 0);

/**
 * The sentence in a passage that shares the most words with `reference` (the
 * question, plus the answer once there is one). This is matching by wording
 * only, done in the browser, and the interface says so. A wrong mark costs trust,
 * so a sentence needs two words in common, and those have to make up most of the
 * sentence or half of the reference. Otherwise nothing is marked.
 *
 * `midway`: the passage begins inside of a sentence. What it has of that one is
 * marked only if no whole sentence will do.
 */
export function closestSentence(passage: string, reference: string, midway = false): { before: string; marked: string; after: string } | null {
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
    const onlyItsEnd = midway && best.score > 0 && best.start === 0;
    if (related && (score > best.score || onlyItsEnd)) best = { score, start, text: sentence };
    start += sentence.length;
  }
  if (!best.score) return null;
  const marked = best.text.trim();
  const from = best.start + best.text.indexOf(marked);
  return { before: passage.slice(0, from), marked, after: passage.slice(from + marked.length) };
}

/** At the start of a passage, before its first word: the stop that ended a sentence, or the bar between two cells of a table. */
const LEFTOVER = /^\s*(?:[.?!…:”’"']+|\|)\s+(?=\S)/u;
/** Begins in the middle of a sentence: in lower case, with a comma or with a number. */
const MIDWAY = /^\s*(?:[,;)]|[’'\-–—]?\p{Ll}\S*\s|[-–—]?\d)/u;

/**
 * A passage begins with the last words of the one before it (src/chunker.py), so many begin in the
 * middle of a sentence: an ellipsis says that there is more. In a file that an earlier version of the
 * server cut, the first word can be what is left of a longer one. The server says so, and it goes.
 * Line breaks that only the width of a page made are left out, as on the page of the file.
 */
export function readable(
  { text, chunk_index, document_name, begins_mid_word }: Pick<RetrievalResult, "text" | "chunk_index" | "document_name" | "begins_mid_word">,
): { text: string; before: boolean } {
  const words = begins_mid_word ? text.replace(/^\s*\S+\s+(?=\S)/, "") : text;
  const whole = chunk_index ? words.replace(LEFTOVER, "") : words;
  const before = !!chunk_index && (whole !== text || MIDWAY.test(text));
  // One character stands for all that it repeats: enough to say that its first line may have begun before it.
  return { text: forReading(whole, formatOf(document_name), before ? 1 : 0).join(""), before };
}

/**
 * A passage as it is shown, and what is marked in it: the sentence closest to `reference`, if there is one. Every place
 * that marks a passage asks here, so that with the same reference it is the same sentence on all of them.
 */
export function withMark(passage: Parameters<typeof readable>[0], reference: string | undefined) {
  const { text, before } = readable(passage);
  return { text, before, found: reference ? closestSentence(text, reference, before) : null };
}

/** A passage of a saved answer whose file has been deleted since. It keeps its place, because the answer cites it by number. */
export const isGone = ({ text }: Pick<RetrievalResult, "text">): boolean => !text;

/** Whether an id is that of a passage which a pipeline cut for itself: it ends in the name of its set (src/pipelines/run.py). The library does not know those. */
export const ofItsOwnSet = (chunkId: string | null | undefined): boolean => /:\d+:[0-9a-f]{8}:[0-9a-f]{8}$/.test(chunkId ?? "");

/** Why a passage that is gone has no words here. One of a pipeline's own is not looked up again when an answer comes from the account, and its file may well be there. */
export const whyGone = ({ chunk_id }: Pick<RetrievalResult, "chunk_id">): string => (ofItsOwnSet(chunk_id) ? "Its words were not kept" : "No longer in your files");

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
  return sources.some((s) => withMark(s, opening).found) ? opening : `${question} ${answer}`;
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

/** Said with a passage that the server sent only the beginning of. Null for a whole one, and where nobody knows. */
export function onlyBeginning({ text, chars }: Pick<RetrievalResult, "text" | "chars">): string | null {
  const held = Array.from(text).length;
  return chars != null && chars > held ? `These are its first ${formatNumber(held)} characters, of ${plural(chars, "character")} in all.` : null;
}
