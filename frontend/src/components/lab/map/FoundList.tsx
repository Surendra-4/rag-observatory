"use client";

import { cn } from "@/lib/utils/cn";
import { formatPlace } from "@/lib/utils/format";
import { MarkChip } from "./MarkChip";
import type { Mark } from "./marks";
import type { DotName } from "./names";

/** The passages marked on the map, in order. Looking at one, by pointer or keyboard, marks its dot. */
export function FoundList({ label, marks, nameOf, selected, onPoint, onSelect }: {
  label: string;
  marks: Mark[];
  nameOf: (id: number) => DotName;
  selected: number | null;
  onPoint: (id: number | null) => void;
  onSelect: (id: number | null) => void;
}) {
  const nearest = marks.filter((mark) => mark.kind !== "instead").length;
  return (
    <ol aria-label={label} className="divide-y divide-border">
      {marks.map((mark) => {
        const { title, detail, preview } = nameOf(mark.id);
        return (
          <li key={`${mark.kind}-${mark.id}`}>
            <button
              type="button" aria-pressed={mark.id === selected} onClick={() => onSelect(mark.id === selected ? null : mark.id)}
              onFocus={() => onPoint(mark.id)} onBlur={() => onPoint(null)} onPointerEnter={() => onPoint(mark.id)} onPointerLeave={() => onPoint(null)}
              className={cn("flex w-full items-start gap-3 px-2 py-3 text-left hover:bg-surface-raised", mark.id === selected && "bg-accent-soft")}
            >
              <MarkChip mark={mark} />
              <span className="min-w-0 flex-1">
                <bdi dir="auto" className="block truncate font-display text-[1.0625rem] italic leading-6">{title}</bdi>
                <span className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="text-fg-muted">{detail}</span>
                  {mark.score !== undefined && <Closeness score={mark.score} />}
                </span>
                {mark.kind === "missed" && <span className="block text-sm font-semibold">Missed: {formatPlace(mark.place)} nearest by the exact scan</span>}
                {mark.kind === "instead" && <span className="block text-sm font-semibold">Not one of the {nearest} nearest</span>}
                {preview && <span dir="auto" className="mt-1 line-clamp-2 text-[0.9375rem] leading-snug">{preview}</span>}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** Cosine similarity, 1 being the same direction, as a number and a short bar. */
function Closeness({ score }: { score: number }) {
  return (
    <span className="flex shrink-0 items-center gap-2 [font-variant-numeric:tabular-nums]">
      <span aria-hidden="true" className="h-1 w-10 overflow-hidden bg-border"><span className="block h-full bg-ink" style={{ width: `${Math.min(Math.max(score, 0), 1) * 100}%` }} /></span>
      <span className="sr-only">similarity </span>{score.toFixed(2)}
    </span>
  );
}
