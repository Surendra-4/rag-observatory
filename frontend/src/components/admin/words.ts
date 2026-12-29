import { formatNumber, plural } from "@/lib/utils/format";

/** What stands where the server could not work a number out: it is said, and not taken for none. */
export const NOT_KNOWN = "not known";

/** Where the table of accounts stands on the page. */
export const ACCOUNTS_ID = "accounts";

export const known = (n: number | null | undefined): string => (n == null ? NOT_KNOWN : formatNumber(n));

/** The sum of what has a number. Null where nothing has one. */
export const sum = (counts: readonly (number | null)[]): number | null =>
  counts.reduce<number | null>((total, count) => (count === null ? total : (total ?? 0) + count), null);

const two = (n: number): string => String(n).padStart(2, "0");

/** A time of day to the second, in the reader's own time: "03:40:12". */
export function clock(at: string | number): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? NOT_KNOWN : date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
}

/** A moment in full, in the reader's own time. */
export const exact = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export const dateOf = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/** How long ago something came, to the second while that is short: "12 seconds ago". */
export function elapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 1) return "just now";
  if (s < 60) return `${plural(s, "second")} ago`;
  if (s < 3600) return `${plural(Math.floor(s / 60), "minute")} ago`;
  return `${plural(Math.floor(s / 3600), "hour")} ago`;
}

/** When an account was last here, as people say it: "3 minutes ago", "yesterday", and after a month the date. */
export function since(iso: string, now = Date.now()): string {
  const then = new Date(iso);
  const ms = now - then.getTime();
  if (ms < 60_000) return "just now";
  if (ms < 3_600_000) return `${plural(Math.floor(ms / 60_000), "minute")} ago`;
  // Calendar days of the reader's own, so that "yesterday" is the day before today and not 24 hours.
  const midnight = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((midnight(new Date(now)) - midnight(then)) / 86_400_000);
  if (days <= 0) return `${plural(Math.floor(ms / 3_600_000), "hour")} ago`;
  if (days === 1) return "yesterday";
  return days < 30 ? `${days} days ago` : dateOf(iso);
}

/** Minutes after midnight, as a time: 330 is "05:30". */
export const hourAndMinute = (minutes: number): string => `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;

/** The minutes by which the reader's clock is ahead of UTC today. */
export const offsetHere = (): number => -new Date().getTimezoneOffset();

/** "UTC+05:30". */
export const offsetName = (offset: number): string => `UTC${offset < 0 ? "−" : "+"}${hourAndMinute(Math.abs(offset))}`;

/**
 * The server counts by the hour of the day in UTC. These are the same counts in the order of the reader's clock, each with
 * the minute of the day at which its hour begins there. A zone half an hour off UTC has hours that begin at half past.
 */
export function inLocalHours(byHour: readonly number[], offset = offsetHere()): Array<{ from: number; count: number }> {
  return byHour.map((count, hour) => ({ from: (((hour * 60 + offset) % 1440) + 1440) % 1440, count })).sort((a, b) => a.from - b.from);
}

/** The accounts there were at the end of each day, from how many there are now and how many were new on each day. */
export function runningTotals(total: number | null, added: ReadonlyArray<number | null>): Array<number | null> {
  const totals: Array<number | null> = new Array(added.length).fill(null);
  for (let i = added.length - 1, left = total; i >= 0; i--) {
    totals[i] = left;
    const gone = added[i];
    left = left === null || gone === null ? null : Math.max(0, left - gone);
  }
  return totals;
}
