import { MarkPaths } from "@/components/charts/MarkPaths";
import { cn } from "@/lib/utils/cn";
import { markInk, markShape, type Look } from "./looks";

/** The mark of a line, as large as the text around it. It always goes beside a name. */
export function LookMark({ look: { mark, color }, className }: { look: Look; className?: string }) {
  return (
    <svg viewBox="-8 -8 16 16" width="1em" height="1em" aria-hidden="true" strokeLinejoin="round" className={cn("shrink-0 overflow-visible", className)} style={{ color }}>
      <MarkPaths shape={markShape(mark)} ink={markInk(mark)} />
    </svg>
  );
}

/** A piece of a line with its mark on it, for the names over a chart. */
export function LineSample({ look: { mark, color, dash } }: { look: Look }) {
  return (
    <svg viewBox="-15 -8 30 16" width="30" height="16" aria-hidden="true" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
      {/* From both ends inwards, so that a broken line looks the same on either side of the mark. */}
      <path d="M-14 0H0M14 0H0" strokeDasharray={dash} />
      <path d={markShape(mark)} fill="rgb(var(--bg))" stroke="rgb(var(--bg))" strokeWidth={6} transform="scale(0.62)" />
      <g color={color} transform="scale(0.62)"><MarkPaths shape={markShape(mark)} ink={markInk(mark)} /></g>
    </svg>
  );
}
