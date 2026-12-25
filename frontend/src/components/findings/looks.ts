import { indexInk, indexName, indexShape, indexTerm } from "@/components/charts/indexKinds";
import type { Bars, Post, Series } from "@/lib/findings/types";
import type { IndexKind } from "@/lib/lab/types";

/** Shapes for what is no index, drawn like those in `charts/indexKinds.ts`. No kind of index has one of them, because the rest of the site teaches that a circle is Clusters. */
const OTHERS = {
  star: "M0-6.2 1.5-2.1 5.9-1.9 2.5 .8 3.6 5 0 2.6-3.6 5-2.5 .8-5.9-1.9-1.5-2.1Z",
  hourglass: "M-4.8-5.6H4.8L1 0 4.8 5.6H-4.8L-1 0Z",
  chevron: "M0-4.6 6 2.2 4 4.4 0 0-4 4.4-6 2.2Z",
  bar: "M-1.2-5.8H1.2V5.8H-1.2Z",
  moon: "M3.7-5.2A5.6 5.6 0 1 0 3.7 5.2A5.6 5.6 0 0 1 3.7-5.2Z",
} as const;
type Other = keyof typeof OTHERS;

const INDEXES: readonly IndexKind[] = ["flat", "ivf", "trees", "imi", "ivfhnsw", "hnsw", "sq", "pq", "opq", "lsh", "ivfpq", "hnswpq", "opqivfpq", "custom"];

/** The shape on every point of a line. */
export type Mark = IndexKind | Other;

const isOther = (mark: Mark): mark is Other => Object.hasOwn(OTHERS, mark);
export const markShape = (mark: Mark): string => (isOther(mark) ? OTHERS[mark] : indexShape(mark));
/** What is filled of it. What is no index is solid. */
export const markInk = (mark: Mark): string | null => (isOther(mark) ? OTHERS[mark] : indexInk(mark));

/** For `fill`, `stroke` or `color`, in whichever theme is on. */
export const CORAL = "rgb(var(--accent))";
export const INK = "rgb(var(--fg))";
const PALE = "rgb(var(--border-strong))";

type Stroke = { color: string; dash?: string };
/** A chart is printed in ink, dark and pale, and what it is about in the one colour. Lines of one ink are broken each in its own way. */
const STROKES: readonly Stroke[] = [{ color: INK }, { color: PALE }, { color: INK, dash: "7 6" }, { color: PALE, dash: "7 6" }, { color: INK, dash: "1 6" }, { color: PALE, dash: "1 6" }];

export type Look = Stroke & { mark: Mark };

type Named = { name: string; term?: string };

/** The search that this site uses, which is what a chart of searches is about. */
const OWN_SEARCH = "Merged";

/** The line that a chart is about: the one its author names, else the one the site starts with, else the site's own search, else the first. */
export function lineAbout(series: readonly Pick<Series, "name" | "usual">[], about?: string): number {
  const found = [series.findIndex(({ name }) => name === about), series.findIndex(({ usual }) => usual), series.findIndex(({ name }) => name === OWN_SEARCH)];
  return found.find((i) => i >= 0) ?? 0;
}

/** The bar that a chart is about, if it is about one of them: -1 is none, and then all are ink. */
export const barAbout = ({ bars }: Pick<Bars, "bars">, about: string = OWN_SEARCH): number => bars.findIndex(({ name }) => name === about);

/** What stands for a kind of index has that kind's mark, whatever else is in the chart. */
const ownMark = ({ name, term }: Named): IndexKind | undefined => INDEXES.find((kind) => term === indexTerm(kind) || name === indexName(kind));

/** The searches have the same mark in every post. */
const SEARCHES = new Map<string, Other>([["Merged", "star"], ["Word search", "bar"], ["Meaning search", "moon"], ["Second reading", "chevron"]]);

/** For each sweep of a post: how each of its lines looks, and which of them it is about. */
export type Looks = Readonly<Record<string, { lines: readonly Look[]; about: number }>>;

/**
 * The looks in all charts of a post. A name has the same mark in every chart, and the same ink wherever the chart is not
 * about it. No two lines of one chart have the same mark, unless both stand for one kind of index.
 */
export function looksOf({ sections, results }: Post): Looks {
  const sweeps = sections.flatMap(({ blocks }) => blocks.flatMap((block) => (block.type === "sweep" ? [{ ...block, series: results.sweeps[block.of].series }] : [])));
  /** Of the names that are no index's. A search has its own from the start, so that no other name takes it. */
  const marks = new Map(sweeps.flatMap(({ series }) => series.flatMap(({ name }) => (SEARCHES.has(name) ? [[name, SEARCHES.get(name)!] as const] : []))));
  const strokes = new Map<string, number>();

  const marksOf = (series: readonly Named[]): Mark[] => {
    const here = new Set<Mark>(series.flatMap((one) => ownMark(one) ?? []));
    const kept = series.map((one) => {
      const mark = ownMark(one) ?? marks.get(one.name);
      if (!mark || (isOther(mark) && here.has(mark))) return null;
      here.add(mark);
      return mark;
    });
    return series.map(({ name }, i) => kept[i] ?? newMark(name, here));
  };
  /** One that is not in the chart yet, and that no other name has if there is one. */
  const newMark = (name: string, here: Set<Mark>): Mark => {
    const free = (Object.keys(OTHERS) as Other[]).filter((mark) => !here.has(mark));
    if (!free.length) throw new Error(`There is no mark left for “${name}”: a chart can hold ${Object.keys(OTHERS).length} lines that are no index's.`);
    const mark = free.find((one) => ![...marks.values()].includes(one)) ?? free[0];
    here.add(mark);
    if (!marks.has(name)) marks.set(name, mark);
    return mark;
  };

  const strokesOf = (series: readonly Named[], about: number): Stroke[] => {
    const here = new Set<number>();
    const kept = series.map(({ name }, i) => {
      const stroke = strokes.get(name);
      if (i === about || stroke === undefined || here.has(stroke)) return undefined;
      here.add(stroke);
      return stroke;
    });
    return series.map(({ name }, i) => {
      if (i === about) return { color: CORAL };
      const stroke = kept[i] ?? STROKES.findIndex((_, s) => !here.has(s));
      here.add(stroke);
      if (!strokes.has(name)) strokes.set(name, stroke);
      return STROKES[stroke];
    });
  };

  return Object.fromEntries(sweeps.map(({ of, series, about: named }) => {
    const about = lineAbout(series, named);
    const [marks, strokes] = [marksOf(series), strokesOf(series, about)];
    return [of, { about, lines: marks.map((mark, i) => ({ mark, ...strokes[i] })) }];
  }));
}
