import { cn } from "@/lib/utils/cn";
import { formatBytes, formatScore, formatShare, formatTime, formatWhole } from "@/lib/utils/format";

/**
 * One number and what it is drawn against. `against` puts a line where another one lies, such as the exact scan's. What the
 * line is, a `LineKey` near the bars says once for all of them, or each says it for itself with `spelledOut`.
 */
export type Value =
  /** A share of the whole, from 0 to 1, such as recall. */
  | { share: number; against?: { name: string; share: number } }
  /** A time, against the longest on show. */
  | { ms: number; max: number; against?: { name: string; ms: number } }
  /** A count, against the most on show, such as how many passages were compared. An average is printed as a whole number. */
  | { count: number; max: number; against?: { name: string; count: number } }
  /** Memory, against the most on show. */
  | { bytes: number; max: number; against?: { name: string; bytes: number } }
  /** Any other score, against the best on show. `min` is the lowest on show, for scores that can be negative. */
  | { score: number; max: number; min?: number; against?: undefined };

type Look = {
  /** What the number is, for people who cannot see where it stands: "Recall of Graph". */
  label: string;
  /** In coral: the one of them that all the rest is about, such as a passage the answer rests on. */
  focus?: boolean;
  /** It did not go on to the next step, so it is drawn lighter. */
  dropped?: boolean;
  /** Says what `against` is in words that everyone sees: "the exact scan 1.4 ms", beside the number, or under the bar where there is no room. */
  spelledOut?: boolean;
  className?: string;
};

type Reading = { part: number; text: string; other?: string; line?: number };

/** A number that starts from nothing, on a bar as long as `max`. `other`, called `name`, is the line across it. */
function fromZero(print: (some: number) => string, some: number, max: number, name?: string, other?: number): Reading {
  const partOf = (one: number) => (max > 0 ? one / max : 0);
  const own = { part: partOf(some), text: print(some) };
  return other === undefined ? own : { ...own, other: `${name} ${print(other)}`, line: partOf(other) };
}

function read(value: Value): Reading {
  if ("share" in value) return fromZero(formatShare, value.share, 1, value.against?.name, value.against?.share);
  if ("ms" in value) return fromZero(formatTime, value.ms, value.max, value.against?.name, value.against?.ms);
  if ("count" in value) return fromZero(formatWhole, value.count, value.max, value.against?.name, value.against?.count);
  if ("bytes" in value) return fromZero(formatBytes, value.bytes, value.max, value.against?.name, value.against?.bytes);
  const { score, max, min = 0 } = value;
  // When all scores on show are the same, each is the best.
  return { part: max > min ? (score - min) / (max - min) : Number(score !== 0), text: formatScore(score) };
}

/** How thick a bar is drawn: a rule rather than a block. */
const THICK = 4;

const percent = (part: number): string => `${Math.min(Math.max(part, 0), 1) * 100}%`;

/** One number as a short rule with the number beside it. It is as wide as the room it is given, and bars under each other end in line whatever they show. */
export function ScoreBar({ label, focus, dropped, spelledOut, className, ...value }: Value & Look) {
  const { part, text, other, line } = read(value);
  const ink = focus ? "rgb(var(--accent))" : dropped ? "rgb(var(--border-strong))" : "rgb(var(--ink))";
  return (
    <span className={cn("flex min-w-0 items-center gap-x-2.5 text-sm", spelledOut && "flex-wrap", className)}>
      <svg aria-hidden="true" height={THICK} className="w-6 grow overflow-visible">
        <rect width="100%" height={THICK} fill="rgb(var(--border))" />
        {part > 0 && <rect width={percent(part)} height={THICK} fill={ink} />}
        {line !== undefined && <Line at={percent(line)} />}
      </svg>
      <span className={cn("min-w-[8ch] shrink-0 whitespace-nowrap tabular-nums", dropped ? "text-fg-muted" : "font-semibold")}>
        <span className="sr-only">{label}: </span>{text}{other && !spelledOut && <span className="sr-only">, {other}</span>}
      </span>
      {other && spelledOut && (
        <span className="basis-full whitespace-nowrap tabular-nums text-fg-muted [@container(min-width:30rem)]:basis-40"><span className="sr-only">, </span>{other}</span>
      )}
    </span>
  );
}

/** Across a bar, longer than the bar is high. */
const Line = ({ at }: { at: string }) => (
  <svg x={at} overflow="visible"><rect x={-1} y={-4} width={2} height={THICK + 8} fill="rgb(var(--fg))" /></svg>
);

/** What the line of `against` is, once for all the bars under or beside it. */
export function LineKey() {
  return (
    <span aria-hidden="true" className="inline-flex items-center gap-2 text-sm text-fg-muted">
      <svg width={24} height={THICK} className="shrink-0 overflow-visible"><rect width="100%" height={THICK} fill="rgb(var(--border))" /><Line at="50%" /></svg>
      Exact scan
    </span>
  );
}
