import { AFTER_SIGN_IN, safeNext } from "@/lib/utils/paths";

/** The way to another of the pages that sign someone in. Where they were going goes along, if it is a place to go to. */
export function signInPage(page: "/login" | "/signup" | "/reset", next: string | null): string {
  const wanted = safeNext(next);
  return wanted === AFTER_SIGN_IN ? page : `${page}?next=${encodeURIComponent(wanted)}`;
}
