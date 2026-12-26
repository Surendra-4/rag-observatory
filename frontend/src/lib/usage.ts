/**
 * Counts how the site is used, for totals on the admin's Dashboard. What may be counted is listed here and in
 * `usageWords.ts`, and the Privacy page says all of it to everyone: a word added to one of them has to be true there too.
 *
 * Nothing here can hold up or break a page: events wait in memory for a moment, go out together, and what the server makes
 * of them is never looked at. Nothing is kept in the browser, and nothing is sent unless the server says that it counts
 * and, for someone signed in, that their account has it on.
 */

import { accountApi, authApi } from "@/lib/api";
import { defaultHeaders, resolveBaseUrl } from "@/lib/api/client";
import { getToken, onAccountChange } from "@/lib/auth/token";
import type { IndexKind } from "@/lib/lab/types";
import { hasPipelines } from "@/lib/serverSays";

/** As in lib/lab/recipes.ts, which every page would have to load for these names alone. */
const INDEX_KINDS = [
  "flat", "ivf", "trees", "imi", "ivfhnsw", "hnsw", "sq", "pq", "opq", "lsh", "ivfpq", "hnswpq", "opqivfpq", "custom",
] as const satisfies readonly IndexKind[];

/** The pages that are counted for someone who is not signed in too. Nothing else is. */
export const PUBLIC_PAGES = ["home", "learn", "findings", "post", "privacy"] as const;

/** Everything a page can send, with the words and the numbers that go with it. The server counts the rest itself. */
export const SENT_BY_PAGES = {
  steps_opened: { kinds: ["answer", "file"], numbers: [] },
  index_built: { kinds: INDEX_KINDS, numbers: ["n", "ms"] },
  benchmark_run: { kinds: [], numbers: ["n"] },
  stress_run: { kinds: [], numbers: ["n"] },
  question_tried: { kinds: INDEX_KINDS, numbers: [] },
  page_read: { kinds: [...PUBLIC_PAGES, "ask", "files", "file", "indexes", "settings", "account", "dashboard"], numbers: [] },
} as const satisfies Record<string, { kinds: readonly string[]; numbers: readonly ("n" | "ms")[] }>;

/** Pages that are there only on a server with pipelines. The first, which opens the link to one, is for everyone. */
export const PAGES_WITH_PIPELINES = ["shared", "build", "evaluate"] as const;
const PUBLIC_WITH_PIPELINES = "shared";

/** What a page can send besides, on such a server. `COUNTED_WITH_PIPELINES` says it in words. */
export const SENT_WITH_PIPELINES = {
  pipeline_exported: { kinds: ["file", "link", "langchain", "llamaindex"], numbers: [] },
  test_set_made: { kinds: ["by_hand", "asked_before", "imported", "suggested"], numbers: [] },
} as const satisfies Record<string, { kinds: readonly string[]; numbers: readonly ("n" | "ms")[] }>;

/** The words and numbers of an event, whichever list it is in. Null for one that is in neither. */
function listed(name: string): { kinds: readonly string[]; numbers: readonly ("n" | "ms")[] } | null {
  if (Object.hasOwn(SENT_WITH_PIPELINES, name)) return SENT_WITH_PIPELINES[name as keyof typeof SENT_WITH_PIPELINES];
  if (!Object.hasOwn(SENT_BY_PAGES, name)) return null;
  const event = SENT_BY_PAGES[name as PageEvent];
  return name === "page_read" ? { ...event, kinds: [...event.kinds, ...PAGES_WITH_PIPELINES] } : event;
}

/** Whether an event is only for a server with pipelines. It is dropped on one that has none, which would drop it too. */
const ofPipelines = ({ name, kind }: UsageEvent): boolean =>
  Object.hasOwn(SENT_WITH_PIPELINES, name) || (name === "page_read" && (PAGES_WITH_PIPELINES as readonly string[]).includes(kind ?? ""));

type Sent = Omit<typeof SENT_BY_PAGES, "page_read"> & typeof SENT_WITH_PIPELINES & { page_read: { kinds: readonly CountedPage[]; numbers: readonly [] } };
export type PageEvent = keyof typeof SENT_BY_PAGES;
export type CountedPage = (typeof SENT_BY_PAGES)["page_read"]["kinds"][number] | (typeof PAGES_WITH_PIPELINES)[number];
type Facts<E extends keyof Sent> = ([Sent[E]["kinds"][number]] extends [never] ? unknown : { kind: Sent[E]["kinds"][number] }) & Record<Sent[E]["numbers"][number], number>;

