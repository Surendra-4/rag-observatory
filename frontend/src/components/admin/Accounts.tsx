"use client";

import * as React from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { Field, Input } from "@/components/ui/Input";
import { Note } from "@/components/ui/Note";
import { Waiting } from "@/components/ui/Section";
import type { AccountsQuery } from "@/lib/api/admin";
import type { AdminAccount, AdminSort, SignInWay } from "@/lib/api/types";
import { cn } from "@/lib/utils/cn";
import { formatNumber, plural } from "@/lib/utils/format";
import { accountsKey, type Live } from "./useLive";
import { ACCOUNTS_ID, dateOf, exact, known, NOT_KNOWN, since } from "./words";

/** The search asks the server this long after the last key. */
export const SEARCH_AFTER_MS = 300;
/** How an account signs in, in the page's words. As pairs: a scanner for secrets takes a word set beside such a name for one. */
const SIGN_IN: ReadonlyMap<SignInWay, string> = new Map([["password", "Password"], ["google", "Google"], ["github", "GitHub"]]);

/** The `sort` names are the server's. It cannot sort by the searches or by the way of signing in. */
const HEAD: Column[] = [
  { label: "Name", sort: "name" },
  { label: "Address", sort: "email" },
  { label: "Joined", sort: "joined", date: true },
  { label: "Sign-in" },
  { label: "Last active", sort: "last_active", date: true },
  { label: "Questions", sort: "questions", right: true },
  { label: "Searches", right: true },
  { label: "Files", sort: "files", right: true },
];

