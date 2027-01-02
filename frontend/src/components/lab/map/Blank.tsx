import * as React from "react";
import { TAKES_LONG, useLong } from "@/components/ui/useLong";
import { useWrittenAgain } from "@/components/ui/useWrittenAgain";
import { cn } from "@/lib/utils/cn";

/** Places for dots that are not there yet: a loose cloud, the same every time, open in the middle for a few words. */
const CLOUD = Array.from({ length: 150 }, (_, i) => {
  const [turn, reach] = [i * 2.4, Math.sqrt((i + 0.5) / 150)];
  const [x, y] = [50 + 44 * reach * Math.cos(turn) + 5 * Math.sin(i * 7.3), 50 + 40 * reach * Math.sin(turn) + 6 * Math.cos(i * 4.1)];
  return { x, y, size: 5 + (i % 3) };
}).filter(({ x, y }) => Math.abs(y - 50) > 27 || Math.abs(x - 50) > 26);

function Cloud({ className }: { className?: string }) {
  return (
    <div aria-hidden="true" className={cn("absolute inset-0", className)}>
      {CLOUD.map(({ x, y, size }, i) => (
        <span
          key={i} style={{ left: `${x.toFixed(1)}%`, top: `${y.toFixed(1)}%`, width: size, height: size }}
          // Those at the height of the words are only there where the map is wide enough for both.
          className={cn("absolute -translate-x-1/2 -translate-y-1/2 rounded-full bg-border-strong/40", Math.abs(y - 50) <= 27 && "hidden [@container(min-width:52rem)]:block")}
        />
      ))}
    </div>
  );
}

/** While the vectors are fetched and laid out. */
export function LoadingMap({ words, className }: { words: string; className?: string }) {
  const long = useLong(words);
  const written = useWrittenAgain();
  return (
    <div role="status" className={cn("relative grid w-full content-center place-items-center overflow-hidden rounded border border-border p-6", className)}>
      <Cloud className="animate-pulse" />
      <p key={written} className="relative text-center font-display text-lg italic">{words}</p>
      {long && <p className="relative mt-2 max-w-[24rem] text-balance text-center text-sm text-fg-muted">{TAKES_LONG}</p>}
    </div>
  );
}

/** When there is nothing to draw: what the map is for, and the way to fill it. */
export function EmptyMap({ action, className }: { action?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("relative grid w-full place-items-center overflow-hidden rounded border border-dashed border-border-strong/60 p-6", className)}>
      <Cloud />
      <div className="relative max-w-[24rem] text-center">
        <p className="font-display text-[1.75rem] leading-tight">No passages yet</p>
        <p className="mt-1.5 text-fg-muted [text-wrap:balance]">Add a file, and each of its passages becomes a dot on this map.</p>
        {action && <div className="mt-4">{action}</div>}
      </div>
    </div>
  );
}