interface UsageEvent {
  name: keyof Sent;
  kind?: string;
  n?: number;
  ms?: number;
}

/** The most that the server takes at once. */
const MOST = 20;
/** The first events go out soon, or a short visit would never be counted. */
const SOON_MS = 1000;
/** Those after them wait for company. */
const WAIT_MS = 10_000;

export interface Counting {
  /** Whether this server counts at all. */
  server: boolean;
  /** Whether it counts whoever is here: false for an account that has turned it off, and for everyone where the server counts nothing. */
  here: boolean;
}

let waiting: UsageEvent[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
/** What the server said, for whoever is signed in now. */
let asked: Promise<Counting> | null = null;
/** The same once it has answered. Null before that. */
let here: boolean | null = null;

function forget(): void {
  clearTimeout(timer);
  timer = undefined;
  waiting = [];
  asked = here = null;
}
// An event is sent as whoever it belongs to, or not at all.
onAccountChange(forget);

function remember(answer: Promise<Counting>): Promise<Counting> {
  asked = answer;
  answer.then(
    (counting) => { if (asked === answer) here = counting.here; },
    () => { if (asked === answer) asked = null; }, // asked again the next time
  );
  return answer;
}

async function ask(): Promise<Counting> {
  const account = getToken() !== null;
  const server = (await authApi.getProviders()).usage_counted === true;
  return { server, here: server && (!account || (await accountApi.getUsage()).counted) };
}

/** Whether this server counts, and whoever is here with it. Asked for once, unless it has to be `fresh`: another tab may have changed it. */
export const counting = (fresh = false): Promise<Counting> => (asked && !fresh ? asked : remember(ask()));

/** Turns counting on or off for the account. Off, nothing more is sent from the moment of the press, and the server deletes what it had. */
export async function setCounted(on: boolean): Promise<Counting> {
  if (!on) {
    waiting = [];
    here = false;
  }
  try {
    return await remember(accountApi.setUsage(on).then(({ counted }) => ({ server: true, here: counted })));
  } catch (error) {
    here = null; // the server is asked how it stands before anything is sent
    throw error;
  }
}

/** The event as the server takes it: only names, words and whole numbers from the list above. Null for anything else. */
function eventOf(name: keyof Sent, facts: Omit<UsageEvent, "name">): UsageEvent | null {
  const takes = listed(name);
  if (!takes) return null;
  const { kinds, numbers } = takes;
  const event: UsageEvent = { name };
  if (kinds.length) {
    if (!kinds.includes(facts.kind ?? "")) return null;
    event.kind = facts.kind;
  }
  for (const key of numbers) {
    const value = Math.round(facts[key] ?? NaN);
    if (!(value >= 0 && Number.isSafeInteger(value))) return null;
    event[key] = value;
  }
  return event;
}

const isPublic = ({ name, kind }: UsageEvent): boolean => name === "page_read" && ([...PUBLIC_PAGES, PUBLIC_WITH_PIPELINES] as readonly string[]).includes(kind ?? "");

/** Counts one thing that was done. */
export function count<E extends keyof Sent>(name: E, facts: Facts<E>): void {
  if (typeof window === "undefined" || here === false) return;
  const event = eventOf(name, facts);
  // Before the server has said whether it counts, only so many wait.
  if (!event || waiting.length >= MOST || (getToken() === null && !isPublic(event))) return;
  waiting.push(event);
  if (here && waiting.length === MOST) void send();
  else timer ??= setTimeout(() => void send(), here ? WAIT_MS : SOON_MS);
}

async function send(): Promise<void> {
  clearTimeout(timer);
  timer = undefined;
  try {
    // Known, it goes out at once: a page that is being closed has no time for more.
    if (here === null) {
      await counting();
      if (here === null) return; // somebody else is signed in by now
    }
    const events = waiting.filter((event) => !ofPipelines(event) || hasPipelines());
    waiting = [];
    if (!here || !events.length) return;
    const base = resolveBaseUrl();
    await fetch(`${base}/api/v1/usage`, {
      method: "POST", body: JSON.stringify({ events }), headers: { ...defaultHeaders(base), "Content-Type": "application/json" },
      // It outlives the page, and carries neither a cookie nor the address of the page it comes from.
      keepalive: true, credentials: "omit", referrerPolicy: "no-referrer",
    });
  } catch {
    // Not counted, then.
  }
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && here) void send();
  });
}
