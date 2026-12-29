import type { AdminAccount, AdminAccounts, AdminDay, AdminOverview } from "@/lib/api/types";

/** Made-up answers of the two admin routes, in the shape the server gives them. Today is 29 December 2026. */

export const TODAY = "2026-12-29";
export const AS_OF = "2026-12-29T03:40:12Z";
export const ME = "u-admin";

/** `count` days that end today, the oldest first. */
export function daysUpToToday(count: number): string[] {
  const end = Date.parse(`${TODAY}T00:00:00Z`);
  return Array.from({ length: count }, (_, i) => new Date(end - (count - 1 - i) * 86_400_000).toISOString().slice(0, 10));
}

const nothing = (day: string): AdminDay => ({
  day, new_accounts: 0, active_accounts: 0, questions: 0, searches: 0, files_added: 0, page_opens: 0, visitor_reads: 0, chat_calls: 0, chat_tokens: 0, errors: 0,
});

/** A site with some life in it: 12 accounts, and the last two days with numbers of their own. */
export function overviewOf(days = 30): AdminOverview {
  const by_day = daysUpToToday(days).map(nothing);
  Object.assign(by_day[days - 2], { new_accounts: 2, active_accounts: 4, questions: 9, searches: 5, files_added: 2, page_opens: 31, visitor_reads: 80, chat_calls: 11, chat_tokens: 14000, errors: 1 });
  Object.assign(by_day[days - 1], { new_accounts: 1, active_accounts: 3, questions: 5, searches: 3, files_added: 1, page_opens: 14, visitor_reads: 40, chat_calls: 7, chat_tokens: 9000 });
  return {
    request_id: "r", as_of: AS_OF, days,
    accounts: {
      total: 12, new: { today: 1, week: 4, month: 6 }, active: { now: 2, today: 3, week: 7, month: 10 }, counted: 11, not_counted: 1, confirmed: 9,
      by_sign_in: { password: 3, google: 8, github: 1 }, with_files: 5, who_asked: 6,
    },
    by_day,
    by_hour: [0, 0, 1, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2],
    pages: [{ page: "ask", opens: 40, accounts: 5 }, { page: "file", opens: 4, accounts: 1 }, { page: "made_later", opens: 1, accounts: 1 }],
    visitor_pages: [{ page: "home", reads: 120 }, { page: "post", reads: 30 }],
    features: [{ name: "asked", times: 30, accounts: 6 }, { name: "steps_opened", times: 8, accounts: 2 }],
    library: { files: 20, shared_files: 1, passages: 900, conversations: 14, pipelines: 3, test_sets: 1, test_runs: 2 },
    chat: { today: { calls: 7, tokens: 9000, calls_allowed: 30, tokens_allowed: 600000 }, month: { calls: 80, tokens: 120000 } },
    errors: { day: 0, week: 1 },
    database: { bytes: 35_000_000 },
  };
}

/** A site on its first day: one account, the admin's, and nothing done. */
export function emptyOverview(days = 30): AdminOverview {
  return {
    request_id: "r", as_of: AS_OF, days,
    accounts: {
      total: 1, new: { today: 0, week: 0, month: 0 }, active: { now: 0, today: 0, week: 0, month: 0 }, counted: 1, not_counted: 0, confirmed: 1,
      by_sign_in: { password: 0, google: 1, github: 0 }, with_files: 0, who_asked: 0,
    },
    by_day: daysUpToToday(days).map(nothing),
    by_hour: new Array(24).fill(0),
    // The server lists every feature it counts, used or not.
    pages: [], visitor_pages: [], features: [{ name: "asked", times: 0, accounts: 0 }, { name: "index_built", times: 0, accounts: 0 }],
    library: { files: 0, shared_files: 0, passages: 0, conversations: 0, pipelines: 0, test_sets: 0, test_runs: 0 },
    chat: { today: { calls: 0, tokens: 0, calls_allowed: null, tokens_allowed: null }, month: { calls: 0, tokens: 0 } },
    errors: { day: 0, week: 0 },
    database: { bytes: null },
  };
}

/** Every number that the server may be unable to work out, given as null. */
export function unknownOverview(days = 30): AdminOverview {
  const none = { today: null, week: null, month: null };
  return {
    request_id: "r", as_of: AS_OF, days,
    accounts: { total: null, new: none, active: { now: null, ...none }, counted: null, not_counted: null, confirmed: null, by_sign_in: null, with_files: null, who_asked: null },
    by_day: daysUpToToday(days).map((day) => ({
      day, new_accounts: null, active_accounts: null, questions: null, searches: null, files_added: null, page_opens: null, visitor_reads: null, chat_calls: null, chat_tokens: null, errors: null,
    })),
    by_hour: null, pages: null, visitor_pages: null, features: null,
    library: { files: null, shared_files: null, passages: null, conversations: null, pipelines: null, test_sets: null, test_runs: null },
    chat: null,
    errors: { day: null, week: null },
    database: { bytes: null },
  };
}

export const account = (over: Partial<AdminAccount> = {}): AdminAccount => ({
  id: "u-ada", name: "Ada", email: "ada@example.com", joined: "2026-12-20T10:11:12Z", sign_in: "google", confirmed: true, is_admin: false, counted: true,
  last_active: "2026-12-29T03:31:00Z", questions: 5, searches: 3, files: 2, ...over,
});

export const ACCOUNTS: AdminAccount[] = [
  account(),
  account({ id: ME, name: "Owner Person", email: "owner@example.com", is_admin: true, sign_in: "github" }),
  account({ id: "u-ben", name: "Ben", email: "ben@example.com", counted: false, confirmed: false, sign_in: "password", last_active: null, questions: null, searches: null, files: null }),
];

/** The page of accounts that the server would give for what is asked, of `matching` accounts in all. */
export function accountsOf(query: URLSearchParams, rows: AdminAccount[] = ACCOUNTS, matching = rows.length, total = matching): AdminAccounts {
  return { request_id: "r", as_of: AS_OF, total, matching, offset: Number(query.get("offset")), limit: Number(query.get("limit")), accounts: rows };
}
