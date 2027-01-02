"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { RefreshIcon } from "@/components/ui/icons";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { useSay } from "@/components/ui/Toast";
import type { Days, Live } from "./useLive";
import { clock, elapsed } from "./words";

const PERIODS = [7, 30, 90] as const;

/** The time now, once a second: only what stands on it is drawn anew. */
function useNow(): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/** How old the numbers are, a button to ask again now, and the period that the charts are of. */
export function Freshness({ numbers, failed, paused, days, onDays, renewing, onRenew }: {
  numbers: Live["overview"];
  /** The latest try for the numbers got nothing. The table says of itself when its own did. */
  failed: boolean;
  /** Nobody touched the page for ten minutes, so it asks nothing until somebody does. */
  paused: boolean;
  days: Days;
  onDays: (days: Days) => void;
  renewing: boolean;
  onRenew: () => void;
}) {
  const say = useSay();
  // Only for a press: what the page renews by itself is not told every half minute. A failure is said by the line.
  const pressed = React.useRef(false);
  const was = React.useRef(renewing);
  React.useEffect(() => {
    const ended = was.current && !renewing;
    was.current = renewing;
    if (!ended || !pressed.current) return;
    pressed.current = false;
    if (!failed) say("Up to date.");
  }, [renewing, failed, say]);
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 border-t border-border py-4">
      {/* Two lines are kept for it where it is narrow, so that nothing under it moves when what it says changes. */}
      <p className="min-h-[3rem] max-w-[40rem] text-[0.9375rem] sm:min-h-6">
        {numbers ? <Age from={numbers.numbers.as_of} at={numbers.at} /> : <span>No numbers yet. </span>}
        {/* It is there all the time, so that a screen reader is told once when it comes to say something. */}
        <span role="status" className="text-fg-muted">
          {paused ? " Paused: nothing here was touched for 10 minutes. New numbers come as soon as you are back."
            : failed ? " The latest try got nothing. The page keeps trying by itself." : " New numbers every 30 seconds."}
        </span>
      </p>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <Button size="sm" variant="secondary" loading={renewing} onClick={() => { pressed.current = true; onRenew(); }}><RefreshIcon />Renew now</Button>
        <SegmentedControl
          label="Period" value={String(days)} onChange={(next) => onDays(Number(next) as Days)}
          options={PERIODS.map((n) => ({ value: String(n), label: `${n} days` }))}
        />
      </div>
    </div>
  );
}

function Age({ from, at }: { from: string; at: number }) {
  const now = useNow();
  return <span className="tabular-nums">From {clock(from)}, {elapsed(Math.max(0, now - at))}.</span>;
}
