"use client";

import * as React from "react";
import { ScoreBar } from "@/components/charts/ScoreBar";
import { DataTable } from "@/components/ui/DataTable";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { ChevronIcon } from "@/components/ui/icons";
import { Note } from "@/components/ui/Note";
import { Waiting } from "@/components/ui/Section";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { metricsApi } from "@/lib/api";
import type { UsageReport } from "@/lib/api/types";
import { useLatest } from "@/lib/hooks/useLatest";
import { inARow } from "@/lib/lab/words";
import { COUNTED, COUNTED_WITH_PIPELINES, PUBLIC_PAGE_NAMES, PUBLIC_PAGE_NAMES_WITH_PIPELINES } from "@/lib/usageWords";
import { cn } from "@/lib/utils/cn";
import { formatNumber, plural } from "@/lib/utils/format";
import { dayName, DayColumns, LowMark, Trend } from "./DayColumns";
import { PartHeading } from "./Part";

const PERIODS = { 7: "7 days", 30: "30 days", 90: "90 days" } as const;
type Period = keyof typeof PERIODS;

/** The steps from a new account to an index, in the order most people take them. The server follows the accounts made in the period through all of them. */
const PATH = [["signed_up", "Signed up"], ["added_a_file", "Added a file"], ["asked", "Asked a question"], ["built_an_index", "Built an index"]] as const;

const FEW = "fewer than 3 accounts";
const accounts = (count: number | null): string => (count === null ? FEW : plural(count, "account"));
const nameIn = (names: Readonly<Record<string, string>>, name: string): string => (Object.hasOwn(names, name) ? names[name] : name);
const FEATURE_NAMES = Object.fromEntries(Object.entries({ ...COUNTED, ...COUNTED_WITH_PIPELINES }).map(([name, { what }]) => [name, what]));

/** What all accounts but the admin's did, added up by day, for the admin. The server gives no number with fewer than 3 accounts behind it, and none of today. */
export function UsagePanel() {
  const [days, setDays] = React.useState<Period>(30);
  const { last: report, loading, error, retry } = useLatest({ key: String(days), ask: (signal) => metricsApi.getUsageReport(days, signal) });
  return (
    <>
      <div className="mb-10 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <p className="max-w-[50ch] text-fg-muted">
          What all accounts but the admin’s did here, added up, for days that are over. A number with fewer than 3 accounts behind it is not given.
        </p>
        {report?.on !== false && (
          <SegmentedControl
            label="Period" value={String(days)} onChange={(next) => setDays(Number(next) as Period)}
            options={Object.entries(PERIODS).map(([value, label]) => ({ value, label }))}
          />
        )}
      </div>
      {error ? <ErrorBox title="How the site is used could not be loaded" error={error} onRetry={retry} />
        : !report ? <Waiting label="Loading how the site is used" />
          : !report.on ? (
            <Note title="Counting is off on this server">
              No page sends anything, and nothing is counted. Whoever runs the server can turn it on with the setting <code className="break-all font-mono text-sm">RAG_USAGE__COUNTED</code>.
            </Note>
          ) : <div aria-busy={loading} className={cn("space-y-12 transition-opacity", loading && "opacity-50")}><Report report={report} /></div>}
    </>
  );
}

