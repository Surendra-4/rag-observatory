import * as React from "react";
import Link from "next/link";
import { TryIt } from "@/components/findings/TryIt";
import { ArrowRightIcon, ChevronIcon } from "@/components/ui/icons";
import { buttonClass } from "@/components/ui/Button";
import { chapterName, chapterPath, type ChapterSlug } from "@/lib/learn/addresses";
import { LEAVES_OUT, MEASURED_IN, TRY_IT, type Chapter } from "@/lib/learn/course";
import { toFinding } from "@/lib/learn/findings";
import type { Experiment } from "@/lib/learn/guide";
import { cn } from "@/lib/utils/cn";
import { experimentAnchor } from "../anchors";
import { InOrder, LABEL, Part } from "../Part";
import { SECTION } from "../SectionTitle";
import { experimentsOf } from "./experimentOf";
import { InBuild } from "./InBuild";
import { InEvaluate } from "./InEvaluate";
import { Say } from "./Say";
import { Tick } from "./Tick";

const TITLE = "font-display text-[1.625rem] leading-[1.15] tracking-[-0.01em] sm:text-[1.875rem]";

/**
 * What stands after the sections of every chapter: what measured it, what it leaves out, and one thing to do. Only the first
 * experiment stands open; the others fold away, at the addresses that they have always had.
 */
export function Closing({ chapter }: { chapter: Chapter }) {
  const { leavesOut, tryIt, build, evaluate, measured } = chapter;
  const [first, ...others] = experimentsOf(chapter);
  return (
    <>
      <section id={MEASURED_IN.id} tabIndex={-1} aria-labelledby="measured-title" className={cn(SECTION, "mt-16")}>
        <h2 id="measured-title" className={TITLE}>{MEASURED_IN.title}</h2>
        {measured.by.length > 0 && <ul className="mt-4 space-y-1">
          {measured.by.map((slug) => {
            const { href, label } = toFinding(slug);
            return <li key={slug}><Link href={href} className="link">{label}</Link></li>;
          })}
        </ul>}
        <p className="reading mt-3"><Say text={measured.not} /></p>
      </section>
      <section aria-labelledby="leaves-out" className="mt-12">
        <h2 id="leaves-out" className={TITLE}>{LEAVES_OUT}</h2>
        <p className="reading mt-4 text-fg-muted">{leavesOut.map((text, i) => <React.Fragment key={text}>{i > 0 && " "}<Say text={text} /></React.Fragment>)}</p>
      </section>
      <section id={TRY_IT.id} tabIndex={-1} aria-labelledby="try-title" className={cn(SECTION, "mt-16")}>
        <h2 id="try-title" className={TITLE}>{TRY_IT.title}</h2>
        <div className="mt-4 space-y-9">
          {first && <ToDo experiment={first} />}
          {"text" in tryIt && <div className="reading"><TryIt href={tryIt.href} label={tryIt.label} quiet={!first} inText={!!first}><Say text={tryIt.text} /></TryIt></div>}
          {others.length > 0 && (
            <details className="group max-w-[var(--measure)] border-b border-t border-border">
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 font-semibold text-accent-text underline-offset-4 hover:underline [&::-webkit-details-marker]:hidden">
                {others.length === 1 ? "One more experiment" : `${others.length} more experiments`}
                <ChevronIcon className="shrink-0 text-fg-muted transition-transform duration-200 group-open:rotate-180" />
              </summary>
              <div className="space-y-9 pb-6 pt-3">{others.map((experiment) => <ToDo key={experiment.id} experiment={experiment} />)}</div>
            </details>
          )}
          {/* Only of a site that does not know its server: see `courseFor`. */}
          {build && <InBuild><Say text={build} /></InBuild>}
          {evaluate && <InEvaluate><Say text={evaluate} /></InEvaluate>}
        </div>
      </section>
    </>
  );
}

/** An experiment of the lab guide, at the address it has always had. */
function ToDo({ experiment: { id, title, learn, steps, notice, room } }: { experiment: Experiment }) {
  const anchor = experimentAnchor(id);
  return (
    <section id={anchor} tabIndex={-1} aria-labelledby={`${anchor}-title`} className={cn(SECTION, "max-w-[var(--measure)] space-y-4")}>
      <div>
        <h3 id={`${anchor}-title`} className="font-display text-[1.375rem] leading-snug tracking-[-0.005em]">{title}</h3>
        <p className="mt-1.5 text-[1.125rem] font-medium leading-relaxed">{learn}</p>
      </div>
      <Part title="What to do"><InOrder steps={steps} /></Part>
      <div className="reading"><TryIt quiet href={room.href} label={`Go to ${room.name}`}><span className={LABEL}>What to notice. </span>{notice}</TryIt></div>
      <Tick id={id} />
    </section>
  );
}

/** The one way on, to the chapter after; the last leads back to the contents. The chapter before is a quiet link beside it. */
export function OnWards({ before, after }: { before?: ChapterSlug; after?: ChapterSlug }) {
  return (
    <nav aria-label="Chapters" className="mt-16 flex flex-col items-start gap-y-3 border-t border-accent pt-6 sm:flex-row-reverse sm:items-center sm:justify-between sm:gap-x-10">
      <Link href={after ? chapterPath(after) : "/learn"} className={buttonClass({ size: "lg" }, "whitespace-normal py-2 text-center max-sm:w-full")}>
        {after ? `Next: ${chapterName(after)}` : "All chapters"}
        <ArrowRightIcon />
      </Link>
      {before && <Link href={chapterPath(before)} className="inline-flex min-h-11 items-baseline gap-2 rounded text-fg-muted underline-offset-4 hover:text-fg hover:underline"><ArrowRightIcon className="relative top-0.5 rotate-180" /><span className="sr-only">Before this: </span>{chapterName(before)}</Link>}
    </nav>
  );
}
