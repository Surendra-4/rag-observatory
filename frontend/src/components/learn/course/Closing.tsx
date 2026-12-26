import * as React from "react";
import Link from "next/link";
import { TryIt } from "@/components/findings/TryIt";
import { ArrowRightIcon } from "@/components/ui/icons";
import { POSTS } from "@/content/findings";
import { firstSentence, plainText } from "@/lib/findings/text";
import { chapterName, chapterPath, type ChapterSlug } from "@/lib/learn/addresses";
import { LEAVES_OUT, MEASURED_IN, TRY_IT, type Chapter } from "@/lib/learn/course";
import { toFinding } from "@/lib/learn/findings";
import type { Experiment } from "@/lib/learn/guide";
import { serverAsBuilt } from "@/lib/serverAsBuilt";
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

/** What stands after the sections of every chapter: what it leaves out, where to try it, and what measured it. */
export function Closing({ chapter }: { chapter: Chapter }) {
  const { leavesOut, tryIt, build, evaluate, measured } = chapter;
  // The browser asks the server whether it has the rooms, but what it is not to say would be in the page all the same. So where the build knows that there are none, it is left out here.
  const mayHaveRooms = serverAsBuilt()?.hasPipelines !== false;
  return (
    <>
      <section aria-labelledby="leaves-out" className="mt-16">
        <h2 id="leaves-out" className={TITLE}>{LEAVES_OUT}</h2>
        <ul className="reading mt-4 list-disc space-y-2 ps-6 marker:text-fg-muted">{leavesOut.map((text) => <li key={text} className="ps-1.5"><Say text={text} /></li>)}</ul>
      </section>
      <section id={TRY_IT.id} tabIndex={-1} aria-labelledby="try-title" className={cn(SECTION, "mt-16")}>
        <h2 id="try-title" className={TITLE}>{TRY_IT.title}</h2>
        <div className="mt-4 space-y-9">
          {experimentsOf(chapter).map((experiment) => <ToDo key={experiment.id} experiment={experiment} />)}
          {"text" in tryIt && <div className="reading"><TryIt href={tryIt.href} label={tryIt.label}><Say text={tryIt.text} /></TryIt></div>}
          {mayHaveRooms && build && <InBuild><Say text={build} /></InBuild>}
          {mayHaveRooms && evaluate && <InEvaluate><Say text={evaluate} /></InEvaluate>}
        </div>
      </section>
      <section id={MEASURED_IN.id} tabIndex={-1} aria-labelledby="measured-title" className={cn(SECTION, "mt-16")}>
        <h2 id="measured-title" className={TITLE}>{MEASURED_IN.title}</h2>
        {measured.by.length > 0 && <ul className="mt-5 max-w-[var(--measure)] divide-y divide-border border-b border-t border-b-border border-t-accent">
          {measured.by.map((slug) => {
            const { answer, results } = POSTS.find((post) => post.slug === slug)!;
            const { href, label } = toFinding(slug);
            return <li key={slug} className="py-4"><Link href={href} className="link font-semibold">{label}</Link><p className="mt-1 leading-relaxed">{plainText(firstSentence(answer), results.facts)}</p></li>;
          })}
        </ul>}
        <p className="reading mt-4"><Say text={measured.not} /></p>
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
      <div className="reading"><TryIt href={room.href} label={`Go to ${room.name}`}><span className={LABEL}>What to notice. </span>{notice}</TryIt></div>
      <Tick id={id} />
    </section>
  );
}

/** The way to the chapter before and the one after. The last leads back to the contents. */
export function OnWards({ before, after }: { before?: ChapterSlug; after?: ChapterSlug }) {
  return (
    <nav aria-label="Chapters" className="mt-16 flex flex-wrap items-baseline justify-between gap-x-10 gap-y-3 border-t border-accent pt-6">
      <Link href={after ? chapterPath(after) : "/learn"} className="group order-last inline-flex min-h-11 items-baseline gap-2.5 rounded">
        <span className="text-fg-muted">Next</span>
        <span className="font-display text-xl text-accent-text underline decoration-accent/40 decoration-1 underline-offset-[5px] group-hover:decoration-accent">{after ? chapterName(after) : "All chapters"}</span>
        <ArrowRightIcon className="relative top-0.5 text-accent-text transition-transform duration-200 group-hover:translate-x-1" />
      </Link>
      {before && <Link href={chapterPath(before)} className="inline-flex min-h-11 items-baseline gap-2 rounded text-fg-muted underline-offset-4 hover:text-fg hover:underline"><ArrowRightIcon className="relative top-0.5 rotate-180" /><span className="sr-only">Before this: </span>{chapterName(before)}</Link>}
    </nav>
  );
}
