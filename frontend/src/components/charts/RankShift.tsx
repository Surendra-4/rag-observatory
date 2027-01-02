"use client";

import * as React from "react";
import { ArrowUpIcon } from "@/components/ui/icons";
import { cn } from "@/lib/utils/cn";
import styles from "./RankShift.module.css";
import { useChoice, usePointed } from "./hooks";
import { Sentence } from "./Sentence";
import { GAP, climbOf, describeShift, shiftLines, shiftRows, summarizeShifts, type Outcome, type Ranking, type ShiftPassage, type ShiftRow } from "./shifts";

/**
 * Where each passage stood before a step and where it stands after it. The passages are named beside the outcome (`to`),
 * and a line ties each to its place in the ranking it came from. With two of those (word search and meaning search,
 * merged) one stands on either side and the lines meet in the middle. One passage is coral, the one that the words under the
 * chart are about: the first, or whichever is pointed at or pressed. What did not go on is drawn lighter, below the rest.
 * Where the chart is narrower than 640px, the places are figures beside each passage, with a mark for "rose" or "fell".
 */
export function RankShift({ label, passages, from, to, selected, onSelect, className }: {
  /** What the chart is, for people who cannot see it: "How the two searches were merged". */
  label: string;
  passages: readonly ShiftPassage[];
  from: readonly [Ranking] | readonly [Ranking, Ranking];
  to: Outcome;
  /** The passage that is pressed. Left out, the chart keeps it to itself. */
  selected?: string | null;
  /** Says which passage was pressed, or null when it was let go. */
  onSelect?: (id: string | null) => void;
  className?: string;
}) {
  const [chosen, press] = useChoice(selected, onSelect);
  const [pointed, pointing] = usePointed();
  const rows = React.useMemo(() => shiftRows(passages, from, to), [passages, from, to]);
  if (!rows.length) return <p className={cn("text-fg-muted", className)}>No passages to show.</p>;

  const active = rows.find((row) => row.passage.id === (pointed ?? chosen));
  const about = (active ?? rows[0]).passage.id;
  const kept = rows.filter((row) => !row.dropped).length;
  const height = Math.max(rows.length + (kept < rows.length ? GAP : 0), ...from.map((ranking) => ranking.order.length));
  const [left, right] = from;
  const lines = (source: number) => <Lines rows={rows} source={source} height={height} about={about} dimmed={active !== undefined} />;
  const places = (ranking: Ranking) => <Places ranking={ranking} rows={rows} about={about} />;
  return (
    <figure aria-label={label} className={cn(styles.chart, "max-w-3xl", className)}>
      <p className="mb-4 max-w-[50ch]">{summarizeShifts(rows, from, to)}</p>
      <div className={cn(styles.body, right && styles.two)} {...pointing}>
        {/* The names need more room than the columns under them have. */}
        {right ? (
          <div className="col-span-full grid grid-cols-[1fr_auto_1fr] gap-x-3">
            <Heading ranking={left} /><Heading ranking={to} className="text-center" /><Heading ranking={right} className="text-right" />
          </div>
        ) : <div className={styles.headings}><Heading ranking={left} /><Heading ranking={to} /></div>}

        {places(left)}
        {lines(0)}
        {/* The rule over the first row takes no room, so that the lines still meet the middle of each. */}
        <ol className="shadow-[0_-1px_0_rgb(var(--border))]">
          {rows.map((row, i) => (
            <React.Fragment key={row.passage.id}>
              {i === kept && <li aria-hidden="true" className="flex items-end px-2 pb-1 text-[0.8125rem] font-medium text-fg-muted" style={{ height: `calc(var(--row) * ${GAP})` }}>Left out</li>}
              <Row row={row} name={describeShift(row, from, to)} about={about === row.passage.id} pressed={chosen === row.passage.id} onPress={press} />
            </React.Fragment>
          ))}
        </ol>
        {right && lines(1)}
        {right && places(right)}
      </div>
      <Sentence all={rows.map((row) => describeShift(row, from, to))}>{describeShift(active ?? rows[0], from, to)}</Sentence>
    </figure>
  );
}

function Heading({ ranking, className }: { ranking: Ranking; className?: string }) {
  return (
    <p className={cn("self-end pb-2 text-sm font-semibold leading-tight", className)}>
      {ranking.name}
      {ranking.term && <span className="block text-[0.8125rem] font-medium text-fg-muted">{ranking.term}</span>}
    </p>
  );
}

/** A place, set as a number in a book: no disc and no box around it. */
const PLACE = "grid h-6 min-w-6 shrink-0 place-items-center px-0.5 leading-none tabular-nums transition-colors duration-150";

