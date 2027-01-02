"use client";

import * as React from "react";
import { ScoreBar, type Value } from "@/components/charts/ScoreBar";
import { FileName } from "@/components/files/FileName";
import { Held } from "@/components/ui/Arrow";
import { Button } from "@/components/ui/Button";
import { ArrowUpIcon, ChevronIcon } from "@/components/ui/icons";
import { RefMark } from "@/components/ui/Reference";
import type { SearchSteps } from "@/lib/api/steps";
import { cn } from "@/lib/utils/cn";
import { onlyBeginning, readable } from "@/lib/utils/evidence";
import { journeyOf, nameOf } from "./making";

/** The steps of the answer on screen, and the way to the numbered entry of a passage that was kept. */
export interface Shown {
  steps: SearchSteps;
  /** Absent while there are none. */
  onShow?: (passage: number) => void;
}

/** One passage in a ranking. */
export interface Listed {
  id: string;
  /** Its place in the ranking. */
  place: number;
  /** Its score, drawn beside it. */
  mark?: { label: string } & Value;
  /** How far it came in this step: 2 is up two places. */
  climb?: number;
}

/** In sight before "Show all". */
const FIRST = 5;

const citedAs = (id: string, { sent_on }: SearchSteps): number | undefined => sent_on.passages.find((passage) => passage.chunk_id === id)?.rank;

/** A name of more than 60 characters is cut after a word, or within one that is as long as that. An open passage has it whole. */
function shortName(name: string): string {
  const letters = Array.from(name);
  if (letters.length <= 60) return name;
  return `${/^.{30,59}[^\s,;:](?=[,;:]*\s)/su.exec(name)?.[0] ?? letters.slice(0, 60).join("")}…`;
}

/** The number an answer cites a passage by. */
export const Cited = ({ n }: { n: number }) => <RefMark n={n} label={`kept as passage ${n}`} />;

/**
 * A ranking, best first: how each passage begins, where it is from, its score. Pressing one opens it in place, so that
 * several can be read one after another. What lies after the first `kept` did not go on to the next step, and is drawn
 * lighter. A long one shows its first few until someone asks for all.
 */
export function PassageList({ label, rows, kept = rows.length, ...shown }: Shown & { label: string; rows: readonly Listed[]; kept?: number }) {
  const [all, setAll] = React.useState(false);
  // One more than that is no reason for a button.
  const few = rows.length > FIRST + 1 ? Math.max(FIRST, shown.steps.sent_on.passages.length) : rows.length;
  return (
    <div>
      <ol aria-label={label}>
        {rows.slice(0, all ? undefined : few).map((row, i) => (
          <React.Fragment key={row.id}>
            {i === kept && <li aria-hidden="true" className="flex items-center gap-3 pb-1 pt-2.5 text-[0.8125rem] font-semibold text-fg-muted">Left out<span className="h-px flex-1 bg-border" /></li>}
            <Row row={row} dropped={i >= kept} {...shown} />
          </React.Fragment>
        ))}
      </ol>
      {rows.length > few && (
        <button type="button" onClick={() => setAll(!all)} className="link relative ms-[1.625rem] mt-1.5 text-sm before:absolute before:-inset-x-2 before:-inset-y-2">
          {all ? `Show the first ${few}` : `Show all ${rows.length}`}
        </button>
      )}
    </div>
  );
}

function Row({ row: { id, place, mark, climb }, dropped, ...shown }: Shown & { row: Listed; dropped: boolean }) {
  const [open, setOpen] = React.useState(false);
  const panel = React.useId();
  const passage = shown.steps.passages[id];
  const { title, detail } = nameOf(passage);
  const name = open ? title : shortName(title);
  const cited = citedAs(id, shown.steps);
  // A row opens to the whole passage: the sign of it stands with the last word of where the passage is from.
  const opens = <Held><ChevronIcon className={cn("ms-1.5 inline-block align-[-0.2em] text-accent-text transition-transform duration-200", open && "rotate-180")} /></Held>;
  return (
    <li>
      <button
        type="button" aria-expanded={open} aria-controls={open ? panel : undefined} onClick={() => setOpen(!open)}
        className={cn("group grid w-full grid-cols-[1.125rem_minmax(0,1fr)_auto] items-start gap-x-2 rounded py-1.5 text-start text-sm leading-5 transition-colors hover:bg-surface-raised", dropped && "text-fg-muted")}
      >
        <span className="tabular-nums text-fg-muted"><span className="sr-only">Place </span>{place}</span>
        <span className="flex min-w-0 flex-col-reverse">
          {/* Where it is from is what it is called, so that comes first for whoever hears it. A name goes on in the next line rather than lose its end. */}
          <span className="break-words text-fg-muted">
            <FileName name={name === title ? passage.document_name : name} className="font-display text-[0.90625rem] italic" />
            {detail ? <>{" "}<span className="inline-block max-w-full">{detail}{opens}</span></> : opens}
            {cited && <Cited n={cited} />}
            {!!climb && (
              <>
                {" "}<span className="whitespace-nowrap font-semibold tabular-nums text-fg">
                  <ArrowUpIcon className={cn("me-0.5 inline align-[-0.1em] text-xs", climb < 0 && "rotate-180")} /><span className="sr-only">{climb > 0 ? "up " : "down "}</span>{Math.abs(climb)}
                </span>
              </>
            )}
          </span>
          {!open && <span dir="auto" className={cn("truncate text-[0.9375rem] decoration-accent decoration-1 underline-offset-4 group-hover:underline", !dropped && "text-fg")}>{readable(passage).text.slice(0, 160)}</span>}
        </span>
        {mark ? <ScoreBar {...mark} dropped={dropped} className="w-14 flex-col-reverse !items-stretch gap-y-1.5 pt-0.5 text-end [&>span]:!min-w-0 [&>svg]:w-full [&>svg]:grow-0" /> : <span />}
      </button>
      {open && <div id={panel} className="pb-3 ps-[1.625rem]"><PassageText id={id} {...shown} /></div>}
    </li>
  );
}

/** A passage as the searches read it, and the way to its entry if it was kept. `note` takes the place of where it stood at every step. */
export function PassageText({ id, note, steps, onShow }: Shown & { id: string; note?: React.ReactNode }) {
  const passage = steps.passages[id];
  const { text, before } = readable(passage);
  const cited = citedAs(id, steps);
  const cut = onlyBeginning(passage);
  return (
    <div className="space-y-2.5 text-[0.9375rem] leading-[1.4375rem]">
      <p dir="auto" className="max-w-[68ch] whitespace-pre-wrap break-words">{before && "… "}{text}{cut && " …"}</p>
      {cut && <p className="text-sm text-fg-muted">{cut}</p>}
      <p className="max-w-[68ch] break-words text-sm leading-5 text-fg-muted">{note ?? journeyOf(id, steps)}</p>
      {cited && onShow && <Button variant="secondary" size="sm" onClick={() => onShow(cited)}>Go to passage {cited}</Button>}
    </div>
  );
}
