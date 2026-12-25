import { APP_HOME, safeNext } from "@/lib/utils/paths";

/** The way to another of the pages that sign someone in. Where they were going goes along, if it is a place to go to. */
export function signInPage(page: "/login" | "/signup" | "/reset", next: string | null): string {
  const wanted = safeNext(next);
  return wanted === APP_HOME ? page : `${page}?next=${encodeURIComponent(wanted)}`;
}
