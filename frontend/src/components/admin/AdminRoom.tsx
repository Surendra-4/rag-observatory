"use client";

import * as React from "react";
import { TabTitle } from "@/components/layout/TabTitle";
import { Note } from "@/components/ui/Note";
import { PageHeader } from "@/components/ui/Page";
import { Waiting } from "@/components/ui/Section";
import type { AccountsQuery } from "@/lib/api/admin";
import { cn } from "@/lib/utils/cn";
import { Accounts } from "./Accounts";
import { Freshness } from "./Freshness";
import { Missing, NotOnThisServer } from "./Missing";
import { NewFindings } from "./NewFindings";
import { Numbers } from "./Numbers";
import { Splits, Holds } from "./Splits";
import { Trends } from "./Trends";
import { useLive, type Days } from "./useLive";

const FIRST: AccountsQuery = { offset: 0, limit: 50, sort: "last_active", order: "desc", q: "" };

/** Everything on the admin's page, from the line that says how old the numbers are to the accounts. `me` is the admin's account. */
export function AdminRoom({ me }: { me: string }) {
  const [days, setDays] = React.useState<Days>(30);
  const [query, setQuery] = React.useState(FIRST);
  const live = useLive(days, query);
  if (live.refused) return live.refusedWith === 404 ? <NotOnThisServer /> : <Missing />;
  const { overview, problems } = live;
  const stale = overview !== null && overview.days !== days;
  return (
    <>
      <TabTitle name="Admin" />
      <PageHeader title="Admin" description="Who has an account here, and how the site is used." />
      <Freshness
        numbers={overview} failed={problems.overview !== null} paused={live.paused}
        days={days} onDays={setDays} renewing={live.renewing} onRenew={live.renewNow}
      />
      {overview ? (
        <div aria-busy={stale} className={cn("transition-opacity", stale && "opacity-50")}>
          <Numbers accounts={overview.numbers.accounts} />
          <Trends overview={overview.numbers} />
          <Splits overview={overview.numbers} />
          <Holds overview={overview.numbers} />
        </div>
      ) : problems.overview ? (
        <Note tone="warning" title="The numbers have not come yet" className="my-6">{problems.overview.message} The page keeps trying by itself.</Note>
      ) : <div className="py-6"><Waiting label="Loading the numbers" /></div>}
      <NewFindings />
      <Accounts live={live} query={query} onQuery={setQuery} me={me} />
    </>
  );
}
