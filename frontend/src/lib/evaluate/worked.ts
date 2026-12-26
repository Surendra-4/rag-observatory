/**
 * How a metric comes to its number, worked out on one question: first on the textbook's (./textbook.ts), and once there is a
 * run on one of the reader's own. The sum is done here to show it. Of a run the number itself is always the server's, and
 * where the sum does not come to it, only the server's number is shown.
 */

import type { Claim, Mark, QuestionResult, Stretch, TestQuestion } from "@/lib/api/evaluate";
import { formatNumber, formatPlace, formatTime, plural } from "@/lib/utils/format";
import { holds, isThere, placeOf } from "./marks";
import type { Measured, Row } from "./order";
import { rowsOf } from "./order";
import { PROMPT_CHARS, wordsOf } from "./words";

/** One of a few things in a row, such as the passages that were found: `on` if it counts. */
export interface Square { label: string; on: boolean }

export interface Worked {
  /** The question it is worked out on. Null: the textbook's, or all of a run. */
  question: string | null;
  squares: Square[];
  /** What the squares are, for whoever does not see them: "Passages, from the top". */
  squaresAre: string;
  /** What there is to count. */
  said: string;
  sum: string | null;
  value: number;
}

type Working = Pick<Worked, "said"> & { sum?: string; value: number; squares?: Square[]; squaresAre?: string };

const number = (n: number) => formatNumber(n);
const two = (n: number) => n.toFixed(2);
const placesIn = (places: readonly number[]) => (places.length === 1 ? `place ${places[0]}` : `places ${places.slice(0, -1).join(", ")} and ${places.at(-1)}`);

const there = (question: TestQuestion): Mark[] => question.marks.filter(isThere);

/** The passages that count, the right ones filled. */
const passages = (question: TestQuestion, among: readonly Stretch[]) => ({
  squares: among.map((passage, i): Square => ({ label: String(i + 1), on: there(question).some((mark) => holds(passage, mark)) })),
  squaresAre: "The passages from the top, a right one filled",
});

/** The places of the first passage that holds each mark, for the marks that were found. */
const foundAt = (marks: readonly Mark[], among: readonly Stretch[]): Array<{ mark: Mark; place: number }> =>
  marks.flatMap((mark) => { const place = placeOf(mark, among); return place === null ? [] : [{ mark, place }]; });

const topOf = (k: number) => (k === 1 ? "the first passage" : `the first ${k} passages`);

/** The passages that fit into so many characters, the last one cut off, as `_filling` in src/evaluation/measures.py does it. */
function filling(found: readonly Stretch[], chars: number): Stretch[] {
  const fit: Stretch[] = [];
  let left = chars;
  for (const passage of found) {
    if (passage.chars > left) {
      if (left > 0) fit.push({ ...passage, end: passage.start + Math.floor(((passage.end - passage.start) * left) / passage.chars), chars: left });
      break;
    }
    fit.push(passage);
    left -= passage.chars;
  }
  return fit;
}

/** How much ink lies in at least one of these places. */
function covered(places: ReadonlyArray<{ doc_id: string; start: number; end: number }>): number {
  let [ink, file, until] = [0, "", 0];
  for (const { doc_id, start, end } of [...places].sort((a, b) => (a.doc_id < b.doc_id ? -1 : a.doc_id > b.doc_id ? 1 : a.start - b.start))) {
    if (doc_id !== file) [file, until] = [doc_id, 0];
    ink += Math.max(0, end - Math.max(start, until));
    until = Math.max(until, end);
  }
  return ink;
}

function characters(question: TestQuestion, sent: readonly Stretch[]) {
  const marked = there(question).map(({ doc_id, start, end }) => ({ doc_id, start: start!, end: end! }));
  const placed = sent.filter(({ start }) => start >= 0);
  return {
    sent: sent.reduce((sum, { start, end, chars }) => sum + (start >= 0 ? end - start : chars), 0),
    marked: covered(marked),
    both: covered(marked) + covered(placed) - covered([...marked, ...placed]),
  };
}

const statements = (of: ReadonlyArray<{ on: boolean }>, squaresAre: string) => ({ squares: of.map(({ on }, i): Square => ({ label: String(i + 1), on })), squaresAre });
const short = (text: string) => (text.length > 90 ? `${text.slice(0, 88).trimEnd()}…` : text);

type Sum = (row: Row, k: number) => Working | null;

