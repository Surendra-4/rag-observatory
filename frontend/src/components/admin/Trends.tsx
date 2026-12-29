"use client";

import * as React from "react";
import Link from "next/link";
import { DayColumns, dayName } from "@/components/dashboard/DayColumns";
import { Part } from "@/components/dashboard/Part";
import { DataTable } from "@/components/ui/DataTable";
import { ChevronIcon } from "@/components/ui/icons";
import type { AdminDay, AdminOverview } from "@/lib/api/types";
import { formatNumber, plural } from "@/lib/utils/format";
import { hourAndMinute, inLocalHours, known, NOT_KNOWN, offsetHere, offsetName, runningTotals, sum } from "./words";

type Counts = ReadonlyArray<number | null>;

const say = (one: string, many = `${one}s`) => (n: number | null): string => (n === null ? NOT_KNOWN : plural(n, one, many));
const most = (counts: Counts): number => Math.max(0, ...counts.map((count) => count ?? 0));

/** A budget of the day is drawn as a line where the busiest day is at least a fifth of it. Above that it would press every column flat, and words say it. */
const DRAWN_UP_TO = 5;

/** The charts of the period, day by day, and by hour of the day. Every number is also in the table at the end. */
export function Trends({ overview: { days: period, by_day, by_hour, chat, errors, accounts } }: { overview: AdminOverview }) {
  const days = by_day.map(({ day }) => day);
  const column = (name: Exclude<keyof AdminDay, "day">): Array<number | null> => by_day.map((day) => day[name]);
  const added = column("new_accounts");
  const totals = runningTotals(accounts.total, added);
  const last = days.length - 1;
  const inAll = (counts: Counts) => `${known(sum(counts))} in these ${period} days.`;
  const work = [column("questions"), column("searches"), column("files_added")];
  const opened = [column("page_opens"), column("visitor_reads")];
  const calls = chat === null ? column("chat_calls").map(() => null) : column("chat_calls");
  const allowed = chat?.today.calls_allowed ?? null;
  const failed = column("errors");
  // The server deletes its record of failures after a while, and then has no number for the day: a low grey mark on the chart.
  const forgotten = failed.includes(null) && failed.some((count) => count !== null);
  const budget = allowed !== null && allowed <= DRAWN_UP_TO * Math.max(most(calls), 1) ? { at: allowed, name: `Day’s budget: ${formatNumber(allowed)}` } : undefined;
  return (
    <Part title={`The last ${period} days`} description="Day by day, in UTC. Point at a day, press it or use the arrow keys to read its number.">
      <div className="space-y-10">
        <div className="grid gap-x-10 gap-y-10 md:grid-cols-2">
          <Chart title="New accounts" note={inAll(added)} days={days} counts={added} say={say("new account")} />
          <Chart
            title="Accounts in all" note={`${known(accounts.total)} now.`} days={days} counts={totals} say={say("account")}
            summary={`From ${known(totals[0])} on ${days.length ? dayName(days[0]) : ""} to ${known(totals[last])} on ${days.length ? dayName(days[last]) : ""}.`}
          />
          <Chart title="Active accounts" note="Accounts that did something on the day." days={days} counts={column("active_accounts")} say={say("account")} />
          <Chart title="Calls to the chat model" note={<ChatNote chat={chat} drawn={!!budget} />} days={days} counts={calls} say={say("call")} mark={budget} />
        </div>
        <div className="grid gap-x-10 gap-y-10 md:grid-cols-2 xl:grid-cols-3">
          {/* The middle one is not the "Searches" of the accounts below, which count the search made for each question too. */}
          {(["Questions asked", "Searches with passages only", "Files added"] as const).map((title, i) => (
            <Chart
              key={title} title={title} note={inAll(work[i])} days={days} counts={work[i]} top={Math.max(...work.map(most))}
              say={[say("question"), say("search", "searches"), say("file")][i]}
            />
          ))}
        </div>
        <div className="grid gap-x-10 gap-y-10 md:grid-cols-2">
          <Chart title="Pages opened by members" note={inAll(opened[0])} days={days} counts={opened[0]} say={say("page opened", "pages opened")} top={Math.max(...opened.map(most))} />
          <Chart title="Pages read by visitors" note={inAll(opened[1])} days={days} counts={opened[1]} say={say("page read", "pages read")} top={Math.max(...opened.map(most))} />
          <Chart
            title="Errors" days={days} counts={failed} say={say("error")}
            note={
              <>
                {known(errors.day)} in the last 24 hours, {known(errors.week)} in the last 7 days. {forgotten && "A low grey mark is a day whose record has been deleted. "}
                <Link href="/dashboard?tab=errors" className="link">What failed</Link>
              </>
            }
          />
          <ByHour counts={by_hour} period={period} />
        </div>
        <details>
          <summary className="font-semibold">All the numbers by day<ChevronIcon /></summary>
          <ByDay days={days} rows={by_day} totals={totals} />
        </details>
      </div>
    </Part>
  );
}

