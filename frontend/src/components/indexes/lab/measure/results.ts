/** What the numbers of a benchmark belong to, which of them can stand side by side, and what moved from one run to the next. */

import { aboutTheSame, againstExact, BEST, bestTrades, closest, ENOUGH, exactOf, findsEnough, SAME, SAME_MS, type Measured } from "@/components/charts/trade";
import type { Benchmark } from "@/lib/lab/client";
import type { Settings } from "@/lib/lab/parts";
import { applying, recipeFor } from "@/lib/lab/recipes";
import type { ParamSpec } from "@/lib/lab/types";
import { howManyOf, inARow } from "@/lib/lab/words";
import { formatNumber, formatShare, formatTime, plural } from "@/lib/utils/format";
import type { RoomIndex } from "../room";
import { sameAsked, type Asked } from "./questions";

/**
 * The room keeps the latest benchmark of an index. What it was asked, and the runs before it, are kept here for as long as
 * the room keeps that benchmark: they go with the index, with the passages and with the person's sign-in.
 */
const behind = new WeakMap<Benchmark, { asked: Asked; turn: number; earlier: readonly Benchmark[] }>();
let turns = 0;

/** To be called for a new benchmark before the room gets it. `before` is the one it takes the place of. */
export function remember(benchmark: Benchmark, asked: Asked, before: Benchmark | null): void {
  const then = before && behind.get(before)?.asked;
  const comparable = before && then && sameAsked(then, asked) ? runsOf(before) : [];
  behind.set(benchmark, { asked, turn: ++turns, earlier: comparable.filter((run) => !sameSettings(run.settings, benchmark.settings)) });
}

/** A benchmark and the ones of the same index before it, the latest first: the same questions, other search settings. */
export const runsOf = (benchmark: Benchmark): Benchmark[] => [benchmark, ...(behind.get(benchmark)?.earlier ?? [])];

const sameSettings = (a: Settings, b: Settings): boolean => Object.keys(a).every((key) => a[key] === b[key]);

/** An index as it was measured once. `benchmark` is null if it was not measured with the questions that were asked last. */
export type Run = { id: string; index: RoomIndex; name: string; benchmark: Benchmark | null };

/** The runs that can be held against each other, and what all of those were asked. `asked` is null before the first benchmark. */
export function sideBySide(indexes: readonly RoomIndex[]): { asked: Asked | null; runs: Run[] } {
  const latest = indexes.flatMap(({ benchmark }) => (benchmark && behind.get(benchmark)) || []).sort((a, b) => b.turn - a.turn)[0];
  const asked = latest?.asked ?? null;
  const runs = indexes.flatMap((index): Run[] => {
    const { benchmark } = index;
    const own = benchmark && behind.get(benchmark)?.asked;
    if (!benchmark || !own || !asked || !sameAsked(own, asked)) return [{ id: index.id, index, name: index.name, benchmark: null }];
    const all = runsOf(benchmark);
    return all.map((run) => ({
      id: [index.id, ...Object.values(run.settings)].join(" "),
      index, benchmark: run,
      name: all.length > 1 ? `${index.name}, ${howSearched(index, run)}` : index.name,
    }));
  });
  return { asked, runs };
}

/** The runs as the chart takes them. */
export const measuredOf = (runs: readonly Run[]): Measured[] =>
  runs.flatMap(({ id, index: { kind }, name, benchmark }) => (benchmark ? [{ id, kind, name, recall: benchmark.recall, ms: benchmark.time.median }] : []));

/** The settings of an index that can change from one search to the next. */
export const searchSpecs = ({ kind, params }: Pick<RoomIndex, "kind" | "params">): ParamSpec[] =>
  applying(recipeFor(kind), params).filter((spec) => spec.when === "search");

/** How many passages a question was compared with in a run, on average: "17", or "all 26". Centers and planes are not passages, and one that was checked again counts once. */
export const comparedIn = ({ comparedShare }: Benchmark, { count }: Pick<RoomIndex, "count">): string => howManyOf(comparedShare * count, count);

/** An exact scan that takes less than this many milliseconds is instant to anybody. */
const INSTANT_MS = 10;

