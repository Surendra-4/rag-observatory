/**
 * Tells the server that a page stopped working here, so that whoever runs the site learns of it (src/failures.py): which page,
 * by its pattern and never which file, the kind of error, and the commit the page was built from. Words from the two lists
 * below, which are the server's too. Not the text of the error, which can quote anything that was on the page, nor who is
 * signed in: it goes without the sign-in.
 */

import { defaultHeaders, resolveBaseUrl } from "@/lib/api/client";

/** The pages of the site. What stands in brackets is not told. */
export const PAGES: readonly string[] = [
  "/", "/about", "/account", "/admin", "/ask", "/auth/callback", "/build", "/dashboard", "/evaluate", "/files", "/files/[id]", "/findings",
  "/findings/[slug]", "/indexes", "/learn", "/learn/[slug]", "/learn/glossary", "/login", "/newsletter/confirm", "/newsletter/stop", "/p",
  "/privacy", "/reset", "/settings", "/signup", "/support", "/terms",
];
const ELSEWHERE = "elsewhere";

/** The kinds that are told by name. Any other is an "Error". */
export const PAGE_ERRORS: readonly string[] = [
  "Error", "TypeError", "ReferenceError", "RangeError", "SyntaxError", "ChunkLoadError", "NotFoundError", "InvalidStateError",
  "QuotaExceededError", "SecurityError", "OnTheServer",
];

/** Which page an address is of. */
export function pageAt(pathname: string): string {
  if (PAGES.includes(pathname)) return pathname;
  return PAGES.find((page) => page.includes("[") && new RegExp(`^${page.replace(/\[\w+\]/g, "[^/]+")}$`).test(pathname)) ?? ELSEWHERE;
}

/** What kind of error it is. One with a `digest` was made as the site's own server drew the page, and says nothing else of itself. */
export function kindOfError(error: unknown): string {
  const { name, digest } = (error ?? {}) as { name?: unknown; digest?: unknown };
  if (digest) return "OnTheServer";
  return typeof name === "string" && PAGE_ERRORS.includes(name) ? name : "Error";
}

/** What was told already. "Try again" can bring the same error back, as often as somebody presses it. */
const told = new Set<string>();

/** Tells it once for as long as the site is open in the tab. What becomes of it is not looked at. */
export function tellOfPageError(error: unknown): void {
  try {
    const page = pageAt(window.location.pathname);
    const kind = kindOfError(error);
    if (told.has(`${page} ${kind}`)) return;
    told.add(`${page} ${kind}`);
    const base = resolveBaseUrl();
    const headers = new Headers({ ...defaultHeaders(base), "Content-Type": "application/json" });
    headers.delete("Authorization");
    // Spelled out like this it is filled in when the site is built, where its host names the commit.
    const version = process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA;
    fetch(`${base}/api/v1/page-errors`, {
      method: "POST", body: JSON.stringify({ page, kind, ...(version && { version }) }), headers,
      // It outlives the page, and carries neither a cookie nor the address of the page it comes from.
      keepalive: true, credentials: "omit", referrerPolicy: "no-referrer",
    }).catch(() => {});
  } catch {
    // Not told, then. The page that says what happened is there all the same.
  }
}