function Report({ report: { days, active, features, path, public: pages, not_counted } }: { report: UsageReport }) {
  const steps = PATH.map(([key, name]) => ({ key, name, count: path[key] }));
  const furthest = Math.max(...steps.map(({ count }) => count ?? 0));
  const done = rowsOf(features.map(({ name, counts }) => ({ name: nameIn(FEATURE_NAMES, name), counts })));
  const told = done.filter(({ total }) => total !== null);
  const untold = done.filter(({ total }) => total === null);
  const read = rowsOf(pages.map(({ page, counts }) => ({ name: nameIn({ ...PUBLIC_PAGE_NAMES, ...PUBLIC_PAGE_NAMES_WITH_PIPELINES }, page), counts })));
  return (
    <>
      <Block title="Accounts active each day">
        {active.some((count) => count !== null)
          ? <><DayColumns label="Accounts active each day" days={days} counts={active} say={accounts} />{active.includes(null) && <LowMark className="mt-1" />}</>
          : <p className="mt-2">On each of these days fewer than 3 accounts used the site.</p>}
      </Block>

      <Block title="What was done" description="How often, and how it went from day to day. All rows have one scale. A row leaves out the days on which fewer than 3 accounts did it.">
        {told.length > 0 && <Rows rows={told} days={days} />}
        {untold.length > 0 && (
          <p className={cn("max-w-[50ch] text-fg-muted", told.length ? "mt-4" : "mt-2")}>
            Done by fewer than 3 accounts on each of these days, if at all: {inARow(untold.map(({ name }) => name.toLowerCase()))}.
          </p>
        )}
      </Block>

      <Block title="From signing up to building an index" description="The accounts made in this time, and how many of those have done each of the others at least once.">
        <ol className="mt-4 divide-y divide-border border-b border-t border-border border-t-accent">
          {steps.map(({ key, name, count }) => (
            <li key={key} className="grid grid-cols-[8.5rem_minmax(0,1fr)] items-center gap-x-4 py-2.5 sm:grid-cols-[13rem_minmax(0,1fr)]">
              <span>{name}</span>
              {count === null ? <span className="text-sm text-fg-muted">Fewer than 3 accounts</span> : <ScoreBar label="Accounts" count={count} max={furthest} className="max-w-[36rem]" />}
            </li>
          ))}
        </ol>
      </Block>

      <Block title="Pages opened by visitors who are not signed in" description="One number for each page and day. Nothing tells one visitor from another, so these are visits and not people.">
        <Rows rows={read} days={days} />
      </Block>

      <p className="max-w-[50ch] text-fg-muted">
        {not_counted === null ? "Fewer than 3 accounts have" : `${plural(not_counted, "account")} ${not_counted === 1 ? "has" : "have"}`} turned counting off. What those do is in none of these numbers.
      </p>

      <details>
        <summary className="font-semibold">All the numbers by day<ChevronIcon /></summary>
        <div className="mt-4 space-y-8">
          <ByDay caption="What accounts did each day" days={days} columns={[{ name: "Active accounts", counts: active }, ...done]} />
          <ByDay caption="Pages opened each day by visitors who are not signed in" days={days} columns={read} />
        </div>
      </details>
    </>
  );
}

function Block({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section className="min-w-0">
      <PartHeading>{title}</PartHeading>
      {description && <p className="mt-1 max-w-[62ch] text-[0.9375rem] text-fg-muted">{description}</p>}
      {children}
    </section>
  );
}

interface Row {
  name: string;
  counts: readonly (number | null)[];
  /** Of the days that have a number. Null where none has. */
  total: number | null;
}

/** The most frequent first. */
function rowsOf(all: ReadonlyArray<Pick<Row, "name" | "counts">>): Row[] {
  const totalOf = (counts: Row["counts"]) => counts.reduce<number | null>((sum, count) => (count === null ? sum : (sum ?? 0) + count), null);
  return all.map((row) => ({ ...row, total: totalOf(row.counts) })).sort((a, b) => (b.total ?? -1) - (a.total ?? -1));
}

/** Each with its total and its days, as small columns on one scale. */
function Rows({ rows, days }: { rows: readonly Row[]; days: readonly string[] }) {
  const highest = Math.max(1, ...rows.flatMap(({ counts }) => counts.map((count) => count ?? 0)));
  return (
    <ul className="mt-4 divide-y divide-border border-b border-t border-border border-t-accent">
      {rows.map(({ name, counts, total }) => {
        const most = Math.max(...counts.map((count) => count ?? 0));
        return (
          <li key={name} className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-4 gap-y-1 py-2.5 sm:grid-cols-[13rem_minmax(0,1fr)_4rem]">
            <span>{name}</span>
            <span className="text-end font-semibold tabular-nums sm:order-last">
              {formatNumber(total)}
              {most > 0 && <span className="sr-only">, most on {dayName(days[counts.lastIndexOf(most)])}, {formatNumber(most)}</span>}
            </span>
            <Trend counts={counts} most={highest} className="max-sm:col-span-2" />
          </li>
        );
      })}
    </ul>
  );
}

/** The latest day first. */
function ByDay({ caption, days, columns }: { caption: string; days: readonly string[]; columns: ReadonlyArray<Pick<Row, "name" | "counts">> }) {
  return (
    <DataTable caption={caption} compact pinFirst head={["Day", ...columns.map(({ name }) => ({ label: name, right: true }))]}>
      {days.map((day, i) => (
        <tr key={day}>
          <td className="whitespace-nowrap font-semibold">{dayName(day, "short")}</td>
          {columns.map(({ name, counts }) => (
            // It holds what is only read out, which would else lie outside the table's frame and widen the page.
            <td key={name} className="relative whitespace-nowrap text-end tabular-nums">
              {counts[i] === null ? <span className="text-fg-muted"><span aria-hidden="true">&lt;3</span><span className="sr-only">{FEW}</span></span> : formatNumber(counts[i])}
            </td>
          ))}
        </tr>
      )).reverse()}
    </DataTable>
  );
}
