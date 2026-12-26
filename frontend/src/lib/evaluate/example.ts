/**
 * The example run, for someone who has not measured anything yet. It is about the texts and the questions of the home page: what
 * was found and sent is what the real pipeline gave there (src/content/example/questions.json, made by scripts/build_example.py).
 * The marks were set by hand, and the scores are what src/evaluation/measures.py makes of both. No answer is measured, because the
 * answers on the home page were written by hand. tests/unit/evaluateExample.test.ts holds all of it against the home page's files.
 *
 * A later package makes a longer one with a script of its own. It puts its file in the place of example.json, and nothing else
 * has to change.
 */

import type { WholeRun } from "@/lib/api/evaluate";

export type ExampleRun = Pick<WholeRun, "entry" | "questions" | "results" | "texts" | "texts_left_out">;

/** What a run says besides, and the file leaves out because it says nothing here: every question has all its values, and none has an answer. */
const complete = ({ entry, results, ...file }: ExampleRun): ExampleRun => ({
  ...file, texts_left_out: 0,
  entry: { ...entry, metrics: Object.keys(entry.averages), judged: 0, goes_on_at: null, why: null },
  results: results.map((result) => ({ ...result, why_none: {}, no_answer: null, no_verdict: null })),
});

/** Loaded when it is shown: whoever has runs of their own never needs it. */
export const loadExample = (): Promise<ExampleRun> => import("./example.json").then((file) => complete(file.default as unknown as ExampleRun));
