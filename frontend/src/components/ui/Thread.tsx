"use client";

import * as React from "react";
import { cn } from "@/lib/utils/cn";
import { Held } from "./Arrow";
import { Button } from "./Button";
import { CheckIcon, ChevronIcon, MinusIcon, ProblemIcon } from "./icons";
import { Numeral } from "./Numeral";
import { Swap } from "./Swap";
import { TermPill, type Explanation } from "./Term";

/** Which steps are open, by id. A step that is not in here is as its `defaultOpen` says. */
type Choices = Readonly<Record<string, boolean>>;

/** Browser storage: rag_steps_<remember>. */
const PREFIX = "rag_steps_";

function recall(key: string): Choices {
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(PREFIX + key) ?? "{}");
    if (!kept || typeof kept !== "object") return {};
    return Object.fromEntries(Object.entries(kept).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"));
  } catch {
    return {}; // no storage in this browser, or not ours to read
  }
}

function keep(key: string, choices: Choices) {
  try {
    window.localStorage.setItem(PREFIX + key, JSON.stringify(choices));
  } catch {
    // It lasts as long as the page, then.
  }
}

/** A step that can open, as the thread sees it: for "Expand all steps". */
interface Openable {
  open: boolean;
  set: (open: boolean) => void;
}

const ThreadContext = React.createContext<{
  level: 2 | 3;
  choices: Choices;
  choose: (id: string, open: boolean) => void;
  join: (id: string, step: Openable) => () => void;
} | null>(null);

/**
 * What the machine did, as a plain numbered list. Every "inside the machine" part of the product is one of these. A step is
 * one line until it is pressed, and then opens in place.
 */
export function Thread({ title, titleHidden, labelledBy, large, description, each = "step", level = 2, remember, children, className }: ({
  title: string;
  /** For a page whose own heading already says it. Screen readers still hear it. */
  titleHidden?: boolean;
  labelledBy?: undefined;
} | {
  /** The id of the heading right above it, where the page has one that is all the title it needs. */
  labelledBy: string;
  title?: undefined;
  titleHidden?: undefined;
}) & {
  /** For a thread that is a chapter of its page: its title is as large as that of any other chapter. */
  large?: boolean;
  description?: React.ReactNode;
  /** What one of them is called, where it is no step: "stage". */
  each?: string;
  /** The heading level of the title; the steps are one below it. */
  level?: 2 | 3;
  /** Keeps which steps are open in this browser, under this name: "answer", "file". */
  remember?: string;
  children: React.ReactNode;
  className?: string;
}) {
  const titleId = React.useId();
  const [choices, setChoices] = React.useState<Choices>({});
  const latest = React.useRef(choices);
  const [steps, setSteps] = React.useState<ReadonlyMap<string, Openable>>(new Map());

  // After the first render, which has to match what the server sent; before the first paint.
  React.useLayoutEffect(() => {
    if (!remember) return;
    latest.current = recall(remember);
    setChoices(latest.current);
  }, [remember]);

  const choose = React.useCallback((id: string, open: boolean) => {
    latest.current = { ...latest.current, [id]: open };
    setChoices(latest.current);
    if (remember) keep(remember, latest.current);
  }, [remember]);
  const join = React.useCallback((id: string, step: Openable) => {
    setSteps((all) => new Map(all).set(id, step));
    return () => setSteps((all) => { const rest = new Map(all); rest.delete(id); return rest; });
  }, []);
  const thread = React.useMemo(() => ({ level, choices, choose, join }), [level, choices, choose, join]);

  const allOpen = steps.size > 0 && [...steps.values()].every((step) => step.open);
  const Title = `h${level}` as const;
  const titled = title !== undefined;
  return (
    <div className={cn("thread", className)}>
      {/* On a phone the title keeps a line of its own, and what opens the steps goes right above them. */}
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        {titled && (
          <Title
            id={titleId}
            className={titleHidden ? "sr-only" : cn("mb-2 min-w-0 font-display leading-tight", large ? "text-[1.75rem] tracking-[-0.012em] sm:text-[2rem]" : level === 2 ? "text-[1.625rem] tracking-[-0.012em]" : "text-xl")}
          >
            {title}
          </Title>
        )}
        {(steps.size > 1 || (titled && !titleHidden && React.Children.toArray(children).length > 1)) && (
          // Beside a title it has its room before there are two steps that can open, or the steps would move when it comes.
          // Without one that room would be an empty line.
          <Button
            variant="secondary" size="sm" onClick={() => steps.forEach((step) => step.set(!allOpen))}
            className={cn("order-last mb-2 ms-auto [@container(min-width:26rem)]:order-none", steps.size < 2 && "invisible")}
          >
            <Swap end show={allOpen ? "close" : "open"} labels={{ open: `Expand all ${each}s`, close: `Collapse all ${each}s` }} />
          </Button>
        )}
        {description && <div className="basis-full"><p className="mb-3 max-w-[50ch] text-fg-muted">{description}</p></div>}
      </div>
      <ol aria-labelledby={labelledBy ?? titleId} className="thread-steps">
        <ThreadContext.Provider value={thread}>{children}</ThreadContext.Provider>
      </ol>
    </div>
  );
}

/**
 * How the work of a step stands. Leave it out where nothing is being waited for: a finished answer read later
 * is only steps, and needs no ticks.
 */
export type StepStatus = "waiting" | "running" | "done" | "skipped" | "failed";

