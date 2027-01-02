/** In place of a number that was not sent. A word, because a dash is read out as nothing. */
const UNKNOWN = "unknown";

/**
 * How every number on the site is grouped: 412,709. Not as the reader's own machine would group it (4,12,709 in India),
 * because the pages are in English, the findings already write their numbers this way, and a page that the server sent
 * must read the same once the browser has taken it over.
 */
const NUMBERS = "en-US";

/** A number and what it counts, as in "460 ms" or "57 GB", are not parted at the end of a line: a narrow screen parted them. */
export const together = (text: string): string => text.replace(/(\d) (?=\p{L})/gu, "$1\u00a0");

export function formatNumber(n: number | null | undefined): string {
  if (n == null) return UNKNOWN;
  return n.toLocaleString(NUMBERS);
}

export function formatBytes(b: number | null | undefined): string {
  if (b == null) return UNKNOWN;
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let v = b;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
}

export function formatUptime(seconds: number | null | undefined): string {
  if (seconds == null) return "an unknown time";
  const s = Math.floor(seconds);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const parts: string[] = [];
  if (d) parts.push(`${d}d`);
  if (h || d) parts.push(`${h}h`);
  if (m || h || d) parts.push(`${m}m`);
  parts.push(`${sec}s`);
  return parts.join(" ");
}

/** The name of a model without whose it is: "openai/gpt-oss-120b" → "gpt-oss-120b". */
export const modelName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** 1 → "1st". Ranks read more easily as places than as "#1". */
export function formatPlace(n: number): string {
  const tail = n % 100 > 10 && n % 100 < 14 ? "th" : { 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th";
  return `${n}${tail}`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${formatNumber(n)} ${n === 1 ? one : many}`;
}

/** Seconds since 1970 → "today", "yesterday", "12 Mar". */
export function formatWhen(epochSeconds: number | null | undefined): string {
  if (!epochSeconds) return "at an unknown time";
  const date = new Date(epochSeconds * 1000);
  const days = Math.floor((Date.now() - date.getTime()) / 86_400_000);
  if (days <= 0) return `today, ${date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  if (days === 1) return "yesterday";
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** A share from 0 to 1: "94%", "94.4%". It never says 100% of what is not all, or 0% of what is not nothing. */
export function formatShare(share: number): string {
  if (share <= 0) return "0%";
  if (share >= 1) return "100%";
  if (share < 0.0005) return "<0.1%";
  if (share >= 0.9995) return ">99.9%";
  return `${Math.round(share * 1000) / 10}%`;
}

/** A count that may be an average: "25" for 24.6, "16,129". */
export const formatWhole = (count: number): string => formatNumber(Math.round(count));

/** To two figures. Two times that print the same are the same to a reader, so they are compared like this too. */
export const roundTime = (ms: number): number => Number(ms.toPrecision(2));

/** Milliseconds: a search in the browser takes far less than one, and a build can take minutes. "0.085 ms", "1.3 s". */
export function formatTime(ms: number): string {
  if (ms <= 0) return "0 ms";
  const rounded = roundTime(ms);
  if (rounded < 0.001) return "<0.001 ms";
  if (rounded < 1000) return `${rounded} ms`;
  if (rounded < 60_000) return `${rounded / 1000} s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** A score on any scale to three figures: "12.7", "0.0325", "−4.87". */
export function formatScore(score: number): string {
  if (score === 0) return "0";
  const size = Math.abs(score);
  return `${score < 0 ? "−" : ""}${size >= 999.5 ? formatWhole(size) : size.toPrecision(3)}`;
}

/** One number of a vector: "0.031", "−0.012". */
export function formatComponent(value: number): string {
  const size = Math.abs(value).toFixed(3);
  return value < 0 && Number(size) > 0 ? `−${size}` : size;
}

/** How many times as much: "1.4", "38". */
export const formatRatio = (ratio: number): string => (ratio < 9.95 ? String(Math.round(ratio * 10) / 10) : formatWhole(ratio));
