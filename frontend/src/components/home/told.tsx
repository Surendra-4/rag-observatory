/**
 * What each step of the example says of itself, for the steps that open (`ExampleThread`) and for the same steps as the
 * page is served with them (`ServedSteps`).
 */

import * as React from "react";
import { linesOf, type Line, type ThreadStepId } from "@/components/ask/steps/making";
import { FileName } from "@/components/files/FileName";
import { EXAMPLE_ANSWER_LOOK, EXAMPLE_WHAT, exampleLines } from "@/lib/learn/example";
import { STEPS } from "@/lib/learn/steps";
import type { Answered } from "./answered";
import { REMARKS } from "./remarks";

/** What a step does, in one sentence. The answer needs one more, because no model wrote it. */
export const About = ({ id }: { id: ThreadStepId }) => (
  <div className="max-w-[50ch] space-y-2">
    <p>{EXAMPLE_WHAT[id] ?? STEPS[id].what}</p>
    {id === "answer" && <p className="text-fg-muted"><span className="font-semibold text-fg">What to look at.</span> {EXAMPLE_ANSWER_LOOK}</p>}
  </div>
);

/** What there is to see in what the two searches found. */
export const Remark = ({ asked }: { asked: Answered }) => <p className="max-w-[56ch] font-display text-xl leading-snug">{REMARKS[asked.id]}</p>;

/** What came of a step. A title in it is set as one, or "best from From the Earth to the Moon" would stumble. */
const lineWithTitle = ({ said, parts }: Line): React.ReactNode => (parts ? <>{parts[0]}<cite className="font-display"><FileName name={parts[1]} /></cite>{parts[2]}</> : said);

/** What came of every step, in a line each. */
export function resultsOf({ question, steps }: Answered): Record<ThreadStepId, React.ReactNode> {
  const lines = Object.entries(linesOf({ question, steps, standing: "over" })).map(([id, line]) => [id, lineWithTitle(line)]);
  return { ...Object.fromEntries(lines), ...exampleLines(steps) };
}
