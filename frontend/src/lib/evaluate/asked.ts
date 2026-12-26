/** Questions the person has asked in Ask, as they can be made into test questions. */

import type { RetrievalResult } from "@/lib/api";
import type { Conversation } from "@/lib/ask/conversations";
import { citedPassages, withoutCitations } from "@/lib/utils/citations";
import { closestSentence } from "@/lib/utils/evidence";
import { MOST_MARKS, QUOTE_CHARS, tidy } from "./sentences";

/** One question that was asked, with the passages its answer cited. */
export interface Asked {
  /** The id of its turn. */
  id: string;
  question: string;
  /** What the site answered. It is not a right answer until the person says so. */
  answer: string;
  /** When its conversation was last asked in, in milliseconds. */
  at: number;
  cited: RetrievalResult[];
}

/** Every question that was answered, the latest first, each wording once. A passage of a file that is gone has no words left to mark. */
export function questionsAsked(conversations: readonly Conversation[]): Asked[] {
  const all = [...conversations].sort((a, b) => b.at - a.at).flatMap(({ at, turns }) => [...turns].reverse().flatMap((turn): Asked[] => {
    if (turn.state !== "done" || turn.mode !== "answer" || !turn.answer) return [];
    // A follow-up is kept as it was restated: "And how long should the gaps be?" asks nothing by itself.
    const question = (turn.searchQuery ?? turn.question).trim();
    const cited = citedPassages(turn.answer, turn.sources.length).map((n) => turn.sources[n - 1]).filter(({ text }) => !!text);
    return [{ id: turn.id, question, answer: turn.answer, at, cited }];
  }));
  const seen = new Set<string>();
  return all.filter(({ question }) => { const plain = question.toLowerCase(); return !seen.has(plain) && seen.add(plain); });
}

/** Of each passage that was cited, the sentence that shares most words with the question and its answer: a proposal for what to mark. */
export function wordsCited({ question, answer, cited }: Pick<Asked, "question" | "answer" | "cited">): Array<{ doc_id: string; document_name: string | null; quote: string }> {
  const reference = `${question} ${withoutCitations(answer)}`;
  const words = cited.flatMap(({ doc_id, document_name = null, text }) => {
    const quote = tidy(closestSentence(text, reference)?.marked ?? "").slice(0, QUOTE_CHARS);
    return doc_id && quote ? [{ doc_id, document_name, quote }] : [];
  });
  // Neighbours repeat a little of each other, so two of them can propose the same.
  return words.filter((one, i) => words.findIndex(({ doc_id, quote }) => doc_id === one.doc_id && quote === one.quote) === i).slice(0, MOST_MARKS);
}
