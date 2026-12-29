import { ScoreBar } from "@/components/charts/ScoreBar";
import { Part, PartHeading } from "@/components/dashboard/Part";
import { Facts } from "@/components/ui/Section";
import type { AdminOverview } from "@/lib/api/types";
import { COUNTED, COUNTED_WITH_PIPELINES, PUBLIC_PAGE_NAMES, PUBLIC_PAGE_NAMES_WITH_PIPELINES } from "@/lib/usageWords";
import { formatBytes, plural } from "@/lib/utils/format";
import { known, NOT_KNOWN } from "./words";

/** Every page the server counts, by its name there (src/usage.py). */
const PAGE_NAMES: Readonly<Record<string, string>> = {
  ...PUBLIC_PAGE_NAMES, ...PUBLIC_PAGE_NAMES_WITH_PIPELINES, ask: "Ask", files: "Files", file: "The page of a file", indexes: "Indexes", settings: "Settings",
  account: "Account", dashboard: "Dashboard", build: "Build", evaluate: "Evaluate",
};
const FEATURES: Readonly<Record<string, { what: string }>> = { ...COUNTED, ...COUNTED_WITH_PIPELINES };
/** What has no word here yet is shown by the name the server gave. */
const nameOfPage = (page: string): string => (Object.hasOwn(PAGE_NAMES, page) ? PAGE_NAMES[page] : page);
const nameOfFeature = (name: string): string => (Object.hasOwn(FEATURES, name) ? FEATURES[name].what : name);
const byAccounts = (n: number | null): string => (n === null ? `accounts ${NOT_KNOWN}` : `by ${plural(n, "account")}`);

interface Row {
  key: string;
  name: string;
  count: number | null;
  /** By how many, beside the number. */
  by?: string;
}

/** How the accounts divide, and what of the site is used. */
export function Splits({ overview: { days, accounts, pages, visitor_pages: visitors, features } }: { overview: AdminOverview }) {
  const ways = accounts.by_sign_in;
  return (
    <Part title="How it is used" description={`The split of the accounts now, and what was opened and done in the last ${days} days.`}>
      <div className="grid gap-x-10 gap-y-10 md:grid-cols-2">
        <Bars title="How accounts sign in" unit="Accounts" rows={ways && [
          { key: "password", name: "Email and password", count: ways.password },
          { key: "google", name: "Google", count: ways.google },
          { key: "github", name: "GitHub", count: ways.github },
        ]} />
        <Bars title="Counting" unit="Accounts" rows={[
          { key: "counted", name: "Counted", count: accounts.counted },
          { key: "not_counted", name: "Turned off", count: accounts.not_counted },
        ]} />
        <Bars title="Pages members open most" unit="Opened" rows={pages && pages.map(({ page, opens, accounts: n }) => ({ key: page, name: nameOfPage(page), count: opens, by: byAccounts(n) }))} />
        <Bars title="Pages visitors read most" unit="Read" rows={visitors && visitors.map(({ page, reads }) => ({ key: page, name: nameOfPage(page), count: reads }))} />
        <Bars title="Features used" unit="Times" rows={features && features.map(({ name, times, accounts: n }) => ({ key: name, name: nameOfFeature(name), count: times, by: byAccounts(n) }))} />
      </div>
    </Part>
  );
}

/** Each with its number and a bar as long as the largest. `unit` is what the number counts, for who cannot see the heading over it. */
function Bars({ title, unit, rows }: { title: string; unit: string; rows: readonly Row[] | null }) {
  const largest = Math.max(0, ...(rows ?? []).map(({ count }) => count ?? 0));
  // The server lists every feature, used or not: where none was, a column of noughts says no more than this.
  const none = !!rows && rows.every(({ count }) => count === 0);
  return (
    <section aria-label={title} className="min-w-0">
      <PartHeading>{title}</PartHeading>
      {!rows ? <p className="mt-3 text-fg-muted">Not known</p> : none ? <p className="mt-3 text-fg-muted">Nothing yet</p> : (
        <ul className="mt-3 divide-y divide-border border-b border-t border-border border-t-accent">
          {rows.map(({ key, name, count, by }) => (
            <li key={key} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] items-center gap-x-4 py-2 xl:grid-cols-[minmax(0,11.5rem)_minmax(0,1fr)]">
              <span className="min-w-0 break-words text-[0.9375rem]">{name}</span>
              {count === null ? <span className="text-sm text-fg-muted">{NOT_KNOWN}</span> : <ScoreBar label={unit} count={count} max={largest} />}
              {by && <span className="col-start-2 text-sm tabular-nums text-fg-muted">{by}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** What is in the database now. */
export function Holds({ overview: { library, database } }: { overview: AdminOverview }) {
  return (
    <Part title="What the site holds" description="As the database has it now, all accounts together.">
      <div className="grid gap-x-10 sm:grid-cols-2">
        <Facts className="border-b border-t border-border border-t-accent" rows={[
          ["Files", known(library.files)],
          ["Files shared with everyone", known(library.shared_files)],
          ["Passages", known(library.passages)],
          ["Conversations", known(library.conversations)],
        ]} />
        <Facts className="border-b border-border sm:border-t sm:border-t-accent" rows={[
          ["Pipelines", known(library.pipelines)],
          ["Test sets", known(library.test_sets)],
          ["Test runs", known(library.test_runs)],
          ["Size of the database", database.bytes === null ? NOT_KNOWN : formatBytes(database.bytes)],
        ]} />
      </div>
    </Part>
  );
}
