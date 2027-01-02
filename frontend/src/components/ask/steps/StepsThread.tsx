"use client";

import * as React from "react";
import { Held } from "@/components/ui/Arrow";
import { FileName } from "@/components/files/FileName";
import { intoView } from "@/components/citations/intoView";
import { Button } from "@/components/ui/Button";
import { ArrowRightIcon, ChevronIcon } from "@/components/ui/icons";
import { Thread, ThreadStep } from "@/components/ui/Thread";
import { TermPill } from "@/components/ui/Term";
import type { AskMetrics } from "@/lib/api";
import type { RankedList } from "@/lib/api/steps";
import { STEPS, TIMINGS_WITHHELD } from "@/lib/learn/steps";
import { cn } from "@/lib/utils/cn";
import { AnswerDetail, PromptDetail } from "./answerDetails";
import { countOf, linesOf, rowsOf, standingOf, type Line, type Making, type ThreadStepId } from "./making";
import { NotUsed, OwnSetting, OwnStep, SET_IN_BUILD, saysOf, withOwnRows } from "./ofAPipeline";
import type { Shown } from "./passages";
import { QuestionMap } from "./QuestionMap";
import { MeaningSearchDetail, MergeDetail, QuestionDetail, SecondReadingDetail, SentOnDetail, WordSearchDetail } from "./searchDetails";
import { isThrough, ofAnotherCut, reasonsIn } from "./throughAPipeline";
import { HowItWorks, Notes, NotRunWords } from "./words";

/** What a step holds when it is opened. Null for one that did not run, or has not come yet. `onMap` is for `MeaningSearchDetail`. */
export function detailOf(id: ThreadStepId, shown: Shown & { steps: NonNullable<Making["steps"]> }, metrics: AskMetrics | null, onMap?: (list: RankedList) => React.ReactNode): React.ReactNode {
  const { steps } = shown;
  switch (id) {
    case "question": return <QuestionDetail question={steps.question} />;
    case "meaning_search": return steps.meaning_search.ran ? <MeaningSearchDetail {...shown} onMap={onMap} /> : null;
    case "word_search": return steps.word_search.ran ? <WordSearchDetail {...shown} /> : null;
    case "merge": return steps.merge.ran ? <MergeDetail {...shown} /> : null;
    case "second_reading": return steps.second_reading.ran ? <SecondReadingDetail {...shown} /> : null;
    case "sent_on": return steps.sent_on.ran ? <SentOnDetail {...shown} /> : null;
    case "prompt": return steps.prompt?.ran ? <PromptDetail prompt={steps.prompt} steps={steps} /> : null;
    case "answer": return steps.answer?.ran ? <AnswerDetail answer={steps.answer} prompt={steps.prompt} metrics={metrics} /> : null;
  }
}

/** The name of a file does not break at its hyphens, and one in another script does not turn the rest of the line around. */
const lineWithName = ({ said, parts }: Line): React.ReactNode => (parts ? <>{parts[0]}<FileName name={parts[1]} />{parts[2]}</> : said);

/**
 * How an answer was made, while it is being made and after: the question as it was searched for, then the steps as a plain
 * numbered list. One that did not run is a line with its reason, and one that is still to come opens once it has.
 */
export function StepsThread({ title = "Step by step", searchOnly, metrics = null, onShow, onOpen, walk, summary, after, ...making }: Making & {
  title?: string;
  searchOnly?: boolean;
  metrics?: AskMetrics | null;
  /** Brings the numbered entry of a kept passage into view. */
  onShow?: (passage: number) => void;
  /** Called when someone opens or closes a step. */
  onOpen?: (open: boolean) => void;
  /** To be read through from the top: the first step is open, and each open one leads to the next. */
  walk?: boolean;
  /** The counts of the whole of it, in a line. */
  summary?: React.ReactNode;
  /** What stands under the last step. */
  after?: React.ReactNode;
}) {
  const { steps, question } = making;
  const lines = linesOf(making);
  const heading = React.useId();
  const onMap = steps && !ofAnotherCut(steps) ? (list: RankedList) => <QuestionMap step={steps.meaning_search} list={list} /> : undefined;
  const inside = (id: ThreadStepId) => steps && lines[id].status !== "skipped" && detailOf(id, { steps, onShow }, metrics, onMap);
  const became = inside("question");
  const rows = withOwnRows(rowsOf(searchOnly), steps).map((row) => (typeof row === "string" ? row : { ...row, told: row.parts.map((part) => ({ part, detail: inside(part) })) }));
  /** Whether there is something to open in it. A stage of a pipeline of one's own says so itself. */
  const opens = (row: (typeof rows)[number]) => typeof row === "string" || row.told.some(({ detail }) => detail);
  const first = rows.findIndex((row) => typeof row !== "string" && opens(row));
  return (
    <div>
      <h2 id={heading} className={TITLE}>{title}</h2>
      <Asked question={question} line={lines.question} onOpen={onOpen}>{became && <NotRunWords.Provider value={reasonsIn(steps!)}>{became}</NotRunWords.Provider>}</Asked>
      {summary && <p className="mb-3 text-pretty text-sm tabular-nums text-fg-muted">{summary}</p>}
      <Thread labelledBy={heading} remember="answer">
        {rows.map((row, i) => {
          if (typeof row === "string") return <OwnStep key={row} id={row} n={i + 1} steps={steps!} onOpen={onOpen} />;
          const { id, parts, told } = row;
          const standing = standingOf(row, lines);
          // An answer that stops early says so here too.
          const early = id === "answer" && steps?.answer?.ended !== "complete" && lines.answer.status === undefined && lines.answer.said;
          const next = walk ? rows.slice(i + 1).find(opens) : undefined;
          return (
            <ThreadStep key={id} id={id} n={i + 1} name={STEPS[id].name} status={standing.status} result={standing.status ? standing.said : early || (steps && countOf(id, steps))} onOpenChange={onOpen} defaultOpen={walk && i === first}>
              {told.some(({ detail }) => detail) && (
                <>
                  <div className="space-y-7">
                    {told.map(({ part, detail }) => <Part key={part} id={part} line={lines[part]} titled={parts.length > 1} steps={steps}>{detail}</Part>)}
                  </div>
                  {next && <NextStep name={typeof next === "string" ? undefined : STEPS[next.id].name} />}
                </>
              )}
            </ThreadStep>
          );
        })}
      </Thread>
      {after}
      <NotUsed steps={steps} className="mt-3 text-pretty text-[0.8125rem] leading-5 text-fg-muted" />
      {steps?.timings === "withheld" && <p className="mt-3 text-pretty text-[0.8125rem] leading-5 text-fg-muted">{TIMINGS_WITHHELD}</p>}
    </div>
  );
}

