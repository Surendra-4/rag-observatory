import * as React from "react";
import Link from "next/link";
import { SideNote } from "@/components/findings/SideNote";
import { Figure } from "@/components/ui/Figure";
import { ArrowRightIcon } from "@/components/ui/icons";
import { Numeral } from "@/components/ui/Numeral";
import { CHAPTER_SLUGS } from "@/lib/learn/addresses";
import { ABLE, MEASURED_IN, TRY_IT, type Chapter, type FigureId } from "@/lib/learn/course";
import { chapterTitle } from "@/lib/seo/chapterText";
import { cn } from "@/lib/utils/cn";
import { Contents } from "../Contents";
import { SECTION } from "../SectionTitle";
import { AlikeDrawing } from "./AlikeDrawing";
import { Compared, ToldBlock } from "./Blocks";
import { findingOf } from "./findingOf";
import { Closing, OnWards } from "./Closing";
import { FoundDrawing } from "./FoundDrawing";
import { IdeaDrawing } from "./IdeaDrawing";
import { KindsHere } from "./KindsHere";
import { runsOf, type Run, type Wide } from "./lay";
import { PromptDrawing } from "./PromptDrawing";
import { ReadingOrder } from "./ReadingOrder";
import { Say } from "./Say";
import { BESIDE } from "./sizes";
import { StepHere } from "./StepHere";
import { WaysToCut } from "./WaysToCut";

/**
 * One chapter of "How it works", all of it drawn on the server. It is set as a post is: the contents at the left, the text in
 * one column and what is short in a margin beside it. Only what depends on who reads runs in the browser.
 */
export function ChapterPage({ chapter }: { chapter: Chapter }) {
  const { slug, line, able, sections, measured } = chapter;
  const at = CHAPTER_SLUGS.indexOf(slug);
  /** What the site itself found out about this subject, said near the top. */
  const found = measured.by.length ? findingOf(measured.by[0]) : null;
  return (
    <div className="pt-4 xl:grid xl:grid-cols-[14rem_minmax(0,1fr)] xl:gap-x-16 xl:pt-12">
      <Contents parts={[...sections.map(({ id, title }) => ({ id, title })), MEASURED_IN, TRY_IT]}>
        <Link href="/learn" className="inline-flex min-h-11 items-center gap-2 rounded font-semibold decoration-accent underline-offset-4 hover:underline"><ArrowRightIcon className="rotate-180 text-accent" />All chapters</Link>
      </Contents>
      <article className="min-w-0 max-w-[59.5rem] max-xl:mt-4">
        <header className="border-b border-border pb-8 sm:pb-10">
          <h1 className="flex max-w-[46rem] items-baseline gap-x-4 break-words font-display text-[2.25rem] leading-[1.1] tracking-[-0.015em] sm:gap-x-5 sm:text-[2.875rem] sm:leading-[1.07]">
            <Numeral n={at + 1} className="!text-[0.72em]" /><span className="min-w-0">{chapterTitle(chapter)}</span>
          </h1>
          <p className="mt-6 max-w-[42rem] text-balance font-display text-[1.375rem] leading-[1.42] sm:mt-7 sm:text-[1.625rem] sm:leading-[1.4]"><Say text={line} /></p>
          <p className="mt-5 max-w-[42rem] text-pretty text-[1.125rem] leading-relaxed"><span className="font-semibold">{ABLE}</span> <Say text={able} /></p>
          {found && <p className="mt-3 max-w-[42rem] text-pretty text-[0.9375rem] leading-relaxed text-fg-muted"><span className="font-semibold text-fg">{MEASURED_IN.title}:</span> <Link href={found.href} className="link">{found.label}</Link> {found.said}</p>}
        </header>
        {sections.map(({ id, title, blocks }, s) => (
          <section key={id} id={id} tabIndex={-1} aria-labelledby={`${id}-title`} className={cn(SECTION, s ? "mt-16" : "mt-10")}>
            <h2 id={`${id}-title`} className="max-w-[46rem] font-display text-[1.625rem] leading-[1.15] tracking-[-0.01em] sm:text-[1.875rem]">{title}</h2>
            {runsOf(blocks).map((run, i, runs) => {
              if (!("wide" in run)) return <Told key={i} run={run} />;
              // Of two steps in a row, the second begins at the line that the first ends with.
              const next = runs[i + 1];
              const goesOn = run.wide.type === "step" && next && "wide" in next && next.wide.type === "step";
              return <div key={i} className={cn(i ? "mt-9" : "mt-5", goesOn ? "-mb-9 [&>section]:border-b-0" : "mb-9")}><WideBlock block={run.wide} /></div>;
            })}
          </section>
        ))}
        <Closing chapter={chapter} />
        <OnWards before={CHAPTER_SLUGS[at - 1]} after={CHAPTER_SLUGS[at + 1]} />
      </article>
    </div>
  );
}

const DRAWN: Readonly<Record<FigureId, () => React.ReactNode>> = {
  idea: IdeaDrawing, "ways-to-cut": WaysToCut, "reading-order": ReadingOrder, alike: AlikeDrawing, "the-prompt": PromptDrawing, found: FoundDrawing,
};

function WideBlock({ block }: { block: Wide }) {
  if (block.type === "step") return <StepHere id={block.id} />;
  if (block.type === "kinds") return <KindsHere />;
  if (block.type === "table") return <Compared {...block} />;
  const Drawing = DRAWN[block.of];
  return <Figure caption={<Say text={block.caption} />}><Drawing /></Figure>;
}

/** Text down one column with the notes beside it. Where there is no room beside it, a note stands under the text it belongs to. */
function Told({ run: { cells, rows } }: { run: Extract<Run, { cells: unknown }> }) {
  const withNotes = cells.some((cell) => "notes" in cell);
  return (
    // The last row holds nothing: a note that is longer than the text beside it reaches into it, and pulls nothing apart.
    <div className={cn("mt-4", withNotes && BESIDE)} style={withNotes ? { gridTemplateRows: `${"auto ".repeat(rows)}1fr` } : undefined}>
      {cells.map((cell, i) => ("notes" in cell ? (
        <div key={i} style={{ gridRow: `${cell.row} / ${cell.end}` }} className={cn("max-w-[var(--measure)] max-lg:my-7 max-lg:[&>aside+aside]:border-t-0 lg:col-start-2 lg:space-y-5", cell.row > 1 && "lg:mt-7")}>
          {cell.notes.map(({ title, text }) => <SideNote key={title} title={title}><Say text={text} /></SideNote>)}
        </div>
      ) : (
        <div key={i} style={{ gridRow: cell.row }} className={cn("reading min-w-0 lg:col-start-1", i > 0 && "mt-5")}><ToldBlock block={cell.block} /></div>
      )))}
    </div>
  );
}