/** The places of a ranking the passages came from. Pointing at one shows whose it is; the passage's own button is what the keyboard reaches. */
function Places({ ranking, rows, about }: { ranking: Ranking; rows: readonly ShiftRow[]; about: string }) {
  const dropped = new Set(rows.filter((row) => row.dropped).map((row) => row.passage.id));
  return (
    <div aria-hidden="true" className={styles.ranking}>
      {ranking.order.map((id, i) => (
        <span key={i} data-item={id ?? undefined} className="flex h-[var(--row)] items-center justify-center">
          {id && <span className={cn(PLACE, "text-sm font-semibold", id === about ? "text-accent-text" : dropped.has(id) && "text-fg-muted")}>{i + 1}</span>}
        </span>
      ))}
    </div>
  );
}

function Lines({ rows, source, height, about, dimmed }: { rows: readonly ShiftRow[]; source: number; height: number; about: string; /** Whether the others step back. */ dimmed: boolean }) {
  const [near, far] = source === 0 ? [0, 100] : [100, 0];
  const lines = shiftLines(rows, source);
  // The one it is about goes over all the others.
  const drawn = [...lines.filter((line) => line.id !== about), ...lines.filter((line) => line.id === about)];
  return (
    <div aria-hidden="true" className={cn("relative", styles.lines)}>
      <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" fill="none" className={cn("absolute inset-0 h-full w-full", source === 0 ? styles.fromLeft : styles.fromRight)}>
        {drawn.map(({ id, dropped, start, end }) => (
          <path
            key={id} d={`M${near} ${start}C50 ${start} 50 ${end} ${far} ${end}`} vectorEffect="non-scaling-stroke"
            stroke={`rgb(var(--${id === about ? "accent" : dropped ? "border-strong" : "fg-muted"}))`} strokeWidth={id === about ? 2 : 1} strokeDasharray={dropped ? "3 3" : undefined}
            className={cn("transition-opacity duration-150", dimmed && id !== about && "opacity-40")}
          />
        ))}
      </svg>
    </div>
  );
}

function Row({ row, name, about, pressed, onPress }: { row: ShiftRow; name: string; about: boolean; pressed: boolean; onPress: (id: string) => void }) {
  const { passage, from, to, dropped } = row;
  const climb = climbOf(row);
  // With one ranking the row itself says how far the passage went.
  const place = (source: number) => <Place place={from[source]} to={from.length > 1 ? to : null} last={source > 0} />;
  return (
    <li className={cn("flex h-[var(--row)] items-center border-b border-border", styles.row, dropped && "text-fg-muted")}>
      {place(0)}
      <button
        type="button" aria-pressed={pressed} data-item={passage.id} onClick={() => onPress(passage.id)}
        className={cn(
          "relative flex h-full min-w-0 flex-1 items-center text-left leading-tight transition-colors duration-150 hover:bg-surface-raised",
          styles.press, pressed && "bg-accent-soft",
        )}
      >
        {/* The whole sentence is its name. As a label it would be another one than what is seen on the button, which a voice command goes by. */}
        <span className="sr-only">{name}</span>
        {from.map((at, source) => at === null && (
          // An open end: it had no place on this side.
          <span key={source} className={cn("absolute top-1/2 h-[7px] w-[7px] -translate-y-1/2 rounded-full border border-border-strong", styles.open, source === 0 ? "-left-3" : "-right-3")} />
        ))}
        <span aria-hidden="true" className={cn(PLACE, to === null ? "text-sm" : "font-display text-[1.25rem]", about && "text-accent-text")}>{to ?? "out"}</span>
        <span aria-hidden="true" className={cn("min-w-0 flex-1", styles.words)}>
          <bdi className="block truncate font-display text-[1.0625rem] italic underline decoration-accent/50 decoration-1 underline-offset-4">{passage.title}</bdi>
          {passage.detail && <span className="block shrink-0 text-sm text-fg-muted">{passage.detail}</span>}
        </span>
        {!!climb && <span aria-hidden="true" className="flex shrink-0 items-center gap-0.5 text-sm font-semibold tabular-nums"><Went up={climb > 0} />{Math.abs(climb)}</span>}
      </button>
      {from.length > 1 && place(1)}
    </li>
  );
}

/** Where a passage stood in one ranking, for a chart too narrow for lines. With `to`, its place now, also whether it rose or fell. */
function Place({ place, to, last }: { place: number | null; to: number | null; last: boolean }) {
  const went = place !== null && to !== null ? place - to : 0;
  return (
    <span aria-hidden="true" data-place={place ?? "none"} className={cn("flex w-10 shrink-0 items-center gap-0.5 font-semibold tabular-nums", last && "flex-row-reverse", styles.place)}>
      <span className={cn("min-w-5", last && "text-right", place === null && "text-sm text-fg-muted")}>{place ?? "none"}</span>
      {went !== 0 && <Went up={went > 0} />}
    </span>
  );
}

const Went = ({ up }: { up: boolean }) => <ArrowUpIcon className={cn(!up && "rotate-180")} />
