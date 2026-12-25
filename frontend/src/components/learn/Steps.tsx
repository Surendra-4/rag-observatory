"use client";

import * as React from "react";
import { pillOf } from "@/components/ask/steps/words";
import { Term } from "@/components/ui/Term";
import type { GlossaryId } from "@/lib/learn/glossary";
import { STEPS, type StepId } from "@/lib/learn/steps";
import { termOf } from "@/lib/learn/terms";
import { cn } from "@/lib/utils/cn";
import { figureNumber, stepAnchor } from "./anchors";
import { Chapter, OpenAll } from "./Chapter";
import { Cutting } from "./drawings/Cutting";
import { FigureNumber } from "./drawings/Picture";
import styles from "./learn.module.css";
import { Lesson } from "./Lesson";
import { MeasuredHere } from "./MeasuredHere";
import { MergeExample } from "./MergeExample";
import { LABEL, Part, SeeLink, signUpFor, type Way } from "./Part";
import { ServerFacts, type Server } from "./ServerFacts";
import { useOpened, type Arrival } from "./useArrival";

/** The home page answers a question for everyone, with every step of the answer. */
const EXAMPLE: Way = { href: "/#example", text: "See it in an example" };

const PASSAGES = { own: { href: "/files", text: "See your passages" }, visitor: signUpFor("/files", "Sign up to see your own passages") };
const VECTORS = { own: { href: "/indexes", text: "See your vectors" }, visitor: signUpFor("/indexes", "Sign up to see your own vectors") };
const ANSWERS = { own: { href: "/ask", text: "Ask and open the steps" }, visitor: EXAMPLE };

/** Where a step can be seen at work. Those of an answer are all opened on Ask. */
const SEE: Partial<Record<StepId, { own: Way; visitor: Way }>> = {
  read: PASSAGES, cut: PASSAGES, embed: VECTORS, store: PASSAGES, question_vector: { ...VECTORS, visitor: EXAMPLE },
};

/** The one figure of each half. */
const FIGURES: Partial<Record<StepId, () => React.ReactNode>> = { cut: Cutting, merge: MergeExample };

/** One half of the pipeline as a chapter, every step open until the reader closes it. */
export const Steps = React.memo(function Steps({ section, line, steps, server, arrival }: { section: "file" | "question"; line?: string; steps: readonly StepId[]; server: Server; arrival: Arrival }) {
  const [open, set] = useOpened(section, steps, steps, stepAnchor, arrival);
  const allOpen = open.length === steps.length;
  return (
    <Chapter id={section} line={line} action={<OpenAll what="step" open={allOpen} onPress={() => steps.forEach((id) => set(id, !allOpen))} />}>
      <ol>
        {steps.map((id, i) => <Station key={id} id={id} n={i + 1} server={server} open={open.includes(id)} onOpenChange={(on) => set(id, on)} />)}
      </ol>
    </Chapter>
  );
});

function Station({ id, n, server, open, onOpenChange }: { id: StepId; n: number; server: Server; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { name, words, what, how, setting, look, leftOut } = STEPS[id];
  const Figure = FIGURES[id];
  return (
    <Lesson {...pillOf(id)} anchor={stepAnchor(id)} n={n} name={name} lead={what} open={open} onOpenChange={onOpenChange}>
      <p className="reading">{how}</p>
      {Figure && <FigureNumber.Provider value={figureNumber(stepAnchor(id))}><Figure /></FigureNumber.Provider>}
      <Part title="Setting" runIn><p>{setting}</p></Part>
      <div className={cn(styles.side, "space-y-6")}>
        <ServerFacts id={id} server={server} />
        <Words ids={words} />
      </div>
      {leftOut && <Part title="When it is left out" runIn><p>{leftOut}</p></Part>}
      <MeasuredHere id={id} />
      <TryThis id={id} look={look} />
    </Lesson>
  );
}

/** What to look at, and the way to the room where it is seen. */
function TryThis({ id, look }: { id: StepId; look: string }) {
  return (
    <div className="border-t border-border pt-3.5">
      <Part title="Try this" runIn><p>Look at {look.charAt(0).toLowerCase()}{look.slice(1)}</p></Part>
      <SeeLink {...(SEE[id] ?? ANSWERS)} />
    </div>
  );
}

/** Other words that come up here, each with its explanation one press away. */
function Words({ ids }: { ids: readonly GlossaryId[] }) {
  return (
    <div>
      <p className={cn(LABEL, "mb-1.5")}>Words to know</p>
      <ul className="space-y-1.5">{ids.map((id) => <li key={id}><Term {...termOf(id)} /></li>)}</ul>
    </div>
  );
}