/** Whether the passages that are cited for a statement support it, all of them taken together: `_backed` in src/evaluation/judge.py. */
const backed = ({ cites, passages: by, together }: Claim): boolean => by.length > 0 && (together ? by.every((n) => cites.includes(n)) : by.some((n) => cites.includes(n)));

/** Each metric of one question. */
const SUMS: Readonly<Record<string, Sum>> = {
  hit: ({ question, result }, k) => {
    const among = result.found.slice(0, k);
    const [firstOne] = foundAt(there(question), among).map(({ place }) => place).sort((a, b) => a - b);
    return { ...passages(question, among), said: firstOne ? `A right passage is among ${topOf(k)}: the ${formatPlace(firstOne)}.` : `None of ${topOf(k)} is right.`, value: firstOne ? 1 : 0 };
  },
  recall: ({ question, result }, k) => {
    const [marks, among] = [there(question), result.found.slice(0, k)];
    const n = foundAt(marks, among).length;
    return { ...passages(question, among), said: `${n} of ${plural(marks.length, "mark")} ${n === 1 ? "stands" : "stand"} in ${topOf(k)}.`, sum: `${n} ÷ ${marks.length}`, value: n / marks.length };
  },
  within_a_prompt: ({ question, result }) => {
    const [marks, among] = [there(question), filling(result.found, PROMPT_CHARS)];
    const n = foundAt(marks, among).length;
    const cut = among.length > 0 && among[among.length - 1].chars < result.found[among.length - 1].chars;
    const fit = cut ? `${plural(among.length - 1, "passage")} and a part of the next fit` : `${plural(among.length, "passage")} ${among.length === 1 ? "fits" : "fit"}`;
    return { ...passages(question, among), said: `${fit} into ${number(PROMPT_CHARS)} characters, with ${n} of ${plural(marks.length, "mark")}.`, sum: `${n} ÷ ${marks.length}`, value: n / marks.length };
  },
  precision: ({ question, result }, k) => {
    const drawn = passages(question, result.found.slice(0, k));
    const n = drawn.squares.filter(({ on }) => on).length;
    return { ...drawn, said: `${n} of ${topOf(k)} ${n === 1 ? "is" : "are"} right.`, sum: `${n} ÷ ${k}`, value: n / k };
  },
  f1: (row, k) => {
    const [right, much] = [SUMS.precision(row, k)!.value, SUMS.recall(row, k)!.value];
    return {
      ...passages(row.question, row.result.found.slice(0, k)), said: `${two(right)} of it is right, and ${two(much)} was found.`,
      sum: right + much ? `2 × ${two(right)} × ${two(much)} ÷ (${two(right)} + ${two(much)})` : undefined, value: right + much ? (2 * right * much) / (right + much) : 0,
    };
  },
  prompt_precision: ({ question, result }) => {
    const { sent, both } = characters(question, result.sent);
    return sent ? { said: `${plural(sent, "character")} sent, ${number(both)} of them marked.`, sum: `${number(both)} ÷ ${number(sent)}`, value: both / sent } : null;
  },
  prompt_iou: ({ question, result }) => {
    const { sent, marked, both } = characters(question, result.sent);
    return { said: `${plural(sent, "character")} sent, ${number(marked)} marked, ${number(both)} both.`, sum: `${number(both)} ÷ (${number(sent)} + ${number(marked)} − ${number(both)})`, value: both / (sent + marked - both) };
  },
  mrr: ({ question, result }, k) => {
    const among = result.found.slice(0, k);
    const places = foundAt(there(question), among).map(({ place }) => place);
    const at = Math.min(...places);
    return { ...passages(question, among), said: places.length ? `The first right passage stands in ${formatPlace(at)} place.` : `None of ${topOf(k)} is right.`, sum: places.length ? `1 ÷ ${at}` : undefined, value: places.length ? 1 / at : 0 };
  },
  map: ({ question, result }, k) => {
    const [marks, among] = [there(question), result.found.slice(0, k)];
    const found = foundAt(marks, among).map(({ place }) => place).sort((a, b) => a - b);
    const brought = [...new Set(found)];
    const at = (place: number) => brought.indexOf(place) + 1;
    return {
      ...passages(question, among), said: found.length ? `Marks at ${placesIn(found)}, of ${marks.length}.` : `None of ${plural(marks.length, "mark")} was found.`,
      sum: found.length ? `(${found.map((place) => `${at(place)}/${place}`).join(" + ")}) ÷ ${marks.length}` : undefined,
      value: found.reduce((sum, place) => sum + at(place) / place, 0) / marks.length,
    };
  },
  ndcg: ({ question, result }, k) => {
    const [marks, among] = [there(question), result.found.slice(0, k)];
    const found = foundAt(marks, among).sort((a, b) => a.place - b.place);
    const degree = (mark: Mark) => mark.degree ?? 3;
    const worth = (degrees: number[]) => degrees.reduce((sum, one, i) => sum + one / Math.log2(i + 2), 0);
    const gained = found.reduce((sum, { mark, place }) => sum + degree(mark) / Math.log2(place + 1), 0);
    // With one mark to a passage. Where a passage holds several the best order is another, and the server's number stands alone.
    const best = worth(marks.map(degree).sort((a, b) => b - a).slice(0, k));
    return {
      ...passages(question, among), said: found.length ? `${found.map(({ mark, place }) => `Degree ${degree(mark)} in ${formatPlace(place)} place`).join(", ").replace(/, D/g, ", d")}.` : `None of ${plural(marks.length, "mark")} was found.`,
      sum: found.length ? `(${found.map(({ mark, place }) => `${degree(mark)} ÷ log₂ ${place + 1}`).join(" + ")}) ÷ ${two(best)}` : undefined, value: gained / best,
    };
  },

  similarity: ({ result }) => (result.alike === null ? null : { said: "The cosine of the two vectors.", value: result.alike }),
  exact_match: ({ question, result }) => (result.answer === null || !question.answer ? null : { said: `Given: “${short(result.answer)}” Yours: “${short(question.answer)}”`, value: result.scores.exact_match ?? NaN }),
  word_f1: ({ question, result }) => {
    if (result.answer === null || !question.answer) return null;
    const [said, right] = [wordsIn(result.answer), wordsIn(question.answer)];
    const left = [...right];
    const shared = said.filter((word) => { const at = left.indexOf(word); if (at < 0) return false; left.splice(at, 1); return true; }).length;
    return { said: `${plural(said.length, "word")} given, ${number(right.length)} in yours, ${number(shared)} in both.`, sum: `2 × ${number(shared)} ÷ (${number(said.length)} + ${number(right.length)})`, value: (2 * shared) / (said.length + right.length) };
  },
  citations_present: ({ result }) => {
    const cited = [...new Set(result.cited)].filter((n) => n >= 1 && n <= result.sent.length).sort((a, b) => a - b);
    return { squares: result.sent.map((_, i) => ({ label: String(i + 1), on: cited.includes(i + 1) })), squaresAre: "The passages that were sent, a cited one filled", said: cited.length ? `The answer cites ${cited.length === 1 ? "passage" : "passages"} ${cited.join(", ")}.` : "The answer cites none.", value: cited.length ? 1 : 0 };
  },

  faithfulness: ({ result: { verdict } }) => {
    if (!verdict?.claims.length) return null;
    const drawn = statements(verdict.claims.map(({ passages: by }) => ({ on: by.length > 0 })), "The statements of the answer, a supported one filled");
    const n = drawn.squares.filter(({ on }) => on).length;
    return { ...drawn, said: `${n} of ${plural(verdict.claims.length, "statement")} ${n === 1 ? "is" : "are"} supported.`, sum: `${n} ÷ ${verdict.claims.length}`, value: n / verdict.claims.length };
  },
  answer_correctness: ({ result: { verdict } }) => {
    if (!verdict) return null;
    const both = verdict.claims.filter(({ in_both }) => in_both).length;
    const [given, yours] = [verdict.claims.length - both, verdict.right_claims.filter(({ in_both }) => !in_both).length];
    return { said: `${plural(both, "statement")} in both, ${given} only in the answer, ${yours} only in yours.`, sum: `${both} ÷ (${both} + ½ × (${given} + ${yours}))`, value: both / (both + (given + yours) / 2) };
  },
  citation_recall: ({ result: { verdict } }) => {
    if (!verdict?.claims.length) return null;
    const drawn = statements(verdict.claims.map((claim) => ({ on: backed(claim) })), "The statements of the answer, one that is backed by what it cites filled");
    const n = drawn.squares.filter(({ on }) => on).length;
    return { ...drawn, said: `${n} of ${plural(verdict.claims.length, "statement")} ${n === 1 ? "is" : "are"} supported by the passages cited for ${n === 1 ? "it" : "them"}.`, sum: `${n} ÷ ${verdict.claims.length}`, value: n / verdict.claims.length };
  },
  citation_precision: ({ result: { verdict, cited } }) => {
    if (!verdict?.claims.length) return null;
    const cites = verdict.claims.flatMap((claim) => claim.cites);
    const loose = [...new Set(cited)].filter((n) => !cites.includes(n)).length;
    const needed = verdict.claims.filter(backed).reduce((sum, claim) => sum + new Set(claim.cites.filter((n) => claim.passages.includes(n))).size, 0);
    const all = cites.length + loose;
    if (!all) return null;
    return { said: `${needed} of ${plural(all, "citation")} ${needed === 1 ? "supports its" : "support their"} statement.${loose ? ` ${loose} ${loose === 1 ? "stands" : "stand"} at no statement.` : ""}`, sum: `${needed} ÷ ${all}`, value: needed / all };
  },
  answer_relevancy: ({ result: { verdict } }) => {
    if (!verdict) return null;
    if (verdict.evasive) return { said: "The judge found the answer evasive.", value: 0 };
    return verdict.fit === null ? null : { said: `${plural(verdict.fits.length, "question")} written back from the answer: ${verdict.fits.map((one) => `“${short(one)}”`).join(" ")}`, value: verdict.fit };
  },
  context_recall: ({ result: { verdict } }) => {
    if (!verdict?.right_claims.length) return null;
    const drawn = statements(verdict.right_claims.map(({ passages: by }) => ({ on: by.length > 0 })), "The statements of your right answer, a supported one filled");
    const n = drawn.squares.filter(({ on }) => on).length;
    return { ...drawn, said: `${n} of ${plural(verdict.right_claims.length, "statement")} of your answer ${n === 1 ? "is" : "are"} supported.`, sum: `${n} ÷ ${verdict.right_claims.length}`, value: n / verdict.right_claims.length };
  },
  context_precision: ({ result: { verdict } }) => {
    if (!verdict?.useful.length) return null;
    const at = verdict.useful.flatMap((useful, i) => (useful ? [i + 1] : []));
    return {
      ...statements(verdict.useful.map((on) => ({ on })), "The passages that were sent, a useful one filled"),
      said: at.length ? `Useful passages at ${placesIn(at)}.` : "None of the passages is useful.", sum: at.length ? `(${at.map((place, i) => `${i + 1}/${place}`).join(" + ")}) ÷ ${at.length}` : undefined,
      value: at.length ? at.reduce((sum, place, i) => sum + (i + 1) / place, 0) / at.length : 0,
    };
  },
  names_covered: ({ result: { verdict } }) => {
    if (!verdict?.names.length) return null;
    const n = verdict.names_found.length;
    return { squares: verdict.names.map((label) => ({ label, on: verdict.names_found.includes(label) })), squaresAre: "The names in your right answer, one that was found filled", said: `${n} of ${plural(verdict.names.length, "name")} ${n === 1 ? "stands" : "stand"} in the passages.`, sum: `${n} ÷ ${verdict.names.length}`, value: n / verdict.names.length };
  },
  noise: ({ result: { verdict } }) => {
    if (!verdict?.claims.length) return null;
    const drawn = statements(verdict.claims.map(({ in_both, passages: by }) => ({ on: !in_both && by.length > 0 })), "The statements of the answer, one that a passage misled it to filled");
    const n = drawn.squares.filter(({ on }) => on).length;
    return { ...drawn, said: `${n} of ${plural(verdict.claims.length, "statement")} ${n === 1 ? "is" : "are"} not in yours and ${n === 1 ? "stands" : "stand"} in a passage.`, sum: `${n} ÷ ${verdict.claims.length}`, value: n / verdict.claims.length };
  },

  time_to_find: ({ result: { ms } }) => stages(Object.entries(ms).filter(([stage]) => stage !== WRITING)),
  time_to_answer: ({ result: { ms } }) => (WRITING in ms ? stages(Object.entries(ms)) : null),
  tokens: ({ result: { read, wrote } }) => (read + wrote ? { said: `${number(read)} read and ${number(wrote)} written.`, sum: `${number(read)} + ${number(wrote)}`, value: read + wrote } : null),
  cost: ({ result: { read, wrote, usd } }) => (usd === null ? null : { said: `${number(read)} tokens read and ${number(wrote)} written, each at its price.`, value: usd }),
};

