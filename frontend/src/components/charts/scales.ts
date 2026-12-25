/** Axes: round numbers that cover the data, and where a value lies between the two ends. */

export type Axis = {
  from: number;
  to: number;
  /** The numbers to print along it, from the lowest. */
  ticks: number[];
  /** Every step along it multiplies. */
  log: boolean;
};

/** 0.1 + 0.2 is 0.3 on an axis. */
const tidy = (value: number): number => Number(value.toPrecision(12));

/** Round numbers from at most `min` to at least `max`, in about `count` equal steps of 1, 2 or 5 times a power of ten. */
export function linearAxis(min: number, max: number, count = 5): Axis {
  if (!(max > min)) return linearAxis(min, min + 1, count);
  const wanted = (max - min) / count;
  const power = 10 ** Math.floor(Math.log10(wanted));
  const step = [1, 2, 5].map((times) => times * power).find((size) => size >= wanted * 0.999) ?? 10 * power;
  const first = Math.floor(min / step + 1e-9);
  const last = Math.ceil(max / step - 1e-9);
  const ticks = Array.from({ length: last - first + 1 }, (_, i) => tidy((first + i) * step));
  return { from: ticks[0], to: ticks[ticks.length - 1], ticks, log: false };
}

/** The same on an axis where every step multiplies. It ends on 1, 2 or 5 times a power of ten; over a long span only the powers are printed. */
export function logAxis(min: number, max: number): Axis {
  const [lowest, highest] = [Math.floor(Math.log10(min)) - 1, Math.ceil(Math.log10(max)) + 1];
  const round = Array.from({ length: highest - lowest + 1 }, (_, i) => [1, 2, 5].map((times) => tidy(times * 10 ** (lowest + i)))).flat();
  let first = round.findLastIndex((tick) => tick <= min);
  let last = round.findIndex((tick) => tick >= max);
  // A single value that is itself a round number gets a step on either side.
  if (first === last) [first, last] = [first - 1, last + 1];
  const ticks = round.filter((_, i) => i >= first && i <= last && (max / min < 100 || i % 3 === 0));
  return { from: round[first], to: round[last], ticks, log: true };
}

/** Where a value lies on an axis: 0 at one end, 1 at the other. */
export function along({ from, to, log }: Axis, value: number): number {
  const [start, end, at] = log ? [from, to, value].map(Math.log10) : [from, to, value];
  return (at - start) / (end - start);
}
