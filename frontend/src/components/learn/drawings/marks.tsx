import type { IndexKind } from "@/lib/lab/types";
import type { Point } from "./plane";

/**
 * What the drawings are made of: fine ink lines on paper, all of one weight, and coral for the question and for what the
 * search does. The signs are those of the map in Indexes, and a passage that was missed has a dashed ring.
 */

export const INK = "rgb(var(--fg))";
/** The edge of a plane, and a center. Full ink is kept for the lines to what was found. */
export const FIRM = "rgb(var(--fg) / 0.8)";
/** Lines that only divide or connect. */
export const FINE = "rgb(var(--fg) / 0.45)";
export const SKIPPED = "rgb(var(--border-strong))";
export const PAPER = "rgb(var(--surface))";
export const CORAL = "rgb(var(--accent))";
export const PALE = "rgb(var(--accent-soft))";
/** The weight of a line. */
export const LINE = 1.25;

export const path = (points: readonly Point[]) => `M${points.map((point) => point.map((n) => n.toFixed(1)).join(" ")).join("L")}`;
export const line = (from: Point, to: Point) => path([from, to]);

/** A dot in a ring, as a star is marked on a chart. */
export function Question({ at: [x, y], faint }: { at: Point; faint?: boolean }) {
  return <g opacity={faint ? 0.4 : undefined}><circle cx={x} cy={y} r={6.5} fill={PAPER} stroke={CORAL} strokeWidth={LINE} /><circle cx={x} cy={y} r={3.5} fill={CORAL} /></g>;
}

/** The kinds that keep a short code in place of each vector. */
const CODED: readonly IndexKind[] = ["ivfpq", "hnswpq", "opqivfpq"];

/** A stored vector, or the code that is kept of it: in ink if the question was compared with it, else only outlined. */
export function Stored({ at: [x, y], kind, compared }: { at: Point; kind: IndexKind; compared?: boolean }) {
  if (CODED.includes(kind)) return <path d={[0, 1, 2, 3].map((part) => `M${x - 4.5 + part * 3} ${y - 3}v6`).join("")} stroke={compared ? INK : SKIPPED} strokeWidth={compared ? 1.75 : 1} />;
  return <circle cx={x} cy={y} r={compared ? 3 : 2.6} fill={compared ? INK : PAPER} stroke={compared ? INK : SKIPPED} strokeWidth={compared ? 0 : 1} />;
}

/** The center of a cell: filled if the cell is searched, and in ink if the question was only compared with it. */
export function Center({ at: [x, y], searched, compared = true, size = 5 }: { at: Point; searched?: boolean; compared?: boolean; size?: number }) {
  return <path d={`M${x} ${y - size}l${size} ${size}-${size} ${size}-${size}-${size}Z`} fill={searched ? CORAL : PAPER} stroke={searched ? CORAL : compared ? FIRM : SKIPPED} strokeWidth={LINE} strokeLinejoin="round" />;
}

export const Found = ({ d }: { d: string }) => <path d={d} stroke={INK} strokeWidth={LINE} strokeLinecap="round" />;

export function Missed({ at: [x, y] }: { at: Point }) {
  return <circle cx={x} cy={y} r={8.5} fill="none" stroke={INK} strokeWidth={LINE} strokeDasharray="3 2.5" />;
}

export const Way = ({ through }: { through: readonly Point[] }) => (
  <path d={path(through)} fill="none" stroke={CORAL} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
);
