"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { StopIcon } from "@/components/ui/icons";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { cn } from "@/lib/utils/cn";
import { formatNumber } from "@/lib/utils/format";
import { useLabRoom } from "../room";
import { useLasting } from "../useLasting";
import { useWaiting } from "../useWaiting";
import type { BenchmarkRun, Ended, Stage } from "./useBenchmark";
import { OtherModelError } from "./vectors";

/**
 * Starts a run, over all indexes or over one. There is a runner for each, and the one that was pressed says how far the run is,
 * stops it, and says afterwards how it ended. The button that was pressed is the one that stops, and its own run never disables
 * it, so the keyboard keeps its place.
 */
export function Runner({ label, run, mine, onStart, onRetry, className }: {
  label: string;
  run: BenchmarkRun;
  /** Whether the latest run was started here. */
  mine: boolean;
  /** Null where there is nothing to start: what it began before can still be stopped, and read about. */
  onStart: (() => void) | null;
  /** After a run from here that failed. */
  onRetry: () => void;
  className?: string;
}) {
  const { retry } = useLabRoom();
  const waiting = useWaiting("benchmark");
  const { stage, ended, error, stop } = run;
  const going = stage !== null;
  const lasting = useLasting(going) && mine;

  const press = (event: React.MouseEvent) => {
    if (event.detail > 1) return; // The second half of a double click is no second wish.
    if (lasting) stop();
    else onStart?.();
  };
  return (
    <div className={className}>
      <div className={cn("flex gap-3", lasting ? "items-end" : "items-center")}>
        {lasting && stage && <ProgressBar className="min-w-0 flex-1 pb-1" {...inWords(stage, waiting)} />}
        {(onStart || (going && mine)) && (
          <Button variant="secondary" loading={going && mine && !lasting} disabled={going && !mine} onClick={press}>
            {lasting ? <><StopIcon />Stop</> : label}
          </Button>
        )}
      </div>
      {/* It is there before it has something to say, or a screen reader would miss the first time. */}
      <p role="status" className={cn("text-sm text-fg-muted", mine && ended && "mt-2")}>{mine && ended && howItEnded(ended)}</p>
      {/* With another model the questions are not to blame: the passages have to be read again. */}
      {mine && <ErrorBox className="mt-4" title="The benchmark did not finish" error={error} onRetry={error instanceof OtherModelError ? retry : onRetry} />}
    </div>
  );
}

/** `waiting`: what has to come to an end before the lab gets to this. */
function inWords(stage: Stage, waiting: string | null): { label: string; value: number | null } {
  if (stage.at === "vectors") return { label: `Turning the questions into vectors: ${formatNumber(stage.done)} of ${formatNumber(stage.of)}`, value: (stage.done / stage.of) * 100 };
  if (!stage.turn && waiting) return { label: `${waiting}. ${stage.at === "truth" ? "The true nearest come" : `${stage.name} comes`} next.`, value: null };
  if (stage.at === "truth") return { label: "Finding the true nearest with the exact scan", value: null };
  return { label: `Measuring ${stage.name}`, value: (stage.done / stage.of) * 100 };
}

function howItEnded({ stopped, measured, of }: Ended): string {
  if (!stopped) return of === 1 ? "Measured again." : `Measured ${formatNumber(measured)} of ${formatNumber(of)}, with the exact scan.`;
  return measured ? `Stopped after ${formatNumber(measured)} of ${formatNumber(of)}. What was measured stays.` : "Stopped before anything was measured.";
}
