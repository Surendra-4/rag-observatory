/** Where people land after signing in. */
export const APP_HOME = "/ask";

/** Only follow a `next` parameter that stays on this site. */
export function safeNext(next: string | null): string {
  return next && /^\/(?![/\\])/.test(next) ? next : APP_HOME;
}
