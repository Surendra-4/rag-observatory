/** A run as it is read: in which order its questions stand, and why one of them has no value, which the server says. */

import type { QuestionResult, TestQuestion, WholeRun } from "@/lib/api/evaluate";
import { metricOf } from "./words";

export interface Measured {
  k: number;
  questions: readonly TestQuestion[];
  results: readonly QuestionResult[];
}

export const measuredOf = ({ entry: { k }, questions, results }: Pick<WholeRun, "entry" | "questions" | "results">): Measured => ({ k, questions, results });

/** One question of a run with what became of it. */
export interface Row { question: TestQuestion; result: QuestionResult }

export function rowsOf({ questions, results }: Pick<Measured, "questions" | "results">): Row[] {
  const byId = new Map(questions.map((question) => [question.id, question]));
  return results.flatMap((result) => {
    const question = byId.get(result.question_id);
    return question ? [{ question, result }] : [];
  });
}

/**
 * The questions to look at first: those with the lowest value, or the highest where less is more. After them the ones that the
 * metric says nothing about, and last those that could not be done.
 */
export function inOrder(rows: readonly Row[], metric: string): Row[] {
  const down = metricOf(metric)?.more_is_better === false;
  const rank = ({ result }: Row) => (result.problem !== null ? 2 : result.scores[metric] == null ? 1 : 0);
  return [...rows].sort((a, b) => {
    const [x, y] = [rank(a), rank(b)];
    if (x !== y || x) return x - y;
    const apart = a.result.scores[metric]! - b.result.scores[metric]!;
    return down ? -apart : apart;
  });
}

/** Which metric the questions are put in order by, for someone who has not chosen. */
export function firstOrder(measured: readonly string[]): string {
  return ["recall", "hit", "mrr", "faithfulness", "answer_correctness"].find((id) => measured.includes(id)) ?? measured[0] ?? "recall";
}

/** Why a metric says nothing about a question, in the server's words. */
export const whyNone = (id: string, { why_none, problem }: QuestionResult): string => why_none[id] ?? problem ?? "It says nothing about this question.";

/** The same where a few words fit: "no marks". Whatever is longer is read once the question is opened. */
export function whyNoneInShort(id: string, result: QuestionResult): string {
  if (result.problem !== null) return "not measured";
  const why = whyNone(id, result);
  return why.length <= 24 ? why : "no value";
}
