"use client";

import * as React from "react";
import { IndexMark } from "@/components/charts/IndexTag";
import { aboutTheSame, SAME } from "@/components/charts/trade";
import { Button, buttonClass } from "@/components/ui/Button";
import { ConfirmButton } from "@/components/ui/ConfirmButton";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { TermPill } from "@/components/ui/Term";
import { Thread, ThreadStep } from "@/components/ui/Thread";
import { useToast } from "@/components/ui/Toast";
import { applying, recipeFor } from "@/lib/lab/recipes";
import { ASPECTS, MEASURES } from "@/lib/learn/indexes";
import { cn } from "@/lib/utils/cn";
import { formatBytes, formatNumber, formatShare, formatTime } from "@/lib/utils/format";
import { buildSteps } from "./buildSteps";
import { Fold } from "./Fold";
import { usualTerm } from "./plan";
import { CHANGED, hasInside, useDropped, useLabRoom, type RoomIndex } from "./room";
import { ChooseAKind, goTo, RoomSection } from "./RoomSection";
import { useAnatomy } from "./useAnatomy";

/** The columns of the table where there is room for them. On less, each index has its facts under its name, a line for each. */
const COLUMNS = "[@container(min-width:58rem)]:grid [@container(min-width:58rem)]:grid-cols-[minmax(0,1fr)_8rem_4.75rem_4.75rem_4.75rem_4.75rem_4rem_9.25rem] [@container(min-width:58rem)]:gap-x-4";
const NUMBER = "text-end tabular-nums";
/** A plain button in a row of them. */
const PLAIN = "!px-2 sm:!px-3";

/** What the person built in this tab, the newest first, over the exact scan that all of them are held against. */
export function YourIndexes() {
  const { status, indexes, exact } = useLabRoom();
  const { dropped, changed } = useDropped();
  // The top of the room says why there can be none.
  if (status === "empty" || status === "failed") return null;
  if (!indexes.length) {
    return (
      <RoomSection id="your-indexes" title="Your indexes">
        <p className="text-fg-muted">
          {dropped.length ? <>{CHANGED[changed]}, so there are none now. <a href="#build" className="link">Build them again</a></> : <>Nothing is built yet. <ChooseAKind /></>}
        </p>
      </RoomSection>
    );
  }
  return (
    <RoomSection id="your-indexes" title="Your indexes" description="They stay until you close or reload this tab.">
      <div className="border-t border-accent [container-type:inline-size]">
        <div aria-hidden="true" className={cn("hidden border-b border-border py-2.5 text-sm font-semibold text-fg-muted", COLUMNS)}>
          <span>Index</span><span>Kind</span>
          {["Passages", MEASURES.size.label, ASPECTS.memory, MEASURES.build.label, MEASURES.recall.label, MEASURES.time.label].map((label) => <span key={label} className="text-end">{label}</span>)}
        </div>
        <ul className="divide-y divide-border">{indexes.map((index, i) => <IndexLine key={index.id} index={index} newest={i === 0} />)}</ul>
        {exact && <ExactScan exact={exact} />}
      </div>
    </RoomSection>
  );
}

/** What the passages' own vectors take. The exact scan needs those and nothing else. */
const vectorsOf = ({ count, dim }: RoomIndex) => count * dim * Float32Array.BYTES_PER_ELEMENT;