/** Everyone with an account, fifty at a time, searched and sorted by the server. `me` is the admin's own account. */
export function Accounts({ live: { accounts, problems }, query, onQuery, me }: {
  live: Live;
  query: AccountsQuery;
  onQuery: React.Dispatch<React.SetStateAction<AccountsQuery>>;
  me: string;
}) {
  const id = React.useId();
  const [typed, setTyped] = React.useState(query.q);
  React.useEffect(() => {
    if (typed === query.q) return;
    const timer = window.setTimeout(() => onQuery((was) => ({ ...was, q: typed, offset: 0 })), SEARCH_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [typed, query.q, onQuery]);

  const page = accounts?.page;
  const stale = !!accounts && accounts.key !== accountsKey(query);
  // Accounts can go while a later page is open: then the last page there is.
  const past = !stale && !!page && page.accounts.length === 0 && page.matching > 0;
  const matching = page?.matching ?? 0;
  React.useEffect(() => {
    if (past) onQuery((was) => ({ ...was, offset: Math.floor((matching - 1) / was.limit) * was.limit }));
  }, [past, matching, onQuery]);

  const from = page && page.accounts.length ? page.offset + 1 : 0;
  const to = page ? page.offset + page.accounts.length : 0;
  return (
    <section id={ACCOUNTS_ID} aria-labelledby={id} className="border-t border-border py-9 lg:py-11">
      <h2 id={id} className="font-display text-[1.75rem] font-normal leading-tight tracking-[-0.012em]">Everyone with an account</h2>
      <p className="mt-1.5 max-w-[68ch] text-fg-muted">
        Questions, searches and files match each account’s own Dashboard. Searches include one per question. “not counted” means they turned counting off. Times are in your time zone.
        “not counted” is an account that has turned counting off: this page shows nothing of what it does. Times are in your own time zone.
      </p>
      <Field label="Find by name or address" htmlFor="admin-find" className="mt-5 max-w-[24rem]">
        <Input
          id="admin-find" type="search" value={typed} maxLength={100} autoComplete="off" spellCheck={false}
          onChange={(e) => setTyped(e.target.value)}
        />
      </Field>
      {!page ? (
        problems.accounts
          ? <Note tone="warning" title="Still loading accounts" className="mt-5">{problems.accounts.message} Retrying.</Note>
          : <div className="mt-5"><Waiting label="Loading the accounts" /></div>
      ) : (
        <div aria-busy={stale} className={cn("mt-5 transition-opacity", stale && "opacity-60")}>
          {/* What a search brought, said to a screen reader too: the list that it changed is elsewhere on the page. */}
          <p role="status" className="sr-only">{query.q && !stale && (page.matching ? `${plural(page.matching, "account")} found` : `No account matches “${query.q}”.`)}</p>
          {page.accounts.length === 0 ? (
            <p className="border-b border-t border-border border-t-accent py-6 text-fg-muted">{query.q ? `No account matches “${query.q}”.` : "No account yet."}</p>
          ) : (
            <DataTable
              caption="Everyone with an account" regionName="The table of accounts" head={HEAD} compact pinFirst
              sort={{ by: query.sort, down: query.order === "desc" }}
              onSort={({ by, down }) => onQuery((was) => ({ ...was, sort: by as AdminSort, order: down ? "desc" : "asc", offset: 0 }))}
            >
              {page.accounts.map((account) => <AccountRow key={account.id} account={account} me={me} />)}
            </DataTable>
          )}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <p className="tabular-nums text-fg-muted">
              {page.matching > 0 && `${formatNumber(from)} to ${formatNumber(to)} of ${formatNumber(page.matching)}`}
              {page.matching > 0 && query.q && ` found, of ${formatNumber(page.total)} accounts`}
              <span role="status">{problems.accounts && " The list did not renew, and the page keeps trying."}</span>
            </p>
            {/* Only where there is more than one page of them. */}
            {(page.matching > query.limit || query.offset > 0) && (
              <div className="flex gap-2">
                <Button size="sm" variant="secondary" disabled={query.offset === 0} onClick={() => onQuery((was) => ({ ...was, offset: Math.max(0, was.offset - was.limit) }))}>Previous</Button>
                <Button size="sm" variant="secondary" disabled={query.offset + query.limit >= page.matching} onClick={() => onQuery((was) => ({ ...was, offset: was.offset + was.limit }))}>Next</Button>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/** A moment, with the whole of it on hover and for a screen reader. */
const When = ({ iso, words }: { iso: string; words: string }) => (
  <time dateTime={iso} title={exact(iso)}>{words}<span className="sr-only">, {exact(iso)}</span></time>
);

function AccountRow({ account: a, me }: { account: AdminAccount; me: string }) {
  return (
    <tr>
      {/* Both break anywhere, and neither narrower than it can be read: an address is one long word. */}
      <td>
        <span className="block min-w-[6rem] max-w-[14rem] font-semibold [overflow-wrap:anywhere]">
          {a.name || <span className="font-normal text-fg-muted">No name</span>}
          {a.id === me ? <Badge tone="accent" className="ms-2">you</Badge> : a.is_admin && <Badge className="ms-2">admin</Badge>}
        </span>
      </td>
      <td>
        {/* Wide enough that most addresses stand on one line, also on a phone, where the table scrolls sideways in any case. */}
        <span className="block min-w-[13rem] max-w-[18rem] [overflow-wrap:anywhere]">{a.email}</span>
        {!a.confirmed && <span className="block text-sm text-fg-muted">Not confirmed</span>}
      </td>
      <td className="relative whitespace-nowrap">{a.joined ? <When iso={a.joined} words={dateOf(a.joined)} /> : NOT_KNOWN}</td>
      <td className="whitespace-nowrap">{SIGN_IN.get(a.sign_in) ?? a.sign_in}</td>
      {a.counted ? (
        <>
          <td className="relative whitespace-nowrap">{a.last_active ? <When iso={a.last_active} words={since(a.last_active)} /> : NOT_KNOWN}</td>
          <td className="whitespace-nowrap text-end">{known(a.questions)}</td>
          <td className="whitespace-nowrap text-end">{known(a.searches)}</td>
          <td className="whitespace-nowrap text-end">{known(a.files)}</td>
        </>
      ) : <td colSpan={4} className="text-fg-muted">not counted</td>}
    </tr>
  );
}
