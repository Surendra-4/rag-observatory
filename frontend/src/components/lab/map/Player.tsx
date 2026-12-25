"use client";

import { Track } from "@/components/ui/Slider";
import { cn } from "@/lib/utils/cn";
import { PauseIcon, PlayIcon, StepIcon } from "./icons";
import type { Playback } from "./usePlayback";

/** Play, pause and step through one search. */
export function Player({ playback, length, words }: {
  playback: Playback;
  length: number;
  /** What has happened by a step, as a few words. */
  words: (at: number) => string;
}) {
  const { at, playing, toggle, seek } = playback;
  const square = "grid h-11 w-11 shrink-0 place-items-center rounded";
  return (
    <div role="group" aria-label="The search, step by step" className="flex min-w-0 flex-[1_1_24rem] flex-wrap items-center gap-x-3 gap-y-1">
      <button type="button" onClick={toggle} aria-label={playing ? "Pause" : "Play the search"} title={playing ? "Pause" : "Play the search"} className={cn(square, "border border-ink hover:bg-surface-raised")}>
        {playing ? <PauseIcon /> : <PlayIcon />}
      </button>
      <button type="button" onClick={() => seek(at - 1)} disabled={at === 0} aria-label="One step back" title="One step back" className={cn(square, "hover:bg-sunken disabled:text-fg-muted/60 disabled:hover:bg-transparent")}>
        <StepIcon className="-scale-x-100" />
      </button>
      <Track at={length ? at / length : 0} className="min-w-32 flex-1">
        <input
          type="range" min={0} max={length} value={at} onChange={(event) => seek(Number(event.target.value))} className="slider"
          aria-label="How far the search has got" aria-valuetext={words(at)}
        />
      </Track>
      <button type="button" onClick={() => seek(at + 1)} disabled={at === length} aria-label="One step on" title="One step on" className={cn(square, "hover:bg-sunken disabled:text-fg-muted/60 disabled:hover:bg-transparent")}>
        <StepIcon />
      </button>
      {/* All in one place, as large as the longest words there will be, so that nothing moves while it plays. */}
      <p className="grid w-full text-[0.9375rem] [font-variant-numeric:tabular-nums] sm:w-auto [&>*]:[grid-area:1/1]">
        {[...new Set([0, length - 1, length])].map((step) => <span key={step} aria-hidden="true" className="invisible">{words(step)}</span>)}
        <span>{words(at)}</span>
      </p>
    </div>
  );
}