/** What came out, once and in words: which one is the best trade, and why. `small`: nobody needs an index at this size, so the stress test is the place to see what one is for. Null with fewer than two to compare. */
export function verdict(runs: readonly Run[]): { title: string; text: string; small: boolean } | null {
  const measured = measuredOf(runs);
  if (measured.length < 2) return null;
  const [[best, ...alike], exact] = [bestTrades(measured), exactOf(measured)];
  const enough = `at least ${formatShare(ENOUGH)} of the true nearest`;
  if (!best || !exact) return { title: best ? `${BEST}: ${best.name}` : `None of these finds ${enough}`, text: `${closest(measured).name} finds the most.`, small: false };

  const passages = plural(runs[0].index.count, "passage");
  const instant = exact.ms < INSTANT_MS;
  const all = measured.every(({ recall }) => recall >= 1);
  const everything = `With ${passages} every index here finds everything`;
  const scan = `${formatTime(exact.ms)} a question${instant ? ", which is already instant" : ""}`;
  // With a slow exact scan, two times can differ by more than that and still be about the same.
  const faster = measured.some((index) => findsEnough(index) && exact.ms - index.ms >= SAME_MS) ? "clearly faster" : "even a tenth of a millisecond faster";
  const text = best === exact
    ? [`It takes ${scan}.`, all ? `${everything}, and none is ${faster}.` : `None that finds ${enough} is ${faster}.`]
    : [
      `${alike.length ? "One of the fastest that find" : "The fastest that finds"} ${enough}: ${formatShare(best.recall)} in ${formatTime(best.ms)} a question, ${againstExact(best, exact)}.`,
      ...(alike.length ? [`${inARow(alike.map(({ name, recall }) => `${name} (${formatShare(recall)})`))} ${alike.length === 1 ? "is" : "are"} about as fast.`] : []),
      ...(all ? [`${everything}.`] : []),
      ...(instant ? [`But the exact scan takes ${formatTime(exact.ms)}, which is already instant.`] : []),
    ];
  return { title: `${BEST}: ${best === exact ? "the exact scan" : best.name}`, text: text.join(" ").replaceAll(" ms", "\u00a0ms"), small: instant || all };
}

/** How an index was searched, to go after its name: "Clusters, 32 cells" and then "6 searched". Empty for the exact scan. */
export function howSearched({ kind, count }: Pick<RoomIndex, "kind" | "count">, { k, settings }: Pick<Benchmark, "k" | "settings">): string {
  const { nprobe, quantizer_efSearch, efSearch, search_k, rerank } = settings;
  // Whatever the setting says, a search keeps at least as many as it is to find, and there are no more than there are.
  const kept = (some: number) => howManyOf(Math.min(Math.max(some, k), count), count);
  const parts: string[] = [];
  // The name of someone's own index says what it is made of, and not how many cells it has.
  if (nprobe !== undefined) parts.push(`${kind === "custom" ? plural(nprobe, "cell") : formatNumber(nprobe)} searched`);
  if (quantizer_efSearch !== undefined) parts.push(plural(quantizer_efSearch, "candidate cell"));
  for (const candidates of [efSearch, search_k]) if (candidates !== undefined) parts.push(`${kept(candidates)} ${Math.max(candidates, k) === 1 ? "candidate" : "candidates"}`);
  if (rerank !== undefined) parts.push(`${rerank ? kept(rerank) : "none"} re-checked`);
  return parts.join(", ");
}

/** What a change of settings did: "Cells searched 1 instead of 6: …". Null where there is no run to hold it against. */
export function whatMoved(index: Pick<RoomIndex, "kind" | "params" | "count">, [now, before]: readonly Benchmark[]): string | null {
  if (!before) return null;
  const changed = searchSpecs(index).filter(({ key }) => now.settings[key] !== before.settings[key]);
  const changes = changed.map(({ key, label }) => `${label} ${formatNumber(now.settings[key])} instead of ${formatNumber(before.settings[key])}`);
  const from = (is: string, was: string, still = "is still") => (is === was ? `${still} ${is}` : `went from ${was} to ${is}`);
  // The number and its unit stay on one line.
  const time = (run: Benchmark) => formatTime(run.time.median).replace(" ", "\u00a0");
  const isSame = time(now) !== time(before) && aboutTheSame(now.time.median, before.time.median);
  const moved = `${changes.join(", ")}: recall ${from(formatShare(now.recall), formatShare(before.recall))}, time per question `
    + `${isSame ? `is ${SAME} (${time(before)}, then ${time(now)})` : from(time(now), time(before))}, and passages compared ${from(comparedIn(now, index), comparedIn(before, index), "are still")}.`;
  // With two settings changed, one kind of work may have taken the place of another, and fewer comparisons can take longer.
  const late = changed.length === 1 ? heldUp(now, before) : null;
  return late ? `${moved} Fewer comparisons should take less time, so this device was busy with something else in the run with `
    + `${formatNumber(late.settings[changed[0].key])}. Measure that one again.` : moved;
}

/** The clock alone can be off by a tenth of the time. */
const CLEARLY = 1.1;

/** Of two runs of an index, the one that did less and still took longer, by a time that counts. Other programs only ever add time, so it was that one they held up. */
function heldUp(a: Benchmark, b: Benchmark): Benchmark | null {
  const [less, more] = a.compared < b.compared ? [a, b] : [b, a];
  return less.compared < more.compared && less.time.median > Math.max(more.time.median * CLEARLY, more.time.median + SAME_MS) ? less : null;
}
