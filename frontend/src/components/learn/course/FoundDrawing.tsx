import type { ReactNode } from "react";
import { ASKED, FOUND, MISSED, verdictOn } from "@/lib/learn/measuring";

/** The example that a search is measured on: the passages it brought back with what somebody marked in them, and the place it missed. */
export function FoundDrawing() {
  return (
    <div className="max-w-3xl border-t border-accent pt-5">
      <p className="font-display text-[1.25rem] italic leading-snug">{ASKED}</p>
      <ol className="mt-4 border-t border-border">
        {FOUND.map((passage, i) => (
          <li key={passage.before} className={ROW}>
            <span aria-hidden="true" className="numeral lining-nums leading-7">{i + 1}</span>
            <Said {...passage} />
          </li>
        ))}
      </ol>
      <div className={ROW}><Said {...MISSED} missed /></div>
    </div>
  );
}

const ROW = "grid grid-cols-[2rem_minmax(0,1fr)] gap-y-1 border-b border-border py-3 sm:grid-cols-[2rem_minmax(0,1fr)_9.5rem] sm:items-baseline sm:gap-x-4";

function Said(passage: (typeof FOUND)[number] & { missed?: boolean }): ReactNode {
  const { before, marked, after } = passage;
  return (
    <>
      <p className="col-start-2 leading-relaxed">{before}{marked && <mark className="marked">{marked}</mark>}{after}</p>
      <p className={`col-start-2 text-[0.9375rem] sm:col-start-3 ${marked ? "font-semibold" : "text-fg-muted"}`}>{verdictOn(passage)}</p>
    </>
  );
}
