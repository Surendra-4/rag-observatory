import * as React from "react";
import Link from "next/link";
import { Figure } from "@/components/ui/Figure";
import { Term, TermPill } from "@/components/ui/Term";
import { stageHref } from "@/lib/learn/rooms";
import { STEPS, type StepId } from "@/lib/learn/steps";
import { termOf } from "@/lib/learn/terms";
import { cn } from "@/lib/utils/cn";
import { stepAnchor } from "../anchors";
import { CUTTING_CAPTION, CuttingDrawing } from "../drawings/CuttingDrawing";
import { ALL_WORDS, Helped } from "../words";
import { MERGE_CAPTION, MergeDrawing } from "../drawings/MergeDrawing";
import { LABEL, Part, SeeLink } from "../Part";
import { SECTION } from "../SectionTitle";
import { seeStep } from "../see";
import { FactsHere } from "./FactsHere";
import { BESIDE } from "./sizes";

/** The figure of a step, where it has one. */
export const FIGURES: Partial<Record<StepId, { caption: string; Drawing: () => React.ReactNode }>> = {
  cut: { caption: CUTTING_CAPTION, Drawing: CuttingDrawing },
  merge: { caption: MERGE_CAPTION, Drawing: MergeDrawing },
};

/**
 * A step of this site's own pipeline inside a chapter, in the words that the rooms have for it too, and at the address it had
 * when "How it works" was one page. In the margin stand its numbers here and the words that go with it.
 */
export function StepHere({ id }: { id: StepId }) {
  const { name, term, words, what, how, setting, look, leftOut, stage } = STEPS[id];
  const anchor = stepAnchor(id);
  const usual = termOf(term);
  const figure = FIGURES[id];
  return (
    <section id={anchor} tabIndex={-1} aria-labelledby={`${anchor}-title`} className={cn(SECTION, "border-b border-t border-b-border border-t-accent py-6", BESIDE)}>
      <div className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 id={`${anchor}-title`} className="font-display text-[1.375rem] leading-snug tracking-[-0.005em]">On this site: {name}</h3>
          {!name.toLowerCase().endsWith(usual.term.toLowerCase()) && <TermPill {...usual} name={name} />}
        </div>
        <p className="max-w-[var(--measure)] text-[1.125rem] font-medium leading-relaxed"><Helped text={what} words={ALL_WORDS} /></p>
        <p className="reading">{how}</p>
        {figure && <Figure caption={figure.caption} className="py-3"><figure.Drawing /></Figure>}
        <Part title="Setting" runIn><p>{stage ? <ToStage stage={stage}>{setting}</ToStage> : setting}</p></Part>
        {leftOut && <Part title="When it is left out" runIn><p>{leftOut}</p></Part>}
        <div>
          <Part title="Try this" runIn><p>Look at {look.charAt(0).toLowerCase()}{look.slice(1)}</p></Part>
          <SeeLink {...seeStep(id)} />
        </div>
      </div>
      <div className="min-w-0 max-w-[var(--measure)] space-y-6 text-[0.9375rem] leading-normal max-lg:mt-6">
        <FactsHere id={id} />
        <div>
          <p className={cn(LABEL, "mb-1.5")}>Words to know</p>
          <ul className="space-y-1.5">{words.map((word) => <li key={word}><Term {...termOf(word)} /></li>)}</ul>
        </div>
      </div>
    </section>
  );
}

/** A text that names Build, with the way to the stage there that it speaks of. */
function ToStage({ stage, children: text }: { stage: string; children: string }) {
  const at = text.lastIndexOf("Build");
  return <>{text.slice(0, at)}<Link href={stageHref(stage)} prefetch={false} className="link">Build</Link>{text.slice(at + "Build".length)}</>;
}
