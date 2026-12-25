"use client";

import * as React from "react";
import { cn } from "@/lib/utils/cn";
import { fileTitle } from "@/components/files/kinds";
import { formatNumber } from "@/lib/utils/format";
import { MarkNumber, RINGS } from "./MarkChip";
import type { Mark } from "./marks";
import type { Files } from "./names";
import { SHAPES, TONES, type Look } from "./tints";

const FEW = 8;

/** The mark of a file, as its dots are drawn. */
export function Swatch({ look: { shape, tone, fill } }: { look: Look }) {
  const ink = `rgb(var(${TONES[tone]}))`;
  return (
    <svg aria-hidden="true" data-look={`${shape} ${tone} ${fill}`} width={14} height={14} viewBox="-8 -8 16 16" strokeLinejoin="round" className="shrink-0">
      <path d={SHAPES[shape]} fill={ink} stroke={ink} strokeWidth={fill === "none" ? 3.4 : 1.5} />
      {fill === "none" && <path d={SHAPES[shape]} fill="rgb(var(--bg))" />}
    </svg>
  );
}

/** A small mark with a name: no box, and high enough to be pressed. */
const NAMED = "inline-flex min-h-10 max-w-full items-center gap-2 rounded text-[0.9375rem] transition-colors hover:text-accent-text [@media(pointer:coarse)]:min-h-11";

/** Which mark is which file, the largest first. Pressing files leaves only those in full ink. */
export function FileLegend({ files, looks, picked, onPick }: {
  files: Files; looks: Look[]; picked: ReadonlySet<number>; onPick: (picked: ReadonlySet<number>) => void;
}) {
  const [all, setAll] = React.useState(false);
  const order = files.names.map((_, file) => file).sort((a, b) => files.sizes[b] - files.sizes[a] || a - b);
  // A file that is picked is always in sight, so that it can be let go of again.
  const shown = all || order.length <= FEW + 1 ? order : order.filter((file, place) => place < FEW || picked.has(file));
  const toggle = (file: number) => {
    const next = new Set(picked);
    if (!next.delete(file)) next.add(file);
    onPick(next);
  };
  return (
    <div role="group" aria-label="Files on the map" className="flex flex-wrap items-center gap-x-6">
      {shown.map((file) => (
        <button key={file} type="button" aria-pressed={picked.has(file)} onClick={() => toggle(file)} title={files.names[file] ?? undefined} className={cn(NAMED, picked.size > 0 && !picked.has(file) && "text-fg-muted")}>
          <Swatch look={looks[file]} />
          <bdi dir="auto" className={cn("max-w-[14rem] truncate font-display text-base italic", picked.has(file) && "underline decoration-accent decoration-2 underline-offset-4")}>{fileTitle(files.names[file])}</bdi>
          <span className="text-sm text-fg-muted [font-variant-numeric:tabular-nums]">{formatNumber(files.sizes[file])}<span className="sr-only"> passages</span></span>
        </button>
      ))}
      {shown.length < order.length && <button type="button" onClick={() => setAll(true)} className={cn(NAMED, "underline decoration-1 underline-offset-4")}>{order.length - shown.length} more files</button>}
      {picked.size > 0 && <button type="button" onClick={() => onPick(new Set())} className="link min-h-10 text-[0.9375rem]">Show all</button>}
    </div>
  );
}

const INDEX = "rgb(var(--ink))";

const DRAWN = {
  question: <span className="grid h-[1.125rem] w-[1.125rem] place-items-center rounded-full bg-accent font-display text-[0.8125rem] leading-none text-accent-fg before:content-['?']" />,
  middle: <svg width="16" height="16" viewBox="0 0 16 16"><path d="M8 1.5 14.5 8 8 14.5 1.5 8z" fill={INDEX} /></svg>,
  shut: <svg width="16" height="16" viewBox="0 0 16 16"><path d="M8 2.5 13.5 8 8 13.5 2.5 8z" fill="none" stroke={INDEX} strokeWidth="1.5" /></svg>,
  link: <svg width="22" height="16" viewBox="0 0 22 16"><path d="M1 11 21 5" stroke={INDEX} strokeWidth="1" /></svg>,
  way: <svg width="22" height="16" viewBox="0 0 22 16"><path d="M2 11 20 5" stroke={INDEX} strokeWidth="2.5" strokeLinecap="round" /></svg>,
  gap: <svg width="22" height="16" viewBox="0 0 22 16"><path d="M2 11 20 5" stroke={INDEX} strokeWidth="2" strokeDasharray="1 5" strokeLinecap="round" /></svg>,
  upper: <svg width="18" height="18" viewBox="0 0 18 18"><circle cx="9" cy="9" r="7" fill="rgb(var(--bg))" stroke={INDEX} strokeWidth="1.5" /></svg>,
  compared: <svg width="14" height="14" viewBox="0 0 14 14"><circle cx="7" cy="7" r="5.5" fill={INDEX} /></svg>,
} as const;

export type KeyItem = { sign: keyof typeof DRAWN | Mark["kind"]; words: string };

/** As on the map: a dot in a ring, and beside it a number, or a cross for one that was missed. */
const Marked = ({ kind }: { kind: Mark["kind"] }) => (
  <span className="flex items-center">
    <svg width="18" height="18" viewBox="0 0 18 18"><circle cx="9" cy="9" r="7.5" fill="none" {...RINGS[kind]} /><circle cx="9" cy="9" r="4" fill={INDEX} /></svg>
    <MarkNumber mark={{ id: -1, kind, place: 1 }} />
  </span>
);

const isMark = (sign: KeyItem["sign"]): sign is Mark["kind"] => sign === "found" || sign === "missed" || sign === "instead";

/** What each sign on the map means. */
export function Key({ items }: { items: KeyItem[] }) {
  return (
    <ul aria-label="What the signs mean" className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-fg-muted">
      {items.map(({ sign, words }) => (
        <li key={sign} className="flex items-center gap-2">
          <span aria-hidden="true" className="grid min-w-6 place-items-center">{isMark(sign) ? <Marked kind={sign} /> : DRAWN[sign]}</span>
          {words}
        </li>
      ))}
    </ul>
  );
}
