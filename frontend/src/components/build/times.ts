/** Lengths of time that are only known roughly, in words. */

const of = (n: number, one: string) => `about ${n === 1 ? (one === "hour" ? "an" : "a") : n} ${one}${n === 1 ? "" : "s"}`;

/** 85 → "about a minute". For work that has not begun: how long it takes in the end depends on the server. */
export function roughly(seconds: number): string {
  if (seconds < 10) return "a few seconds";
  if (seconds < 50) return of(Math.round(seconds / 10) * 10, "second");
  if (seconds < 3000) return of(Math.round(seconds / 60) || 1, "minute");
  return of(Math.round(seconds / 3600) || 1, "hour");
}

/** Until something goes on: to the second while it is near, "42 seconds", and roughly while it is not. */
export function until(seconds: number): string {
  const left = Math.max(1, Math.ceil(seconds));
  return left < 100 ? `${left} ${left === 1 ? "second" : "seconds"}` : roughly(left);
}
