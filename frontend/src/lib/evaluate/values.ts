/** How a measured number is written. It is the server's number: rounded for reading, and never into another meaning. */

import { formatNumber, formatShare, formatTime, plural } from "@/lib/utils/format";

/**
 * What a metric counts in.
 * "share": a part of a whole, written as a percentage. "score": from 0 to 1 too, but a part of nothing, so it stays a number.
 * "time" in milliseconds, "count" in things, "money" in US dollars.
 */
export type Unit = "share" | "score" | "time" | "count" | "money";

/** "0.667". What is not 1 is never written as 1, and what is not nothing never as 0. */
function score(value: number): string {
  if (value > 0 && value < 0.0005) return "<0.001";
  if (value < 1 && value >= 0.9995) return ">0.999";
  return value.toFixed(3);
}

/** "$0.00061": two figures, however small. */
function dollars(usd: number): string {
  if (usd <= 0) return "$0";
  if (usd >= 1) return `$${usd.toFixed(2)}`;
  const decimals = Math.min(12, 1 - Math.floor(Math.log10(usd)));
  return `$${usd.toFixed(decimals)}`;
}

/** Ten thousand questions give an average of tokens with a part of one in it. Under ten that part says something. */
const things = (count: number): string => (Number.isInteger(count) || count >= 10 ? formatNumber(Math.round(count)) : String(Math.round(count * 10) / 10));

const PRINT: Record<Unit, (value: number) => string> = { share: formatShare, score, time: formatTime, count: things, money: dollars };

export const written = (unit: Unit, value: number): string => PRINT[unit](value);

/** The difference of two: "+8.3 points", "−0.04", "+120 ms". Of shares it is in percentage points. "0" only where there is none. */
export function difference(unit: Unit, value: number, { bare = false }: { /** Without its unit, for the ends of an interval. */ bare?: boolean } = {}): string {
  const size = Math.abs(value);
  const sign = value < 0 ? "−" : "+";
  if (unit !== "share") return size ? `${sign}${written(unit, size)}` : unit === "money" ? "$0" : unit === "score" ? "0.000" : written(unit, 0);
  const points = size * 100;
  const number = !points ? "0" : points < 0.05 ? "<0.1" : String(Math.round(points * 10) / 10);
  const said = points ? `${sign}${number}` : "0";
  return bare ? said : `${said} ${number === "1" ? "point" : "points"}`;
}

/** The middle one of a few times, one that was really measured, and the slowest. */
export function spread(values: readonly number[]): { middle: number; slowest: number } | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return { middle: sorted[(sorted.length - 1) >> 1], slowest: sorted[sorted.length - 1] };
}

/** Seconds to wait or to work: "8 seconds", "4 minutes", "3 hours". Rounded up, so that nobody comes back too early. */
export function longFor(seconds: number): string {
  if (seconds < 90) return plural(Math.max(1, Math.ceil(seconds)), "second");
  if (seconds < 90 * 60) return plural(Math.ceil(seconds / 60), "minute");
  return plural(Math.ceil(seconds / 3600), "hour");
}
