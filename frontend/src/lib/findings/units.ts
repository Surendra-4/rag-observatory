/**
 * How the numbers of a finding are printed. Its pages are made once, when the site is built, so a number is written the
 * same for every reader, whatever the language of their browser.
 */

import { formatBytes, formatShare, formatTime } from "@/lib/utils/format";
import type { Unit } from "./types";

/** Moves the point so many places to the right. It does so in the number as it is written: times 1000, 0.5085 comes out a little under 508.5. */
function shifted(value: number, places: number): number {
  const [digits, power = "0"] = String(value).split("e");
  return Number(`${digits}e${Number(power) + places}`);
}

/**
 * The one way a number is rounded here, in sentences, tables and charts: once, from what the results file holds, and a half
 * goes up. `toFixed` goes by the nearest number a computer can hold, and makes 0.286 of 0.2865 but 0.328 of 0.3275.
 */
const rounded = (value: number, decimals: number): number => Math.sign(value) * shifted(Math.round(shifted(Math.abs(value), decimals)), -decimals);

const twoFigures = (value: number): number => (value ? rounded(value, 1 - Number(value.toExponential().split("e")[1])) : 0);

/** For each number of decimals the browser's own printer, made once: `toLocaleString` makes a new one for every number, which for the hundreds in a chart is most of its work. */
const PRINTERS = [0, 1, 2, 3].map((decimals) => new Intl.NumberFormat("en-US", { maximumFractionDigits: decimals }));

/** With so many decimals at most, up to three, and never "−0". */
function written(value: number, decimals: number): string {
  const near = rounded(value, decimals);
  const size = PRINTERS[decimals].format(Math.abs(near));
  return near < 0 ? `−${size}` : size;
}

/** "86%", "96.8%". What is not all is never 100%, and what is not nothing never 0%. */
const share = (value: number): string => formatShare(value >= 0.0005 && value < 0.9995 ? rounded(value, 3) : value);

/** Seconds: "42 ms", "4.3 s", "1 min 35 s", "2 h 14 min". */
function duration(seconds: number): string {
  if (seconds > 0 && seconds < 1) return milliseconds(shifted(seconds, 3));
  if (seconds < 59.5) return `${twoFigures(seconds)} s`;
  const [step, large, small] = seconds < 3599.5 ? [1, "min", "s"] : [60, "h", "min"];
  const steps = Math.round(seconds / step);
  return `${Math.floor(steps / 60)} ${large}${steps % 60 ? ` ${steps % 60} ${small}` : ""}`;
}

const milliseconds = (ms: number): string => (ms < 1000 ? formatTime(twoFigures(ms)) : duration(shifted(ms, -3)));

const ratio = (value: number): string => written(value, value < 1 ? 2 : value < 10 ? 1 : 0);

type Print = {
  /** In a sentence. */
  full: (value: number) => string;
  /** Under a heading that says what is counted, where it is not the same. */
  short?: (value: number) => string;
  /**
   * Numbers under each other get the same decimals, with noughts at the end: "80.0%" beside "86.4%". That is true only of a
   * unit that rounds every number to the same decimals. Where they depend on the size of the number, a nought would stand
   * in the place of a digit that was rounded away: 15.36 as "15.0×".
   */
  even?: boolean;
};

const UNITS: Readonly<Record<Unit, Print>> = {
  share: { full: share, even: true },
  ms: { full: milliseconds },
  s: { full: duration },
  count: { full: (value) => written(value, Math.abs(value) < 100 ? 1 : 0) },
  bytes: { full: formatBytes },
  chars: { full: (value) => `${written(value, 0)} ${Math.round(value) === 1 ? "character" : "characters"}`, short: (value) => written(value, 0) },
  times: { full: (value) => `${ratio(value)} times`, short: (value) => `${ratio(value)}×` },
  plain: { full: (value) => written(value, 3), even: true },
};

export const isUnit = (word: string | undefined): word is Unit => word !== undefined && Object.hasOwn(UNITS, word);

/** Every unit there is, for telling an author. */
export const UNIT_NAMES = Object.keys(UNITS).join(", ");

/** Printed all the same, it would look like a number that was measured: a share of 86 as "100%", a time below zero as "0 ms". */
function fit(value: number, unit: Unit): number {
  const reason = unfit(value, unit);
  if (reason) throw new Error(`The number ${value} cannot be printed as “${unit}”: it ${reason}.`);
  return value;
}

/** In a sentence: "86%", "500 characters". */
export const print = (value: number, unit: Unit): string => UNITS[unit].full(fit(value, unit));

const decimalsOf = (printed: string): number => /\.(\d+)/.exec(printed)?.[1].length ?? 0;

/** Prints numbers that stand under each other or along an axis: each as in a sentence, but for the unit under a heading that says it, and the noughts of `even`. */
export function printerFor(unit: Unit, values: readonly number[]): (value: number) => string {
  const { full, short = full, even } = UNITS[unit];
  const decimals = even ? Math.max(0, ...values.map((value) => decimalsOf(short(value)))) : 0;
  return (value) => {
    const printed = short(fit(value, unit));
    if (!decimals) return printed;
    const missing = "0".repeat(Math.max(decimals - decimalsOf(printed), 0));
    return printed.replace(/\d(?=\D*$)/, (last) => `${last}${decimalsOf(printed) ? "" : "."}${missing}`);
  };
}

/** The heading of such numbers, with the unit where they do not say it themselves: "Passage size, in characters". */
export const headed = (label: string, unit: Unit | "text"): string => (unit === "chars" && !/character/i.test(label) ? `${label}, in characters` : label);

/** A value after what it is a value of: "Passage size: 500 characters", "Passages sent: 3", "Characters sent: 3,637". */
export const labelled = (label: string, value: number, unit: Unit): string =>
  `${label}: ${unit === "chars" && headed(label, unit) === label ? printerFor(unit, [value])(value) : print(value, unit)}`;

const COUNTED = "bits?|bytes?|characters?|numbers|parts|codes?|passages|questions|vectors|words|tokens|cells|links|lists|planes|[KMG]?B|ms|s";
const LONG = new RegExp(String.raw`(?<![\p{L}\d.,_-])\d{4,}(?= (?:${COUNTED})\b)`, "gu");
/** Words from a results file, with the comma in every long number that counts something: "1,024 bits". A year or a name stays as it is. */
export const withCommas = (words: string): string => words.replace(LONG, (digits) => written(Number(digits), 0));

/** Why a number cannot be one of its unit, if it cannot. */
export function unfit(value: number, unit: Unit): string | null {
  if (!Number.isFinite(value)) return "is no number";
  if (unit === "share") return value >= 0 && value <= 1 ? null : "is no share: a share lies between 0 and 1";
  return value >= 0 || unit === "plain" || unit === "count" ? null : `is below zero, which “${unit}” cannot be`;
}
