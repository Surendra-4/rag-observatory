import type { Bars } from "@/lib/findings/types";
import { headed, printerFor } from "@/lib/findings/units";
import { cn } from "@/lib/utils/cn";
import { CORAL, INK } from "./looks";

/** One measure of a few named things, as bars from zero, in the order the author gave them. Those below zero go the other way. `about` is the one the chart is about. */
export function BarRows({ bars: { title, y, bars }, about = -1, of }: { bars: Bars; about?: number; /** What these were measured on, where others stand beside them. */ of?: React.ReactNode }) {
  const values = bars.map(({ value }) => value);
  const show = printerFor(y.unit, values);
  const [lowest, highest] = [Math.min(0, ...values), Math.max(0, ...values)];
  // A share is a part of the whole and is drawn as one, so that 47% is as long in one chart as in the next.
  const most = y.unit === "share" ? 1 : highest;
  const below = (-lowest / (most - lowest || 1)) * 100;
  return (
    <div className="max-w-3xl [container-type:inline-size]">
      {of ? <p className="mb-1 font-display text-lg italic">{of}</p> : y.label !== title && <p className="mb-2 text-sm text-fg-muted">{headed(y.label, y.unit)}</p>}
      <ol>
        {bars.map(({ name, term, value }, i) => (
          <li key={name} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 [@container(min-width:36rem)]:grid-cols-[14rem_minmax(0,1fr)_4.5rem]">
            {/* Where a bar lies under its name, it is nearer to that one than to the next. */}
            <span className="min-w-0 break-words pb-0.5 pt-2.5 text-[0.9375rem] [@container(min-width:36rem)]:py-1"><span className={cn("font-medium", i === about && "font-semibold text-accent-text")}>{name}</span>{term && <span className="text-fg-muted"> {term}</span>}</span>
            <span className={cn("pb-0.5 pt-2.5 text-end text-[0.9375rem] font-medium tabular-nums [@container(min-width:36rem)]:order-last [@container(min-width:36rem)]:py-0", i === about && "font-semibold text-accent-text")}>{show(value)}</span>
            {/* Beside the names the rows leave no gap, so that the line at zero runs through all of them. */}
            <span className="relative col-span-2 h-5 self-stretch [@container(min-width:36rem)]:col-span-1 [@container(min-width:36rem)]:h-auto [@container(min-width:36rem)]:min-h-8">
              <svg aria-hidden="true" className="absolute inset-0 h-full w-full overflow-visible">
                <Bar part={value > 0 ? value / most : value / (lowest || 1)} back={value < 0} below={below} fill={i === about ? CORAL : INK} />
                <line x1={`${below}%`} x2={`${below}%`} y1="0" y2="100%" stroke="rgb(var(--border-strong))" />
              </svg>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** `part` of the room on its side of zero. */
function Bar({ part, back, below, fill }: { part: number; back: boolean; below: number; fill: string }) {
  if (!part) return null;
  const long = `calc(max(${part * 100}%, 2px))`;
  return (
    <svg x={back ? 0 : `${below}%`} width={`${back ? below : 100 - below}%`}>
      <svg y="50%" overflow="visible">
        <rect y={-5} height={10} fill={fill} style={{ x: back ? `calc(100% - ${long})` : "0px", width: long } as React.CSSProperties} />
      </svg>
    </svg>
  );
}
