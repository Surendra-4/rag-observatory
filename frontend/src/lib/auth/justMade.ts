import type { AuthUser } from "@/lib/api";

/** Whoever signs up is in a few minutes later at the most, code and all. */
const JUST_MADE_MS = 60 * 60_000;

/** Whether the account was made a moment ago. The server's times are in UTC, and some databases leave out saying so. */
export function justMade({ created_at: at }: AuthUser): boolean {
  if (!at) return false;
  const made = Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(at) ? at : `${at}Z`);
  return Math.abs(Date.now() - made) < JUST_MADE_MS;
}
