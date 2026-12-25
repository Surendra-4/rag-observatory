import { formatNumber } from "@/lib/utils/format";

/** How many of `count` things, on average perhaps: "17", or "all 26". It never says all of what is not all, and never more than there are. */
export const howManyOf = (some: number, count: number): string => (some > count - 1e-6 ? `all ${formatNumber(count)}` : formatNumber(Math.min(Math.round(some), count - 1)));

/** "Speed, build time and memory" */
export const inARow = (words: readonly string[]): string => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`);
