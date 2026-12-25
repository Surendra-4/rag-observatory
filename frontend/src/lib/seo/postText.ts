/**
 * A post of the Findings as a text: what `components/findings/PostPage.tsx` shows, in its order, with every number printed by
 * the same functions. A chart is its name, its caption and the numbers it is drawn from, which the page has behind "Show as a
 * table". `tests/unit/seo/posts.test.tsx` holds it to the page.
 */

import { METHOD } from "@/components/findings/Method";
import { triedIn, wereTried } from "@/components/findings/sweep";
import { kindOf } from "@/components/layout/rooms";
import { REPO } from "@/components/layout/SiteFooter";
import { dayInWords } from "@/lib/findings/posts";
import { quoted, readText, type Piece } from "@/lib/findings/text";
import type { Bars, Block as PostBlock, Made, Post, Results, Sweep, Table, Text } from "@/lib/findings/types";
import { headed, print, printerFor, withCommas } from "@/lib/findings/units";
import { learnHref } from "@/lib/learn/terms";
import { absolute } from "@/lib/site";
import { code, em, heading, link, list, p, strong, type Block, type Words } from "./document";

type Facts = Results["facts"];
/** A term is there to be read beside the plain name: "Word search (BM25)". */
type Named = { name: string; term?: string };
const named = ({ name, term }: Named): string => (term ? `${name} (${term})` : name);

function rich(text: Text, facts: Facts): Words {
  const say = (piece: Piece): Words[number] => {
    if (piece.type === "words") return piece.text;
    if (piece.type === "quote") return quoted(facts, piece.name, piece.unit);
    if (piece.type === "term") return link(absolute(learnHref(piece.id)), ...piece.pieces.map(say));
    return piece.type === "italics" ? em(...piece.pieces.map(say)) : code(piece.pieces.map(say).join(""));
  };
  return readText(text).map(say);
}

