import { cn } from "@/lib/utils/cn";

/** The room for the drawing, in pixels: it is shown at this size, so that its letters are as large as they say. */
const [WIDTH, HEIGHT] = [264, 148];
const EDGE = { top: 22, right: 54, bottom: 24, left: 12 };

export interface Scale {
  from: number;
  to: number;
  /** Its steps multiply. */
  log?: boolean;
}

export interface Line {
  points: readonly { x: number; y: number }[];
  /** Drawn lighter: what the other is compared with. */
  quiet?: boolean;
  /** Its name, written beside it where it runs free. */
  name?: { text: string; x: number; y: number; side: "above" | "below" | "before" };
}

export interface Note {
  x: number;
  y: number;
  text: string;
  /** Which side of its point it stands on; under it is a little to the right too. */
  side: "above" | "after" | "under";
  /** The one thing to see. */
  marked?: boolean;
}

/**
 * A chart to read at a glance beside a title: ink lines on one fine rule, with the few numbers that matter written where
 * they lie, and the one to look at in coral. What it measures stands under it, in words.
 */
export function SmallChart({ label, x, y, ticks, lines, notes, caption, className }: {
  /** What it shows, with its numbers, for whoever cannot see it. */
  label: string;
  x: Scale;
  y: Scale;
  /** The values named along the foot. */
  ticks: readonly { at: number; text: string; marked?: boolean }[];
  lines: readonly Line[];
  notes: readonly Note[];
  caption: string;
  className?: string;
}) {
  const along = ({ from, to, log }: Scale, value: number) => (log ? Math.log(value / from) / Math.log(to / from) : (value - from) / (to - from));
  const px = (value: number) => EDGE.left + along(x, value) * (WIDTH - EDGE.left - EDGE.right);
  const py = (value: number) => HEIGHT - EDGE.bottom - along(y, value) * (HEIGHT - EDGE.top - EDGE.bottom);
  const foot = HEIGHT - EDGE.bottom;
  return (
    <figure className={cn("w-[16.5rem] max-w-full", className)}>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={label} className="block h-auto w-full overflow-visible font-sans text-[0.75rem] tabular-nums">
        <path d={`M0 ${foot + 0.5}H${WIDTH - EDGE.right + 6}`} className="stroke-border-strong" strokeWidth={1} />
        {ticks.map(({ at, text, marked }) => (
          <g key={at}>
            <path d={`M${px(at).toFixed(1)} ${foot}v4`} className={marked ? "stroke-accent" : "stroke-border-strong"} />
            <text x={px(at)} y={foot + 17} textAnchor="middle" className={marked ? "fill-accent-text font-semibold" : "fill-fg-muted"}>{text}</text>
          </g>
        ))}
        {notes.filter(({ marked }) => marked).map((note) => <path key={`${note.x} ${note.y}`} d={`M${px(note.x).toFixed(1)} ${foot}V${py(note.y).toFixed(1)}`} className="stroke-accent" strokeWidth={1} strokeDasharray="1 3" strokeLinecap="round" />)}
        {lines.map(({ points, quiet }, i) => (
          <path key={i} d={`M${points.map((point) => `${px(point.x).toFixed(1)} ${py(point.y).toFixed(1)}`).join("L")}`} className={quiet ? "stroke-border-strong" : "stroke-fg"} strokeWidth={1.5} strokeLinejoin="round" fill="none" />
        ))}
        {lines.map(({ name }) => name && (
          <text key={name.text} x={px(name.x) - (name.side === "before" ? 8 : 0)} y={py(name.y) + (name.side === "below" ? 17 : name.side === "above" ? -8 : -2)} textAnchor={name.side === "before" ? "end" : "middle"} className="fill-fg-muted">{name.text}</text>
        ))}
        {notes.map((note) => {
          const [cx, cy] = [px(note.x), py(note.y)];
          const at = note.side === "above" ? { x: cx, y: cy - 9, textAnchor: "middle" as const } : note.side === "after" ? { x: cx + 8, y: cy + 4 } : { x: cx + 7, y: cy + 14 };
          return (
            <g key={`${note.x} ${note.y} ${note.text}`}>
              <circle cx={cx} cy={cy} r={note.marked ? 4 : 2.5} className={note.marked ? "fill-accent" : "fill-fg"} />
              <text {...at} className={note.marked ? "fill-accent-text text-[0.8125rem] font-semibold" : "fill-fg"}>{note.text}</text>
            </g>
          );
        })}
      </svg>
      <figcaption className="mt-2 font-display text-[0.9375rem] italic leading-snug text-fg-muted">{caption}</figcaption>
    </figure>
  );
}
