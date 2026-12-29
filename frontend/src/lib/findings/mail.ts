/**
 * What the mail about a finding says, made from its post and from nothing else: a mail adds no words of its own, so that one
 * can be made of any post. `src/newsletter/findings.json`, which the server reads, is this for every post, written by
 * tests/unit/findings/mailData.test.ts, which fails when a post has changed and the file was not renewed.
 */

import { barAbout, lineAbout } from "@/components/findings/looks";
import { firstSentence, plainText } from "./text";
import type { Block, Post } from "./types";
import { headed, printerFor } from "./units";

/** One bar: its name and its value as the site prints them, and how long it is, from 0 to 1. */
export type MailRow = { name: string; value: string; share: number; marked: boolean };

/** `rows_are` is what the names of the rows are, and stands above them. */
export type MailFigure = { caption: string; rows_are: string; rows: MailRow[]; source: string };

/** As `src/newsletter/findings.py` reads it, and `src/mailing` sets it. */
export type MailFinding = { slug: string; title: string; date: string; verdict: string; rest: string; figure: MailFigure | null };

/** More bars than this are too many to read in a mail. */
export const MOST_BARS = 8;

type Drawn = Extract<Block, { type: "sweep" | "bars" | "sets" }>;
const isDrawn = (block: Block): block is Drawn => block.type === "sweep" || block.type === "bars" || block.type === "sets";

/**
 * The figure, or null where the chart cannot be said as one row of at most `MOST_BARS` bars that are each a share: several
 * lines of which the post names none for its mail, a time or a count, or several sets of bars in one chart.
 */
function figureOf({ chart, mailed, sections, results }: Post): MailFigure | null {
  const { facts, made } = results;
  const drawn = sections.flatMap(({ blocks }) => blocks.filter(isDrawn));
  const listed = drawn.find(({ of }) => of === chart?.of) ?? drawn[0]; // the chart beside the question in the list
  const of = mailed?.of ?? (listed && listed.type !== "sets" ? listed.of : undefined);
  if (of === undefined) return null;
  const block = drawn.find((one) => one.type !== "sets" && one.of === of);
  const about = block && block.type !== "sets" ? block.about : undefined;
  const source = mailed?.source ? plainText(mailed.source, facts) : `Data: ${made.data.map(({ name }) => name).join("; ")}.`;
  const said = (rows: MailRow[], caption: string, rows_are: string): MailFigure | null =>
    rows.length && rows.length <= MOST_BARS ? { caption, rows_are, rows, source } : null;

  if (Object.hasOwn(results.bars, of)) {
    const { title, y, bars } = results.bars[of];
    if (y.unit !== "share") return null;
    const show = printerFor(y.unit, bars.map(({ value }) => value));
    const marked = barAbout(results.bars[of], about);
    return said(
      bars.map(({ name, term, value }, i) => ({ name: term ? `${name} (${term})` : name, value: show(value), share: value, marked: i === marked })),
      title, headed(y.label, y.unit),
    );
  }

  const sweep = results.sweeps[of];
  // Of several lines one alone says less than the chart does: only a post that asks for it has it.
  if (!sweep || sweep.y.unit !== "share" || (mailed?.of === undefined && sweep.series.length > 1)) return null;
  const { x, y, series, usual } = sweep;
  const points = [...series[lineAbout(series, about)].points].sort((a, b) => a.x - b.x);
  const across = printerFor(x.unit, points.map((point) => point.x));
  const up = printerFor(y.unit, points.map((point) => point.y));
  // The mark stands where the post's small chart has it, and otherwise at what the site starts with.
  const at = chart?.at !== undefined && of === listed?.of ? Number(facts[chart.at]) : usual;
  return said(
    points.map((point) => ({ name: across(point.x), value: up(point.y), share: point.y, marked: point.x === at })),
    sweep.title, headed(x.label, x.unit),
  );
}

/** The mail's words about a post: its question, its answer split after the verdict, and its figure. */
export function forMail(post: Post): MailFinding {
  const { slug, date, results: { facts } } = post;
  const verdict = firstSentence(post.answer);
  return {
    slug,
    title: plainText(post.title, facts),
    date,
    verdict: plainText(verdict, facts),
    rest: plainText(post.answer.slice(verdict.length).trim(), facts),
    figure: figureOf(post),
  };
}