/** In an open step: on to the next one that opens, brought to the top. It stays in sight at the foot while this one is read. */
function NextStep({ name }: { name?: string }) {
  const own = React.useRef<HTMLDivElement>(null);
  const go = () => {
    let next = own.current?.closest("li")?.nextElementSibling;
    while (next && !next.querySelector(".thread-toggle")) next = next.nextElementSibling;
    const toggle = next?.querySelector<HTMLButtonElement>(".thread-toggle");
    if (!next || !toggle) return;
    if (toggle.getAttribute("aria-expanded") === "false") toggle.click();
    toggle.focus({ preventScroll: true });
    // Once it has its height, or there may be nothing yet to scroll by.
    const step = next;
    window.setTimeout(() => intoView(step, "start"), 280);
  };
  return (
    // As low as the panel goes: it has room under its last line (AskPage), and the words would show there below the button.
    <div ref={own} className="sticky -bottom-8 flex justify-end bg-bg py-2">
      <Button variant="secondary" size="sm" onClick={go}>Next step{name && `: ${name}`}<ArrowRightIcon /></Button>
    </div>
  );
}

/** The title of what the panel shows. */
export const TITLE = "text-balance font-display text-[1.625rem] leading-8 tracking-[-0.012em]";

/** The question, above the steps, since all of them go by it. Pressing it shows what became of it before it was searched for. */
function Asked({ question, line, onOpen, children }: { question: string; line: Line; onOpen?: (open: boolean) => void; children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const [made, setMade] = React.useState(false);
  const said = (
    <span className="min-w-0">
      <span className="sr-only">The question: </span>
      <bdi dir="auto" className="font-display text-base italic leading-6 text-fg-muted">{question}</bdi>
      {/* Next to the question, where there is something to open. */}
      {children && <Held><ChevronIcon className="ms-1.5 inline-block align-[-0.2em] text-accent-text transition-transform group-open:rotate-180" /></Held>}
      {line.status !== "running" && line.said && <span className="block break-words text-sm leading-5 text-fg-muted">{lineWithName(line)}</span>}
    </span>
  );
  if (!children) return <p className="mb-3 mt-0.5 flex">{said}</p>;
  return (
    <details className="group mb-3 mt-0.5" open={open}>
      <summary
        className="!flex w-full items-start hover:bg-accent/[0.05] hover:[&_bdi]:text-fg"
        onClick={(e) => { e.preventDefault(); setMade(true); setOpen(!open); onOpen?.(!open); }}
      >
        {said}
      </summary>
      {made && <div className="pb-4 pt-4"><Part id="question" line={line} steps={null}>{children}</Part></div>}
    </details>
  );
}

/** What one step did: what came of it in a line, what such a step is for, and all of it. Help is one press away. */
function Part({ id, line, titled, steps, children }: {
  id: ThreadStepId;
  line: Line;
  /** For one of several under one row: its own name, and how it stands. */
  titled?: boolean;
  steps: Making["steps"];
  children: React.ReactNode;
}) {
  const { name } = STEPS[id];
  const { what, pill } = saysOf(id, steps);
  const title = React.useId();
  return (
    <div role={titled ? "group" : undefined} aria-labelledby={titled ? title : undefined} className="space-y-4">
      <div className="text-[0.9375rem] leading-[1.4375rem]">
        {titled && <h4 id={title} className="text-base font-semibold leading-6">{name}</h4>}
        {id !== "question" && (line.said || line.status === "skipped") && (
          <p className={cn("break-words", line.status === "failed" && "text-danger")}>{line.status === "skipped" ? "Did not run. " : line.status === "failed" && "Failed. "}{lineWithName(line)}</p>
        )}
        <p className="text-fg-muted">{what}{pill.term && <> <TermPill term={pill.term} explanation={pill.explanation} name={name} /></>}</p>
      </div>
      {children}
      {children && (
        <details className="text-[0.9375rem]">
          <summary className="relative text-sm font-semibold text-fg-muted before:absolute before:-inset-x-2 before:-inset-y-2.5 hover:text-fg">Its setting, and one thing to try<ChevronIcon /></summary>
          <div className="space-y-3 pt-3">{isThrough(steps) && SET_IN_BUILD.has(id) ? <OwnSetting id={id} /> : <Notes id={id} />}<HowItWorks id={id} /></div>
        </details>
      )}
    </div>
  );
}
