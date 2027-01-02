"use client";

import * as React from "react";
import { intoView } from "@/components/citations/intoView";
import { WRAP } from "@/components/layout/wrap";
import { Passages } from "@/components/learn/words";
import { ChevronIcon } from "@/components/ui/icons";
import { RefMark } from "@/components/ui/Reference";
import { WhenNear } from "@/components/ui/WhenNear";
import type { ExampleDocument } from "@/lib/example/types";
import { citedPassages, splitCitations } from "@/lib/utils/citations";
import { cn } from "@/lib/utils/cn";
import { formatNumber } from "@/lib/utils/format";
import { allAnswered, sourcesOf, withTitles, type Answered } from "./answered";
import { arriving } from "./arriving";
import { useAsked } from "./asked";
import { Passage } from "./Passage";
import { QuestionLinks } from "./QuestionLinks";

/** Between two columns of the card there is a fine line, and between two rows where it is narrower. */
const COLUMN = "min-w-0 min-[56.3125rem]:px-7 min-[56.3125rem]:border-l min-[56.3125rem]:border-border";

type Thread = { ExampleThread: typeof import("./ExampleThread").ExampleThread; all: readonly Answered[] };

/** Kept for the page, once it has come. */
let here: Thread | null = null;

/** The steps that open: their code, and the answers with all of their steps. Both come when someone reaches for them. */
async function bring(): Promise<Thread> {
  const [{ ExampleThread }, all] = await Promise.all([import("./ExampleThread"), allAnswered()]);
  return (here = { ExampleThread, all });
}

/**
 * The product at work on the example: a question already asked, its real answer with the numbers of its sources, and the
 * sources as references. A number opens its passage at the foot of the card; the steps that made the answer open under it.
 */