function ChatNote({ chat, drawn }: { chat: AdminOverview["chat"]; drawn: boolean }) {
  if (chat === null) return <>Calls to the chat model are not counted here.</>;
  const { today, month } = chat;
  const against = (used: number | null, allowed: number | null) => `${known(used)}${allowed === null ? "" : ` of ${known(allowed)}`}`;
  return (
    <>
      Today {against(today.calls, today.calls_allowed)} calls and {against(today.tokens, today.tokens_allowed)} tokens. The last 30 days: {known(month.calls)} calls, {known(month.tokens)} tokens.
      {today.calls_allowed === null ? " No budget of calls is set for a day." : !drawn && " The day’s budget of calls is far above any day here."}
    </>
  );
}

function Frame({ title, note, empty, children }: { title: string; note: React.ReactNode; /** What stands where there is no chart to draw. */ empty: string | null; children: React.ReactNode }) {
  const id = React.useId();
  return (
    <section aria-labelledby={id} className="min-w-0">
      <h3 id={id} className="font-display text-[1.375rem] font-normal leading-snug tracking-[-0.01em]">{title}</h3>
      <p className="mt-1 max-w-[62ch] text-[0.9375rem] tabular-nums text-fg-muted">{note}</p>
      {/* As high with a chart in it as without one, so that the page does not move when the first number comes. */}
      <div className="min-h-[18rem]">
        {empty === null ? children : <p className="mt-5 flex h-44 items-center justify-center border-b border-border-strong text-fg-muted">{empty}</p>}
      </div>
    </section>
  );
}

type Columns = React.ComponentProps<typeof DayColumns>;

function Chart({ title, note, ...columns }: { title: string; note: React.ReactNode } & Omit<Columns, "label">) {
  const { counts, mark } = columns;
  const empty = !counts.some((count) => count !== null) ? "Not known" : !mark && !counts.some(Boolean) ? "Nothing yet" : null;
  return (
    <Frame title={title} note={note} empty={empty}>
      <DayColumns label={title} {...columns} />
    </Frame>
  );
}

function ByHour({ counts, period }: { counts: AdminOverview["by_hour"]; period: number }) {
  const offset = offsetHere();
  const hours = inLocalHours(counts ?? [], offset);
  const starts = hours.map(({ from }) => String(from));
  const numbers = hours.map(({ count }) => count);
  const name: NonNullable<Columns["name"]> = (from, month) => (month === "short" ? hourAndMinute(Number(from)) : `${hourAndMinute(Number(from))} to ${hourAndMinute((Number(from) + 60) % 1440)}`);
  const busiest = most(numbers);
  return (
    <Frame
      title="By hour of the day" note={`Everything counted in these ${period} days, by the hour it was done, in your time (${offsetName(offset)}).`}
      empty={counts === null ? "Not known" : busiest ? null : "Nothing yet"}
    >
      <DayColumns
        label="By hour of the day" days={starts} counts={numbers} say={say("action")} name={name} step="hour"
        summary={`The busiest hour: ${name(starts[numbers.lastIndexOf(busiest)] ?? "0")}, with ${say("action")(busiest)}.`}
      />
    </Frame>
  );
}

const DAY_COLUMNS: ReadonlyArray<[label: string, key: Exclude<keyof AdminDay, "day"> | "total"]> = [
  ["New accounts", "new_accounts"], ["Accounts in all", "total"], ["Active accounts", "active_accounts"], ["Questions", "questions"], ["Passages only", "searches"],
  ["Files added", "files_added"], ["Member pages", "page_opens"], ["Visitor pages", "visitor_reads"], ["Chat calls", "chat_calls"], ["Chat tokens", "chat_tokens"], ["Errors", "errors"],
];

/** The latest day first. */
function ByDay({ days, rows, totals }: { days: readonly string[]; rows: readonly AdminDay[]; totals: Counts }) {
  return (
    <DataTable className="mt-4" caption="All the numbers by day" compact pinFirst head={["Day", ...DAY_COLUMNS.map(([label]) => ({ label, right: true }))]}>
      {rows.map((row, i) => (
        <tr key={days[i]}>
          <td className="whitespace-nowrap font-semibold">{dayName(days[i], "short")}</td>
          {DAY_COLUMNS.map(([label, key]) => <td key={label} className="whitespace-nowrap text-end">{known(key === "total" ? totals[i] : row[key])}</td>)}
        </tr>
      )).reverse()}
    </DataTable>
  );
}