/** Before the line of a step: a mark, and the same in words. Words that cannot be guessed from the mark are shown. */
const STANDINGS: Record<StepStatus, { mark: React.ReactNode; look: string; words: string; shown?: boolean }> = {
  waiting: { mark: <span className="h-2.5 w-2.5 rounded-full border border-dashed border-border-strong" />, look: "", words: "Not started." },
  running: { mark: <span className="thread-spinner" />, look: "text-fg", words: "Running." },
  done: { mark: <CheckIcon />, look: "text-success", words: "Done." },
  skipped: { mark: <MinusIcon />, look: "", words: "Did not run.", shown: true },
  failed: { mark: <ProblemIcon />, look: "text-danger", words: "Failed.", shown: true },
};

/**
 * One step of a `Thread`. Without `children` it has nothing to open and is only a line. What is inside is made
 * the first time the step opens, and stays as it was left when it closes. A `fixed` one shows it always.
 */
export function ThreadStep({ id, anchor, n, name, term, explanation, result, status, standing: own, about, children, fixed, open: controlled, defaultOpen = false, onOpenChange }: {
  /** Its own name within the thread, by which it is remembered: "word-search". */
  id: string;
  /** Its address on the page: "step-merge" for /learn/search#step-merge. Whoever is sent there lands on the step, which takes the focus. */
  anchor?: string;
  n: number;
  name: string;
  term?: string;
  /** What pressing the term shows. */
  explanation?: Explanation;
  /** One line. What it produced ("12 passages, best from handbook.pdf"), what it is doing, or why it did not run. */
  result?: React.ReactNode;
  status?: StepStatus;
  /** How it stands, in place of "Did not run." or "Failed.", where other words are truer: "Stopped." They are always shown. */
  standing?: string;
  /** One or two sentences that explain the step, read first when it opens. */
  about?: React.ReactNode;
  children?: React.ReactNode;
  /** What is inside stands there for good, under the line of the step, and nothing opens: for what to do, not for what was done. */
  fixed?: boolean;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const thread = React.useContext(ThreadContext);
  if (!thread) throw new Error("A ThreadStep goes inside a Thread.");
  const { choose, join, level } = thread;
  const panelId = React.useId();
  const resultId = React.useId();
  const opens = !fixed && (children != null && children !== false || about != null);
  const open = opens && (controlled ?? thread.choices[id] ?? defaultOpen);
  // Made on first opening, then kept.
  const [made, setMade] = React.useState(open);
  if (open && !made) setMade(true);
  // Only what someone presses moves: a step that was left open is simply open when the page comes up.
  const [pressed, setPressed] = React.useState(false);

  const set = (next: boolean) => {
    if (next === open) return;
    setPressed(true);
    if (controlled === undefined) choose(id, next);
    onOpenChange?.(next);
  };
  const latestSet = React.useRef(set);
  React.useLayoutEffect(() => { latestSet.current = set; });
  // Before the first paint, so that "Expand all steps" cannot come late and push the steps down.
  React.useLayoutEffect(() => (opens ? join(id, { open, set: (next) => latestSet.current(next) }) : undefined), [id, opens, open, join]);

  const Name = `h${level + 1}` as "h3" | "h4";
  const standing = status && STANDINGS[status];
  const line = result ?? (status === "running" ? "Working" : null);
  return (
    <li
      // Under 1280px the page stops further below its header, and the end of the step before would show there, cut in half.
      id={anchor} tabIndex={anchor ? -1 : undefined} className={cn("thread-step", anchor && "focus:outline-none max-xl:-scroll-mt-2")}
      data-open={open || undefined} data-status={status}
    >
      <Numeral n={n} className="thread-node" />
      <div className="min-w-0">
        <div className="thread-head">
          {/* The name and, at the other end, the result. It begins at the top of its row, however many lines it takes: the number is there too. */}
          <div className="thread-line self-start">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
              <Name className="min-w-0 break-words font-semibold leading-6">
                {opens ? (
                  <button type="button" aria-expanded={open} aria-controls={panelId} aria-describedby={line || standing ? resultId : undefined} onClick={() => set(!open)} className="thread-toggle">
                    {name}
                    {/* Next to the words, where the eye is: it says that the line opens. */}
                    <Held><ChevronIcon className={cn("ms-1.5 inline-block align-[-0.2em] text-accent-text transition-transform duration-200", open && "rotate-180")} /></Held>
                  </button>
                ) : name}
              </Name>
              {term && <TermPill name={name} term={term} explanation={explanation} />}
            </div>
            {(line || standing) && (
              <p id={resultId} className="thread-result flex gap-1.5">
                {standing && <span aria-hidden="true" className={cn("grid h-[1lh] w-5 shrink-0 place-items-center", standing.look)}>{standing.mark}</span>}
                <span className="min-w-0">
                  {standing && <><span className={standing.shown || own ? cn("font-semibold", standing.look) : "sr-only"}>{own ?? standing.words}</span>{" "}</>}
                  {line}
                </span>
              </p>
            )}
          </div>
          {fixed && children && <div className="thread-fixed">{children}</div>}
        </div>
        {opens && (
          <div id={panelId} hidden={!open} data-moves={pressed || undefined} className="thread-panel">
            {/*
              * What crops the step while it opens would crop focus rings too, so it is as much wider on each side as they are.
              * It clips and does not hide: only then does what is sticky in the step stick to the window.
              */}
            <div className="-mx-1 min-h-0 min-w-0 overflow-clip px-1">
              <div className="space-y-5 pb-7 pt-0.5">
                {made && <>{about != null && <div className="max-w-[50ch] text-pretty">{about}</div>}{children}</>}
              </div>
            </div>
          </div>
        )}
      </div>
    </li>
  );
}

/** A named part of an open step: what went in, what came out, the setting that steers it. */
export function StepPart({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-4">
        <p className="text-sm font-semibold">{title}</p>
        {aside && <div className="text-sm text-fg-muted">{aside}</div>}
      </div>
      {children}
    </div>
  );
}
