import * as React from "react";
import Link from "next/link";
import { stepAnchor } from "@/components/learn/anchors";
import { Facts } from "@/components/ui/Section";
import { TermPill, type Explanation } from "@/components/ui/Term";
import { StepPart } from "@/components/ui/Thread";
import type { Step } from "@/lib/api/steps";
import { NOT_RUN, STEPS, type StepId } from "@/lib/learn/steps";
import { learnHref, termOf } from "@/lib/learn/terms";

/** Facts, without those there is nothing to say for. */
export function Known({ rows }: { rows: Array<[label: string, value: React.ReactNode]> }) {
  const known = rows.filter(([, value]) => value !== null && value !== undefined);
  return known.length > 0 && <Facts rows={known} />;
}

/** Why a step did not run. The example on the home page says it in its own words. */
export const NotRunWords = React.createContext<Readonly<Record<keyof typeof NOT_RUN, string>>>(NOT_RUN);

/** The usual term of a step, for the pill beside its name. None where it only repeats the name, as "prompt" does beside "The prompt". */
export function pillOf(id: StepId): { term?: string; explanation?: Explanation } {
  const { term, explanation } = termOf(STEPS[id].term);
  return STEPS[id].name.toLowerCase().endsWith(term.toLowerCase()) ? {} : { term, explanation };
}

/** The way to all there is to say about a step. */
export function HowItWorks({ id }: { id: StepId }) {
  return <p><Link href={learnHref(stepAnchor(id))} aria-label={`How it works: ${STEPS[id].name}`} className="link relative text-sm before:absolute before:-inset-x-2 before:-inset-y-3">How it works</Link></p>;
}

/**
 * What goes with a step beyond this answer or this file: what steers it and one thing to try, a line each. `setting` and
 * `tryThis` add to those lines, and a null `tryThis` leaves its line out, where there is nothing to try it on. In an `example`
 * nothing can be set or tried, so there is only the way to the longer explanation.
 */
export function Notes({ id, example, setting, tryThis }: { id: StepId; example?: boolean; setting?: React.ReactNode; tryThis?: React.ReactNode }) {
  if (example) return <HowItWorks id={id} />;
  const step = STEPS[id];
  return (
    <>
      {step.inShort && <StepPart title="Setting"><p>{step.inShort}</p>{setting}</StepPart>}
      {tryThis !== null && <StepPart title="Try this"><p>{step.tryThis}</p>{tryThis}</StepPart>}
    </>
  );
}

/**
 * A step that is told inside another one: restating and rewording belong to the question, its vector to meaning search.
 * One that ran has its term and what came of it (`said`); one that did not is a quiet line with the reason.
 */
export function InnerStep({ id, step, said, children }: { id: StepId; step?: Step; said: React.ReactNode; children?: React.ReactNode }) {
  const notRun = React.useContext(NotRunWords);
  const { name } = STEPS[id];
  const pill = pillOf(id);
  if (step && !step.ran) return <p className="max-w-[60ch] text-sm text-fg-muted"><span className="font-semibold">{name}</span>: did not run. {step.reason && notRun[step.reason]}</p>;
  return (
    <div className="space-y-3">
      <div>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.9375rem] font-semibold">{name}{pill.term && <TermPill term={pill.term} explanation={pill.explanation} name={name} />}</p>
        <p className="max-w-[50ch] break-words text-[0.9375rem] text-fg-muted">{said}</p>
      </div>
      {children}
    </div>
  );
}
