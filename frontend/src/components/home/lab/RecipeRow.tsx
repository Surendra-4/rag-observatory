"use client";

import * as React from "react";
import { IndexMark } from "@/components/charts/IndexTag";
import { HowItSearches, RaisingIt } from "@/components/indexes/lab/Explained";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Held } from "@/components/ui/Arrow";
import { ChevronIcon } from "@/components/ui/icons";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { Slider } from "@/components/ui/Slider";
import { Swap } from "@/components/ui/Swap";
import { TermPill } from "@/components/ui/Term";
import type { IndexKind } from "@/lib/lab/types";
import { INDEXES, SETTINGS } from "@/lib/learn/indexes";
import { learnHref, termOf } from "@/lib/learn/terms";
import { cn } from "@/lib/utils/cn";
import { formatBytes, formatNumber, formatTime, plural } from "@/lib/utils/format";
import { COUNT } from "./example";
import type { ExactTime } from "./measure";
import { inShort, Meanings, Numbers } from "./Numbers";
import { MAP_ID, SMALL_LINK } from "./shape";
import type { Kind, Recipe } from "./useRecipe";

/** A line that is not open: a name, and its numbers once there are any. */
const LINE = "py-3";
const SHORT = "mt-1 text-sm font-semibold tabular-nums";

/** The exact scan needs no building: it is there for the others to be measured against. */
export function ExactRow({ time: { ms, error, again } }: { time: ExactTime }) {
  return (
    <li className={LINE}>
      <Heading kind="flat">{INDEXES.flat.name}</Heading>
      <p className={SHORT}>{inShort({ recall: 1, compared: COUNT }, ms)}</p>
      <ErrorBox className="mt-4" title="The exact scan could not be timed" error={error} onRetry={again} />
    </li>
  );
}

/** A way to build an index. One of them is open, with what builds it, its settings and what was measured of it. The other is a line. */
export function RecipeRow({ recipe, open, onOpen, exact }: { recipe: Recipe; open: boolean; onOpen: () => void; exact: ExactTime }) {
  const { kind, result } = recipe;
  const id = React.useId();
  return (
    <li className={open ? "py-5" : LINE}>
      <div className="relative">
        <Heading kind={kind} open={open}>
          <button
            type="button" aria-expanded={open} aria-controls={id} aria-disabled={open || undefined} onClick={onOpen}
            // Closed, the whole row can be pressed; the term on it opens by itself.
            className={cn("text-start", open ? "cursor-default rounded" : "after:absolute after:-inset-x-2 after:-inset-y-3 after:rounded after:content-[''] hover:after:bg-fg/[0.03] focus-visible:outline-none focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-accent")}
          >
            {INDEXES[kind].name}
            {!open && <Held><ChevronIcon className="ms-1.5 inline-block align-[-0.15em] text-[0.875em] text-accent-text" /></Held>}
          </button>
        </Heading>
        {!open && result && <p className={SHORT}>{inShort(result, result.time?.ms ?? null)}</p>}
      </div>
      <div id={id} hidden={!open}>{open && <Controls recipe={recipe} exact={exact} />}</div>
    </li>
  );
}

/** The usual name of a kind of index, which explains itself. `idea`: with the sentence that says what it does, where that is not beside it. */
function KindPill({ kind, idea, term = termOf(kind) }: { kind: IndexKind; idea?: boolean; /** Another word for it, inside a sentence. */ term?: { name?: string; term: string } }) {
  const { origin, idea: does } = INDEXES[kind];
  const text = <>{idea && <p className="mb-3">{does}</p>}<p>{origin}</p><p className="mt-3 font-semibold">How a search goes</p><HowItSearches kind={kind} /></>;
  return <TermPill name={term.name} term={term.term} explanation={{ text, more: learnHref(kind) }} />;
}

function Heading({ kind, open, children }: { kind: IndexKind; open?: boolean; children: React.ReactNode }) {
  return (
    <>
      <div className="flex items-start gap-2.5">
        <IndexMark kind={kind} className={open ? "mt-[0.3125rem] text-lg" : "mt-[0.3125rem] text-base"} />
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
          <h3 className={cn("font-display", open ? "text-[1.375rem] leading-tight" : "text-lg leading-snug")}>{children}</h3>
          <KindPill kind={kind} idea={!open} />
        </div>
      </div>
      {open && <p className="mt-1 text-fg-muted">{INDEXES[kind].idea}</p>}
    </>
  );
}

/** What an index was built with, in words. */
const MADE: Record<Kind, (value: number) => string> = {
  ivf: (cells) => plural(cells, "cell"),
  hnsw: (links) => `${plural(links, "link")} per passage`,
};

/** One button to begin with. What it was built with, how it is searched and what was measured come with the index, under the button. */
function Controls({ recipe, exact }: { recipe: Recipe; exact: ExactTime }) {
  const { kind, index, progress, result, error, build, building, searching } = recipe;
  const stands = index?.params[building.setting];
  const busy = progress !== null;
  return (
    <div className="mt-4">
      {/* Filled until there is an index: it is the one thing to press here. */}
      {!index && !busy && <p className="mb-2 text-sm font-semibold">Start here: build it, then look at the map.</p>}
      <div className="flex min-h-11 items-center gap-4">
        <Button variant={index ? "secondary" : "primary"} loading={busy} onClick={build}>
          <Swap show={index ? "again" : "first"} labels={{ first: `Build ${INDEXES[kind].name}`, again: "Build again" }} />
        </Button>
        {busy
          ? <ProgressBar value={progress * 100} name={`Building ${INDEXES[kind].name}`} className="min-w-0 flex-1" />
          : index && (
            <p className="min-w-0 text-sm text-fg-muted">
              Built with {MADE[kind](stands ?? 0)} <span className="whitespace-nowrap">in {formatTime(index.buildMs)}, {formatBytes(index.bytes)}</span>
            </p>
          )}
      </div>
      <ErrorBox title="The index was not built" className="mt-4" error={error} onRetry={build} />
      {!index && !busy && <p className="mt-3 text-sm text-fg-muted">Until then the map shows what the <KindPill kind="flat" idea term={{ term: "exact scan" }} /> finds.</p>}
      {index && (
        <>
          {/* In one column the map is not beside this but above it. */}
          <a href={`#${MAP_ID}`} className={cn(SMALL_LINK, "mt-3 block w-fit text-fg min-[56.3125rem]:hidden")}>See it on the map</a>
          <Setting {...building} className="mt-5" />
        </>
      )}
      {result && <p className="mt-4 text-sm font-semibold">Next: ask about something else above the map, and see what this index misses.</p>}
      {result && <Setting {...searching} className="mb-5 mt-6" format={kind === "ivf" ? (cells) => `${formatNumber(cells)} of ${formatNumber(searching.max)}` : undefined} />}
      <Numbers kind={kind} result={result} exact={exact} />
      {result && <div className="mt-2"><Meanings note={result.time?.note} /></div>}
    </div>
  );
}

function Setting({ setting, ...slider }: Recipe["building"] & { format?: (value: number) => string; className?: string }) {
  const { label, what } = SETTINGS[setting];
  // The glossary says what it is, and that is already here.
  const term = <TermPill {...termOf(setting)} explanation={{ text: <RaisingIt setting={setting} />, more: learnHref(setting) }} />;
  return <Slider label={label} description={what} aside={term} {...slider} />;
}