function IndexLine({ index, newest }: { index: RoomIndex; newest: boolean }) {
  const { exact, indexes, shown, show, remove } = useLabRoom();
  const toast = useToast();
  const { id, kind, name, params, settings, buildMs, benchmark } = index;
  // Its recall and its time belong to the search settings it was measured with, which need not be those it was built with.
  const searched = benchmark?.settings ?? settings;
  const all: Readonly<Record<string, number>> = { ...params, ...searched };
  const onMap = shown.indexId === id;
  // Every index has the same buttons: which one each of them is for is said after its name.
  const nameId = React.useId();
  const term = usualTerm(kind, all, index.dim);
  // An index needs the vectors too, beside its own memory, unless it does without them.
  const memory = index.bytes + (("rerank" in searched ? searched.rerank !== 0 : index.keepsVectors) ? vectorsOf(index) : 0);
  const exactMs = exact?.benchmark?.time.median;
  return (
    <li className="py-4">
      <div className={cn(COLUMNS, "items-start")}>
        <div className="min-w-0">
          <h3 id={nameId} className="flex items-start gap-2.5 font-display text-[1.1875rem] font-normal leading-7"><IndexMark kind={kind} className="mt-1.5 text-base" /><bdi className="min-w-0 break-words">{name}</bdi></h3>
          <ul aria-label="Settings" className="mt-0.5 flex flex-wrap gap-x-4 ps-[1.625rem] text-sm text-fg-muted">
            {applying(recipeFor(kind), all).filter(({ key, choices }) => key in all && !choices).map(({ key, label }) => (
              <li key={key}>{label} <span className="font-semibold tabular-nums text-fg">{formatNumber(all[key])}</span></li>
            ))}
          </ul>
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-x-8 gap-y-0.5 ps-[1.625rem] leading-7 [@container(min-width:58rem)]:contents">
          <Fact label="Kind">{term ? <TermPill {...term} className="break-all" /> : <span className="text-fg-muted">{recipeFor(kind).name}</span>}</Fact>
          <Fact label="Passages" number>{formatNumber(index.count)}</Fact>
          <Fact label={MEASURES.size.label} number>{formatBytes(index.bytes)}</Fact>
          <Fact label={ASPECTS.memory} number>{formatBytes(memory)}</Fact>
          <Fact label={MEASURES.build.label} number>{formatTime(buildMs)}</Fact>
          {benchmark ? (
            <>
              <Fact label={MEASURES.recall.label} number>{formatShare(benchmark.recall)}</Fact>
              <Fact label={MEASURES.time.label} number long>
                {formatTime(benchmark.time.median)}
                {exactMs !== undefined && aboutTheSame(benchmark.time.median, exactMs) && <span className="block text-balance text-sm leading-snug text-fg-muted"><span className="sr-only">, </span>{SAME} as the exact scan</span>}
              </Fact>
            </>
          ) : <NotMeasured />}
        </dl>
      </div>

      <div className="relative mt-1.5 ps-[1.625rem]">
        {/* A phone has room for all three on one line. Where they are laid over the line of "What the build did", they stand above it, or a press would not reach them. */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-2 [@container(min-width:58rem)]:absolute [@container(min-width:58rem)]:end-[10rem] [@container(min-width:58rem)]:top-0 [@container(min-width:58rem)]:z-[1]">
          {hasInside(index) && (
            <Button
              size="sm" variant="ghost" className={cn(PLAIN, onMap && "!bg-accent-soft !text-accent-text")} aria-pressed={onMap} aria-describedby={nameId}
              // Where the map is not in sight this leads there. With it in sight, a second press takes the index off again.
              onClick={() => show({ indexId: goTo("vectors") || !onMap ? id : null })}
            >
              Show on the map
            </Button>
          )}
          <a href="#benchmark" aria-describedby={nameId} className={buttonClass({ variant: "ghost", size: "sm" }, PLAIN)}>Benchmark</a>
          <a href="#try" aria-describedby={nameId} onClick={() => show({ indexId: id })} className={buttonClass({ variant: "ghost", size: "sm" }, PLAIN)}>Try a question</a>
        </div>
        {/* What takes it away stands apart from them, at the end of the next line there is. */}
        <div className="relative">
          <span className="absolute end-0 top-0 z-[1]">
            <ConfirmButton
              confirm="Remove index" about={name}
              onConfirm={() => {
                // Its line goes, and the button with it: the keyboard goes on from the start of the section.
                document.getElementById("your-indexes")?.focus({ preventScroll: true });
                remove(id);
                toast(`Removed ${name}`);
              }}
            >
              Remove
            </ConfirmButton>
          </span>
          <WhatTheBuildDid index={index} newest={newest} />
        </div>
      </div>
    </li>
  );
}

/** The last line of the table: always there, and what every number above it is held against. */
function ExactScan({ exact }: { exact: RoomIndex }) {
  const { name, kind, count, benchmark } = exact;
  const term = usualTerm(kind, {}, exact.dim);
  return (
    <div className="border-t border-border py-4">
      <div className={cn(COLUMNS, "items-start")}>
        <p className="flex items-start gap-2.5 font-display text-[1.1875rem] leading-7"><IndexMark kind={kind} className="mt-1.5 text-base" />{name}</p>
        <dl className="mt-2 grid grid-cols-2 gap-x-8 gap-y-0.5 ps-[1.625rem] leading-7 [@container(min-width:58rem)]:contents">
          <Fact label="Kind">{term && <TermPill {...term} />}</Fact>
          <Fact label="Passages" number>{formatNumber(count)}</Fact>
          <Fact label={MEASURES.size.label} number>none</Fact>
          <Fact label={ASPECTS.memory} number>{formatBytes(vectorsOf(exact))}</Fact>
          <Fact label={MEASURES.build.label} number>none</Fact>
          {benchmark ? (
            <>
              <Fact label={MEASURES.recall.label} number>{formatShare(benchmark.recall)}</Fact>
              <Fact label={MEASURES.time.label} number long>{formatTime(benchmark.time.median)}</Fact>
            </>
          ) : <NotMeasured />}
        </dl>
      </div>
    </div>
  );
}

/** Its recall and its time come from the benchmark. */
const NotMeasured = () => <Fact label={`${MEASURES.recall.label}, ${MEASURES.time.label.toLowerCase()}`} number wide><span className="text-fg-muted">Not measured yet</span></Fact>;

/** The build as numbered steps. They are open on the newest index until someone closes them, and until the next one is built. */
function WhatTheBuildDid({ index, newest }: { index: RoomIndex; newest: boolean }) {
  const [chosen, setChosen] = React.useState<boolean | null>(null);
  const open = chosen ?? newest;
  return (
    <Fold title="What the build did" open={open} onToggle={() => setChosen(!open)}><BuildThread index={index} /></Fold>
  );
}

function BuildThread({ index }: { index: RoomIndex }) {
  const { anatomy, error } = useAnatomy(useLabRoom().lab, index);
  return (
    <div className="max-w-[52rem] pt-2">
      <Thread level={3} title="The build, step by step" titleHidden>
        {buildSteps(index, anatomy).map(({ name, result }, i) => <ThreadStep key={name} id={name} n={i + 1} name={name} result={result} />)}
      </Thread>
      <ErrorBox className="mt-3" title="What it holds could not be read" error={error} />
    </div>
  );
}

/** One thing about an index: a cell of its line where the table has columns, whose heading says the same above it. */
function Fact({ label, number, wide, long, children }: {
  label: string; number?: boolean; /** Two columns, for both of the numbers a benchmark gives. */ wide?: boolean; /** A line of its own where they go two by two. */ long?: boolean; children: React.ReactNode;
}) {
  return (
    <div className={cn("flex min-w-0 items-baseline justify-between gap-x-4 [@container(min-width:58rem)]:block", wide && "col-span-2", long && "col-span-2 [@container(min-width:58rem)]:col-span-1")}>
      <dt className="shrink-0 text-fg-muted [@container(min-width:58rem)]:sr-only">{label}</dt>
      <dd className={cn("min-w-0", number && NUMBER)}>{children}</dd>
    </div>
  );
}