/** All of a post under its title: the short answer, its parts, and how it was measured. */
export function textOfPost({ answer, sections, next, results }: Post): Block[] {
  const { facts, made } = results;
  const count = { Figure: 0, Table: 0 };
  /** The name of a chart or a table, numbered as on the page, where each kind has a count of its own. */
  const name = (kind: keyof typeof count, title: string, caption?: Text): Block[] =>
    [p(strong(`${kind} ${++count[kind]}. ${title}`)), ...(caption ? [p(...rich(caption, facts))] : [])];
  /** What a chart measures, where its title does not say it already. */
  const measured = ({ title, y }: Pick<Bars, "title" | "y">): Block[] => (y.label === title ? [] : [p(em(headed(y.label, y.unit)))]);

  const said = (block: PostBlock): Block[] => {
    switch (block.type) {
      case "p": return [p(...rich(block.text, facts))];
      case "list": return [list(block.items.map((item) => rich(item, facts)), block.numbered)];
      case "note": return [p(strong(`${block.title}:`), " ", ...rich(block.text, facts))];
      case "try": return [p(...rich(block.text, facts)), p(link(absolute(block.href), block.label), kindOf(block.href.split(/[?#]/)[0]) === "account" ? ". You make an account first. It costs nothing." : ".")];
      case "table": {
        const table = results.tables[block.of];
        return [...name("Table", table.title, block.caption), numbersOfTable(table)];
      }
      case "sweep": {
        const sweep = results.sweeps[block.of];
        return [...name("Figure", sweep.title, block.caption), ...measured(sweep), numbersOfSweep(sweep)];
      }
      case "bars": {
        const bars = results.bars[block.of];
        return [...name("Figure", bars.title, block.caption), ...measured(bars), numbersOfBars([{ bars }])];
      }
      case "sets": {
        const sets = block.of.map((set) => ({ bars: results.bars[set.bars], of: rich(set.name, facts) }));
        return [...name("Figure", sets[0].bars.title, block.caption), ...measured(sets[0].bars), numbersOfBars(sets)];
      }
    }
  };
  return [
    p(...rich(answer, facts)),
    ...sections.flatMap(({ title, blocks }) => [heading(2, ...rich(title, facts)), ...blocks.flatMap(said)]),
    ...(next ? [heading(2, "Read next"), list(next.map(({ href, label }) => [link(absolute(href), label)]))] : []),
    ...method(made),
  ];
}

// ---- The numbers of a chart and of a table ------------------------------- //

/** As in `components/findings/SweepTable.tsx`: a row for each value that was tried, or for each point where the lines share no values. */
function numbersOfSweep(sweep: Sweep): Block {
  const { x, y, series, usual } = sweep;
  const values = triedIn(sweep);
  const [across, up] = [printerFor(x.unit, values), printerFor(y.unit, series.flatMap(({ points }) => points.map((point) => point.y)))];
  if (!wereTried(sweep)) {
    return {
      type: "table", numbers: [false, true, true], head: [["Line"], [headed(x.label, x.unit)], [headed(y.label, y.unit)]],
      rows: series.flatMap((line) => line.points.map((point) => [[named(line)], [across(point.x)], [up(point.y)]])),
    };
  }
  return {
    type: "table", numbers: [true, ...series.map(() => true)], head: [[headed(x.label, x.unit)], ...series.map((line) => [named(line)])],
    rows: values.map((value) => [
      [`${across(value)}${value === usual ? " (by default)" : ""}`],
      ...series.map(({ points }) => {
        const point = points.find((one) => one.x === value);
        return [point ? up(point.y) : "not tried"];
      }),
    ]),
  };
}

/** A row for each bar, with a column for each set of files where there are several. */
function numbersOfBars(sets: readonly { bars: Bars; of?: Words }[]): Block {
  const rows = [...new Map(sets.flatMap(({ bars }) => bars.bars.map((bar) => [bar.name, bar] as const))).values()];
  const columns = sets.map(({ bars: { y, bars } }) => {
    const show = printerFor(y.unit, bars.map(({ value }) => value));
    return new Map(bars.map(({ name, value }) => [name, show(value)]));
  });
  return {
    type: "table", numbers: [false, ...sets.map(() => true)],
    head: [[""], ...sets.map(({ bars: { y }, of }) => of ?? [headed(y.label, y.unit)])],
    rows: rows.map((bar) => [[named(bar)], ...columns.map((values) => [values.get(bar.name) ?? "not measured"])]),
  };
}

/** As in `components/findings/ResultTable.tsx`, but for the pairs of measures that share a column there: here each has its own. */
function numbersOfTable({ title, columns, rows }: Table): Block {
  const cells = columns.map(({ key, unit }) => {
    const show = unit === "text" ? String : printerFor(unit, rows.map((row) => row[key]).filter((cell) => typeof cell === "number"));
    return rows.map(({ [key]: cell }, i) => {
      if (cell === undefined) throw new Error(`The table “${title}” has no “${key}” in row ${i + 1}.`);
      return typeof cell === "number" ? show(cell) : withCommas(cell);
    });
  });
  return { type: "table", numbers: columns.map(({ unit }) => unit !== "text"), head: columns.map(({ label, unit }) => [headed(label, unit)]), rows: rows.map((_, i) => cells.map((column) => [column[i]])) };
}

// ---- How it was measured ------------------------------------------------- //

/** The words and the two printers that `components/findings/Method.tsx` keeps to itself. */
const PUBLIC = "A script wrote every number on this page. The script and the data are public, so you can run it yourself. The times depend on the machine.";
const labelOf = (name: string): Words[number] => (/[_.]/.test(name) ? code(name) : name.charAt(0).toUpperCase() + name.slice(1));
const settingOf = (name: string, value: number | string | boolean): string => {
  if (typeof value === "boolean") return value ? "on" : "off";
  if (typeof value === "string") return withCommas(value);
  return /\bseed\b/i.test(name) ? String(value) : value.toLocaleString("en-US", { maximumFractionDigits: 20 });
};

function method({ script, on, commit, seconds, data, models, settings, machine }: Made): Block[] {
  return [
    heading(2, METHOD.title),
    p(PUBLIC),
    list([
      ["Script: ", link(`${REPO}/blob/main/${script}`, code(script))],
      [`Run on: ${dayInWords(on)}`],
      ...(/^[0-9a-f]{7,40}$/i.test(commit) ? [["Code it ran: ", link(`${REPO}/commit/${commit}`, code(commit.slice(0, 7)))]] : []),
      [`Time it took: ${print(seconds, "s")}`],
      [`Machine: ${machine}`],
    ]),
    heading(3, "The data"),
    list(data.map(({ name, what, license, source, version }) => [link(source, name), `${version ? `, version ${version}` : ""}. ${withCommas(what)} License: ${license}`])),
    heading(3, "The models"),
    list(Object.entries(models).map(([role, model]) => [labelOf(role), ": ", code(model)])),
    heading(3, "Held fixed"),
    list(Object.entries(settings).map(([name, value]) => [labelOf(name), `: ${settingOf(name, value)}`])),
  ];
}
