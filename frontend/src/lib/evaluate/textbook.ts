/**
 * The example that every metric is explained on until there is a run of the reader's own.
 *
 * A question has three right pieces of text in the files: A, C and F. The search returns five passages of 500 characters. The
 * second holds A, the fourth C, and none holds F. A answers the question (degree 3), C helps (2), F touches it (1). The answer
 * makes 4 statements and the right answer 5, and 3 are in both. ./worked.ts works the numbers out, as it does for a run.
 */

import type { Claim, QuestionResult, Stretch, TestQuestion, Verdict } from "@/lib/api/evaluate";
import type { Measured } from "./order";
import { workedOut, type Worked } from "./worked";

const FILE = "textbook";
/** Five passages of 500 characters, one after the other. White space is left out of account. */
const FOUND: Stretch[] = Array.from({ length: 5 }, (_, i) => ({ doc_id: FILE, start: i * 1000, end: i * 1000 + 500, chars: 500 }));
const mark = (start: number, degree: 1 | 2 | 3) => ({ doc_id: FILE, quote: "", degree, start, end: start + 150 });

const QUESTION: TestQuestion = { id: "textbook", question: "", answer: "within 14 days", marks: [mark(1100, 3), mark(3100, 2), mark(9000, 1)] };

const claims = (passages: number[][], both: number): Claim[] => passages.map((by, i) => ({ text: "", passages: by, in_both: i < both, cites: [], together: false }));
const VERDICT: Verdict = {
  claims: claims([[2], [2], [4], []], 3), right_claims: claims([[2], [2], [4], [4], []], 3), useful: [false, true, false, true, false],
  fits: [], fit: null, evasive: false, declines: false, names: ["1", "2", "3", "4", "5", "6"], names_found: ["1", "2", "3", "4"], model: "", prompt: "", day: "",
};
const RESULT: QuestionResult = {
  question_id: QUESTION.id, found: FOUND, sent: FOUND, cut_apart: [], answer: "14 days", declined: false, cited: [2, 4], alike: 0.9, verdict: VERDICT,
  ms: { searching: 50, writing: 1250 }, read: 1200, wrote: 300, usd: null, scores: {}, why_none: {}, no_answer: null, no_verdict: null, problem: null,
};
const TEXTBOOK: Measured = { k: 5, questions: [QUESTION], results: [RESULT] };

const asked = (n: number, declined: number, not_in_files: boolean): Measured => ({
  k: 5, questions: Array.from({ length: n }, (_, i) => ({ ...QUESTION, id: `${i}`, not_in_files })),
  results: Array.from({ length: n }, (_, i) => ({ ...RESULT, question_id: `${i}`, declined: i < declined })),
});

/** Where the example above does not say it. */
const OTHERS: Readonly<Record<string, Measured>> = {
  // Two of five statements are not in the right answer, and a passage says one of them.
  noise: { ...TEXTBOOK, results: [{ ...RESULT, verdict: { ...VERDICT, claims: claims([[2], [2], [4], [1], []], 3) } }] },
  declined_rightly: asked(10, 8, true),
  declined_wrongly: asked(40, 4, false),
};

/** What takes a word on each citation, each question written back or each price, which the example above does not have. */
const IN_WORDS: Readonly<Record<string, Pick<Worked, "said" | "sum" | "value">>> = {
  answer_relevancy: { said: "The three questions written back are 0.92, 0.88 and 0.81 like yours.", sum: "(0.92 + 0.88 + 0.81) ÷ 3", value: (0.92 + 0.88 + 0.81) / 3 },
  citation_recall: { said: "Three statements cite [1][2], [3] and [2][4][5]. Passage 3 does not support the second one.", sum: "2 ÷ 3", value: 2 / 3 },
  citation_precision: { said: "Three statements cite [1][2], [3] and [2][4][5]. Passage 3 does not support the second one, and the third could do without passage 2.", sum: "4 ÷ 6", value: 4 / 6 },
  similarity: { said: "The vectors of both answers have a cosine of 0.90.", sum: null, value: 0.9 },
  exact_match: { said: "Given: “14 days”. Yours: “within 14 days”.", sum: null, value: 0 },
  cost: { said: "1,200 tokens read at $0.33 a million, and 300 written at $0.71.", sum: "1,200 × $0.33 ÷ 1,000,000 + 300 × $0.71 ÷ 1,000,000", value: (1200 * 0.33 + 300 * 0.71) / 1e6 },
};

/** A metric worked out on the textbook's example. */
export function fromTheTextbook(id: string): Worked | null {
  if (Object.hasOwn(IN_WORDS, id)) return { question: null, squares: [], squaresAre: "", ...IN_WORDS[id] };
  return workedOut(id, OTHERS[id] ?? TEXTBOOK);
}
