import * as React from "react";
import { Part } from "@/components/dashboard/Part";
import { Stat } from "@/components/ui/Page";
import type { AdminOverview } from "@/lib/api/types";
import { ACCOUNTS_ID, known, NOT_KNOWN } from "./words";

/** A number of a tile. Its line is as high when it is not known, so that nothing moves when it comes. */
const Value = ({ n }: { n: number | null }) => (
  <span className="flex min-h-[2.8125rem] items-end">{n === null ? <span className="pb-1.5 text-xl text-fg-muted">{NOT_KNOWN}</span> : known(n)}</span>
);

/** The accounts there are, the new ones and those that were here. */
export function Numbers({ accounts }: { accounts: AdminOverview["accounts"] }) {
  const tiles: Array<[label: string, n: number | null, hint: string]> = [
    ["Accounts in all", accounts.total, "yours included"],
    ["New today", accounts.new.today, "made today"],
    ["New this week", accounts.new.week, "the last 7 days"],
    ["New this month", accounts.new.month, "the last 30 days"],
    ["Active now", accounts.active.now, "in the last 15 minutes"],
    ["Active today", accounts.active.today, "since midnight UTC"],
    ["Active this week", accounts.active.week, "the last 7 days"],
    ["Active this month", accounts.active.month, "the last 30 days"],
  ];
  // Named before the number, so that one, none and not known all read as English.
  const more: Array<[string, number | null]> = [
    ["Confirmed their address", accounts.confirmed],
    ["With files here", accounts.with_files],
    ["Have asked a question", accounts.who_asked],
  ];
  return (
    <Part title="Accounts" description="How many there are, and how many of them were here lately.">
      <div className="grid grid-cols-2 gap-x-6 gap-y-6 sm:grid-cols-4">
        {tiles.map(([label, n, hint]) => <Stat key={label} label={label} value={<Value n={n} />} hint={hint} />)}
      </div>
      <p className="mt-6 max-w-[62ch] tabular-nums">
        {more.map(([what, n], i) => <React.Fragment key={what}>{i > 0 && " "}<span className="whitespace-nowrap">{what}: {known(n)}.</span></React.Fragment>)}
      </p>
      {/* The names stand at the foot of the page, which is far down on a phone. */}
      <p className="mt-3"><a href={`#${ACCOUNTS_ID}`} className="link py-px">Everyone with an account, by name and address</a></p>
      <p className="mt-3 max-w-[62ch] text-sm text-fg-muted">
        Days are days in UTC, and today is the last of each period. Who was active and who asked leaves out your own account and accounts that have turned counting off.
      </p>
    </Part>
  );
}