/** The stage in which the chat model writes: WRITING in src/evaluation/answers.py. All others are for finding. */
const WRITING = "writing";

function stages(all: ReadonlyArray<[string, number]>): Working | null {
  if (!all.length) return null;
  return { said: `${all.map(([stage, ms]) => `${stage.replaceAll("_", " ")} ${formatTime(ms)}`).join(", ").replace(/^./, (c) => c.toUpperCase())}.`, value: all.reduce((sum, [, ms]) => sum + ms, 0) };
}

/** The words of an answer, tidied as `_words` in src/evaluation/answers.py does it. */
function wordsIn(text: string): string[] {
  return text.normalize("NFC").replace(/\[\d{1,3}(?:\s*,\s*\d{1,3})*\]/g, " ").toLowerCase().replace(/[\p{P}$+<=>^`|~]/gu, "").replace(/\b(?:a|an|the)\b/g, " ").split(/\s+/).filter(Boolean);
}

/** The metrics whose value is that of all questions of one kind together. */
const OVER_ALL: Readonly<Record<string, (rows: readonly Row[]) => Working | null>> = {
  declined_rightly: (rows) => declined(rows.filter(({ question }) => question.not_in_files), "that your files do not answer"),
  declined_wrongly: (rows) => declined(rows.filter(({ question }) => !question.not_in_files), "that your files do answer"),
};

function declined(rows: readonly Row[], which: string): Working | null {
  const asked = rows.filter(({ result }) => result.problem === null && result.answer !== null && result.declined !== null);
  const n = asked.filter(({ result }) => result.declined).length;
  return asked.length ? { said: `${n} of ${plural(asked.length, "question")} ${which} ${n === 1 ? "was" : "were"} declined.`, sum: `${n} ÷ ${asked.length}`, value: n / asked.length } : null;
}

const NEAR = 1e-6;
const DRAWN = { squares: [], squaresAre: "" };

/** One question of a run, worked out. Null where the metric says nothing about it. */
export function workedOn(id: string, row: Row, k: number): Worked | null {
  const value = row.result.problem === null ? row.result.scores[id] : null;
  if (value == null) return null;
  const working = SUMS[id]?.(row, k) ?? null;
  const agrees = working !== null && Math.abs(working.value - value) < NEAR;
  return { ...DRAWN, question: row.question.question, said: "", sum: null, ...(agrees && { ...working, sum: working.sum ?? null }), value };
}

/** The question of a run that shows most of how a metric works: one that has neither all nor nothing, if there is one. */
function telling(id: string, rows: readonly Row[]): Row | null {
  const have = rows.filter(({ result }) => result.problem === null && result.scores[id] != null);
  if (wordsOf(id).unit === "time" || wordsOf(id).unit === "count" || wordsOf(id).unit === "money") return have[0] ?? null;
  return have.find(({ result }) => result.scores[id]! > 0 && result.scores[id]! < 1) ?? have.find(({ result }) => result.scores[id]! > 0) ?? have[0] ?? null;
}

/** A metric worked out on a run of the reader's own. Null: none of its questions has a value. `average`: the server's, over the run. */
export function workedOnRun(id: string, run: Measured, average: number | null | undefined): Worked | null {
  const rows = rowsOf(run);
  if (Object.hasOwn(OVER_ALL, id)) {
    const working = OVER_ALL[id](rows);
    if (!working || average == null) return null;
    const agrees = Math.abs(working.value - average) < NEAR;
    return { ...DRAWN, question: null, said: agrees ? working.said : "", sum: agrees ? working.sum ?? null : null, value: average };
  }
  const row = telling(id, rows);
  return row && workedOn(id, row, run.k);
}

/** The same without a server: for the textbook's example, whose numbers come from nowhere else. */
export function workedOut(id: string, run: Measured): Worked | null {
  const rows = rowsOf(run);
  const working = Object.hasOwn(OVER_ALL, id) ? OVER_ALL[id](rows) : SUMS[id]?.(rows[0], run.k) ?? null;
  return working && { ...DRAWN, question: null, ...working, sum: working.sum ?? null };
}

/** Of one result, for a row that is not opened: which place the first right passage had. The server's number, turned round. */
export const placeFrom = (mrr: number): number | null => (mrr > 0 ? Math.round(1 / mrr) : null);

/** How often the first right passage stood in which place: [[1, 9], [2, 4], [null, 3]], with null for "in none". */
export function firstPlaces(results: readonly QuestionResult[]): Array<[place: number | null, questions: number]> {
  const counts = new Map<number | null, number>();
  for (const { scores, problem } of results) {
    if (problem !== null || scores.mrr == null) continue;
    const place = placeFrom(scores.mrr);
    counts.set(place, (counts.get(place) ?? 0) + 1);
  }
  return [...counts].sort(([a], [b]) => (a ?? Infinity) - (b ?? Infinity));
}