export function Example({ documents, passages, children }: {
  documents: readonly ExampleDocument[];
  /** How many there are in all. */
  passages: number;
  /** The steps of the first question as the page is served with them (`ServedSteps`). They stand there until the ones that open have come. */
  children?: React.ReactNode;
}) {
  const { asked, turn, questions, coming, failed, ask } = useAsked();
  /** The passage that is open, and of which question: another one has passages of its own. */
  const [opened, setOpened] = React.useState<{ of: string; n: number } | null>(null);
  const open = opened?.of === asked.id ? opened.n : null;
  const [steps, setSteps] = React.useState(false);
  /** The steps that open: made the first time someone opens them, and then kept as they were left. */
  const [thread, setThread] = React.useState<Thread | null>(null);
  const [lost, setLost] = React.useState(false);
  const panel = React.useId();

  const sources = React.useMemo(() => sourcesOf(asked), [asked]);
  const cited = React.useMemo(() => citedPassages(asked.answer, sources.length), [asked, sources]);
  const told = React.useMemo(() => { const whole = thread?.all.find(({ id }) => id === asked.id); return whole && withTitles(whole, documents); }, [thread, asked, documents]);
  const titleOf = (id: string | null | undefined) => documents.find(({ doc_id }) => doc_id === id)?.title ?? "";

  /** What was pressed to open the passage on screen: its Close button goes with it, and the keyboard goes back there. */
  const opener = React.useRef<HTMLElement | null>(null);
  const show = (passage: number) => {
    opener.current = document.activeElement as HTMLElement | null;
    setOpened({ of: asked.id, n: passage });
  };
  const close = () => {
    setOpened(null);
    opener.current?.focus({ preventScroll: true });
  };
  React.useEffect(() => {
    if (!opened) return;
    const frame = window.requestAnimationFrame(() => intoView(document.getElementById(`passage-${opened.n}`), "nearest"));
    return () => window.cancelAnimationFrame(frame);
  }, [opened]);
  const press = (passage: number) => (open === passage ? setOpened(null) : show(passage));
  const reach = () => { if (!here) bring().catch(() => {}); }; // said when they are asked for
  const showSteps = () => {
    setLost(false);
    setSteps(!steps);
    if (here) return setThread(here);
    bring().then(setThread, (error: unknown) => {
      console.error("The steps of the example did not load.", error);
      setSteps(false);
      setLost(true);
    });
  };

  return (
    <section id="example" aria-label="The built-in example" tabIndex={-1} className={cn(WRAP, "mt-5 focus:outline-none")}>
      <div aria-busy={coming !== null || undefined} className="rounded-card bg-surface p-5 shadow-float dark:ring-1 dark:ring-border sm:px-[1.875rem] sm:pb-6 sm:pt-[1.5625rem]">
        <div aria-live="polite" className="grid gap-y-5 min-[56.3125rem]:gap-y-0 min-[56.3125rem]:grid-cols-[14.25rem_minmax(0,1fr)] xl:grid-cols-[14.25rem_minmax(0,1fr)_21.125rem]">
          <div key={`question ${turn}`} {...arriving(turn, 0, "min-w-0 min-[56.3125rem]:pr-7")}>
            <h2 className="text-2xl italic leading-[1.22] tracking-normal">{asked.question.replace(/ (?=\d)/g, "\u00a0")}</h2>
            <p className="mt-2.5 text-sm leading-[1.4] text-fg-muted">From the built-in example: four files, <Passages n={passages} />.</p>
          </div>
          <p key={`answer ${turn}`} dir="auto" {...arriving(turn, 1, cn(COLUMN, "font-display text-[1.03125rem] leading-[1.55] max-xl:min-[56.3125rem]:pr-0"))}>
            {inPrint(asked.answer, sources.length).map((part, i) => (typeof part === "string" ? part
              : <RefMark key={i} n={part} lit={open === part} onClick={() => press(part)} label={`Passage ${part}, ${titleOf(sources[part - 1].doc_id)}`} />))}
          </p>
          <div key={`sources ${turn}`} {...arriving(turn, 2, cn(COLUMN, "text-sm leading-[1.35] xl:-my-[0.4375rem] min-[56.3125rem]:pr-0 max-[56.25rem]:border-t max-[56.25rem]:border-border max-[56.25rem]:pt-2 max-xl:min-[56.3125rem]:col-start-2 max-xl:min-[56.3125rem]:pt-3"))}>
            <ol aria-label="Sources">
              {sources.map(({ doc_id, chunk_index }, i) => {
                const n = i + 1;
                return (
                  <li key={n} className="border-t border-border first:border-0">
                    <button type="button" aria-expanded={open === n} aria-controls={open === n ? `passage-${n}` : undefined} onClick={() => press(n)} className="group flex w-full items-center gap-2.5 rounded py-[0.4375rem] text-start [@media(pointer:coarse)]:min-h-11">
                      <span className="-ms-[3px] flex"><RefMark n={n} uncited={!cited.includes(n)} label={cited.includes(n) ? `Source ${n}` : `Source ${n}, not cited`} /></span>
                      <cite className={cn("min-w-0 font-display text-[0.96875rem] italic leading-[1.35] underline decoration-accent/50 decoration-1 underline-offset-4 group-hover:decoration-accent group-hover:decoration-2 group-aria-expanded:decoration-accent min-[25rem]:whitespace-nowrap", !cited.includes(n) && "text-fg-muted")}>{titleOf(doc_id)}</cite>
                      <span className="ml-auto whitespace-nowrap tabular-nums text-fg-muted">
                        passage {(chunk_index ?? 0) + 1}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
            {cited.length < sources.length && <p aria-hidden="true" className="pb-[0.4375rem] pt-1.5 text-[0.8125rem] text-fg-muted">Grey: found, but not cited.</p>}
          </div>
        </div>
        {open !== null && (
          <Passage
            key={`${asked.id} ${open}`} n={open} source={sources[open - 1]} asked={asked} cited={cited.includes(open)}
            document={documents.find(({ doc_id }) => doc_id === sources[open - 1].doc_id)} onClose={close}
          />
        )}
      </div>

      {failed && <p role="alert" className="mt-4 text-danger">That answer did not load. Check your connection and choose it again. If that does not help, load the page again.</p>}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-8 sm:px-[1.875rem]">
        <QuestionLinks label="Questions to try" questions={questions} chosen={coming ?? asked.id} onChoose={ask} />
        <button
          id={`${panel}-title`} type="button" aria-expanded={steps} aria-controls={panel} onClick={showSteps} onPointerEnter={reach} onFocus={reach}
          className="inline-flex min-h-11 items-center gap-2 rounded text-[0.9375rem] font-semibold text-accent-text decoration-1 underline-offset-4 hover:underline"
        >
          How this answer was made
          <ChevronIcon className={cn("transition-transform duration-200", steps && "rotate-180")} />
        </button>
      </div>
      {lost && <p role="alert" className="mt-2 text-danger sm:px-[1.875rem]">The steps did not load. Check your connection and press the button again. If that does not help, load the page again.</p>}
      <div id={panel} hidden={!steps} className="opens mt-4 sm:px-[1.875rem]">
        {thread && told ? <thread.ExampleThread labelledBy={`${panel}-title`} asked={told} turn={turn} onShow={show} /> : asked.id === questions[0].id && <WhenNear>{children}</WhenNear>}
      </div>
    </section>
  );
}

/**
 * An answer as a book prints it: the numbers of the sources before the stop that ends the sentence, close to its last
 * word, and an apostrophe for every straight one.
 */
export function inPrint(answer: string, passages: number): (string | number)[] {
  const parts = splitCitations(answer.replace(/(\p{L})'(?=\p{L})/gu, "$1’"), passages);
  const printed: (string | number)[] = [];
  let stop = "";
  parts.forEach((part, i) => {
    if (typeof part === "number") return void printed.push(part);
    const text = stop + part;
    stop = "";
    if (typeof parts[i + 1] !== "number") return void printed.push(text);
    stop = /[.,;:]$/.exec(text)?.[0] ?? "";
    printed.push(stop ? text.slice(0, -1) : text);
  });
  if (stop) printed.push(stop);
  return printed;
}
