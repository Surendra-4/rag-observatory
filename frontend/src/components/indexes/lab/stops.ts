/** Where the slider of a setting stops, for the passages at hand. */

import { checkParams } from "@/lib/lab/recipes";
import type { ParamSpec, Recipe } from "@/lib/lab/types";

/** On a phone a slider is some 300 pixels long: with more stops than this a thumb cannot hit the one it wants. */
const MOST_EVEN_STOPS = 64;

/** The highest value the passages and the other settings allow: no more cells than passages, and no more cells searched than there are. */
export function highest(recipe: Recipe, spec: ParamSpec, settings: Readonly<Record<string, number>>, count: number, dim: number): number {
  const { key, min, max, step } = spec;
  const allowed = (value: number) => !checkParams(recipe, { ...settings, [key]: value }, count, dim).some((problem) => problem.key === key);
  let [low, high] = [0, Math.round((max - min) / step)];
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (allowed(min + middle * step)) low = middle;
    else high = middle - 1;
  }
  return min + low * step;
}

/**
 * The values to stop at from the lowest to `top`: every one if they are few. If they are many, they lie further apart the
 * higher they are (1, 2, 3 … 8, 10, 12, 14, 16, 20, 24 …), because one cell more matters among four and not among four
 * hundred. The ones in `always` are among them whatever they are.
 */
export function stopsOf({ min, step }: ParamSpec, top: number, always: readonly number[]): number[] {
  const even = (top - min) / step <= MOST_EVEN_STOPS;
  const stops = new Set([...always, top]);
  for (let value = min; value < top; value += even ? step : Math.max(step, 2 ** Math.floor(Math.log2(value)) / 4)) stops.add(value);
  return [...stops].sort((a, b) => a - b);
}
