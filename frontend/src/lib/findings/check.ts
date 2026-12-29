/** What is wrong with a post that its types cannot say. `tests/unit/findings/posts.test.ts` holds every post to it. */

import { GLOSSARY } from "@/lib/learn/glossary";
import { isDay } from "./posts";
import { firstSentence, readText, type Piece } from "./text";
import { QUOTED, typedNumbers } from "./typed";
import type { Axis, Block, Post, Results, SectionId, Text } from "./types";
import { UNIT_NAMES, isUnit, unfit } from "./units";

const ORDER: readonly SectionId[] = ["tested", "result", "means", "do", "wrong", "try"];
/** More lines than this in one chart cannot be told apart. */
const MOST_LINES = 5;

type Problem = [where: string, what: string];

/** Each problem in a sentence that says where it is. A post without any can be shown. */
export function problemsIn(post: Post): string[] {
  return [...inPost(post), ...inTexts(post), ...inTerms(post), ...inBlocks(post), ...inCharts(post), ...inResults(post.results)].map(([where, what]) => `${post.slug}, ${where}: ${what}`);
}

function* inPost({ slug, date, topics, answer, sections }: Post): Generator<Problem> {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) yield ["the slug", "small letters, digits and hyphens only"];
  if (!isDay(date)) yield ["the date", `“${date}” is no day like 2026-12-24`];
  if (topics.length < 1 || topics.length > 3) yield ["the topics", `there are ${topics.length}, and there should be one to three`];
  if (!readText(answer).some(quotesNumber)) yield ["the answer", "it quotes no number, and there should be one that carries it"];
  const inVerdict = quotesIn(readText(firstSentence(answer))).filter(quotesNumber).length;
  if (inVerdict > 1) yield ["the answer", `its first sentence, which stands alone in the list, quotes ${inVerdict} numbers, and should quote one at most`];
  if (sections.map(({ id }) => id).join() !== ORDER.join()) yield ["the sections", `they are ${sections.map(({ id }) => id).join(", ")}, and should be ${ORDER.join(", ")}`];
  for (const { id, blocks } of sections) {
    if (!blocks.length) yield [id, "there is nothing in it"];
    if (id === "try" && blocks.length && !blocks.some(({ type }) => type === "try")) yield [id, "it has no way into a room: a block of the type “try”"];
  }
}

const quotesNumber = (piece: Piece): boolean => (piece.type === "quote" ? piece.unit !== undefined : piece.type !== "words" && piece.pieces.some(quotesNumber));

function* inTexts({ title, answer, head, mailed, sections, results: { facts } }: Post): Generator<Problem> {
  const texts: [where: string, text: Text][] = [["the title", title], ["the answer", answer]];
  if (mailed?.source) texts.push(["the source in a mail", mailed.source]);
  if (head) texts.push(["the title in the head", head.title], ["the description in the head", head.description]);
  for (const { id, title, blocks } of sections) texts.push([id, title], ...blocks.flatMap(textsOf).map((text): [string, Text] => [id, text]));
  for (const [where, text] of texts) {
    const said = text.length > 48 ? `${text.slice(0, 48)}…` : text;
    for (const what of inText(text, facts)) yield [where, `${what} In “${said}”`];
  }
}

function textsOf(block: Block): readonly Text[] {
  switch (block.type) {
    case "p": return [block.text];
    case "list": return block.items;
    case "note": return [block.title, block.text];
    case "try": return [block.text, block.label];
    case "sets": return [...block.of.map(({ name }) => name), block.caption];
    default: return block.caption === undefined ? [] : [block.caption];
  }
}

function* inText(text: Text, facts: Results["facts"]): Generator<string> {
  const pieces = readText(text);
  for (const { name, unit } of quotesIn(pieces)) {
    const quote = `{${unit === undefined ? name : `${name}:${unit}`}}`;
    const fact = Object.hasOwn(facts, name) ? facts[name] : undefined;
    if (fact === undefined) yield `${quote} quotes a fact that the results do not have.`;
    else if (typeof fact !== "number") { if (unit !== undefined) yield `${quote} gives a unit to a word.`; }
    else if (!isUnit(unit)) yield `${quote} needs a unit: ${UNIT_NAMES}.`;
    else {
      const reason = unfit(fact, unit);
      if (reason) yield `${quote}: ${fact} ${reason}.`;
    }
  }
  const words = outsideCode(pieces);
  if (/[{}[\]*`]/.test(words)) yield "A brace, a bracket, a star or a backtick has no partner.";
  for (const number of typedNumbers(words)) yield `“${number}” was typed by hand. Put the number in the results and quote it.`;
}

const quotesIn = (pieces: readonly Piece[]): Extract<Piece, { type: "quote" }>[] =>
  pieces.flatMap((piece) => (piece.type === "quote" ? [piece] : piece.type === "words" ? [] : quotesIn(piece.pieces)));

const outsideCode = (pieces: readonly Piece[]): string =>
  pieces.map((piece) => (piece.type === "words" ? piece.text : piece.type === "quote" ? QUOTED : piece.type === "code" ? "“”" : outsideCode(piece.pieces))).join("");

/** A term leads to the glossary where it first stands, and only from running text: a title and the answer stand in lists too, where all of the entry is a link already. */
function* inTerms({ title, answer, head, sections }: Post): Generator<Problem> {
  const elsewhere = [title, answer, head?.title, head?.description, ...sections.flatMap(({ title, blocks }) => [title, ...blocks.flatMap((block) => textsOf(block).filter((text) => !running(block).includes(text)))])];
  for (const text of elsewhere) for (const id of termsIn(readText(text ?? ""))) yield ["the terms", `“${id}” is linked where there can be no link: “${text}”`];
  const linked = sections.flatMap(({ blocks }) => blocks.flatMap((block) => running(block).flatMap((text) => termsIn(readText(text)))));
  for (const id of new Set(linked)) if (!Object.hasOwn(GLOSSARY, id)) yield ["the terms", `the glossary has no “${id}”`];
  yield* twice("the terms", linked);
}

const running = (block: Block): readonly Text[] => (block.type === "p" || block.type === "note" ? [block.text] : block.type === "list" ? block.items : []);

const termsIn = (pieces: readonly Piece[]): string[] => pieces.flatMap((piece) => (piece.type === "term" ? [piece.id] : piece.type === "italics" ? termsIn(piece.pieces) : []));

function* inBlocks({ sections, results }: Post): Generator<Problem> {
  for (const { id, blocks } of sections) {
    for (const block of blocks) {
      if (block.type === "try" && !/^\/(?!\/)/.test(block.href)) yield [id, `the way into a room leads to “${block.href}”, which does not begin with “/”`];
      if (block.type === "sweep" && !Object.hasOwn(results.sweeps, block.of)) yield [id, `the results have no sweep “${block.of}”`];
      if (block.type === "bars" && !Object.hasOwn(results.bars, block.of)) yield [id, `the results have no bars “${block.of}”`];
      if (block.type === "sets") yield* inSets(id, block.of, results);
      if (block.type === "table" && !Object.hasOwn(results.tables, block.of)) yield [id, `the results have no table “${block.of}”`];
    }
  }
}

/** What a chart is about, what the small chart in the list shows and what a mail shows are named, and a name can be wrong. */
function* inCharts({ chart, mailed, sections, results }: Post): Generator<Problem> {
  if (mailed?.of !== undefined && !Object.hasOwn(results.sweeps, mailed.of) && !Object.hasOwn(results.bars, mailed.of)) {
    yield ["the figure in a mail", `the results have no sweep and no bars “${mailed.of}”`];
  }
  const drawn = sections.flatMap(({ id, blocks }) => blocks.flatMap((block) => (block.type === "sweep" || block.type === "bars" || block.type === "sets" ? [{ id, block }] : [])));
  for (const { id, block } of drawn) {
    if (block.about === undefined) continue;
    const charts = block.type === "sweep" ? [results.sweeps[block.of]?.series] : block.type === "bars" ? [results.bars[block.of]?.bars] : block.of.map(({ bars }) => results.bars[bars]?.bars);
    if (charts.some((named) => named && !named.some(({ name }) => name === block.about))) yield [id, `a chart is about “${block.about}”, which is not in it`];
  }
  if (!chart) return;
  const shown = drawn.find(({ block }) => block.of === chart.of) ?? drawn[0];
  if (chart.of !== undefined && shown?.block.of !== chart.of) return yield ["the chart in the list", `no chart of the post is of “${chart.of}”`];
  if (chart.at === undefined) return;
  const [block, at] = [shown?.block, results.facts[chart.at]];
  const points = block?.type === "sweep" ? results.sweeps[block.of]?.series.flatMap(({ points }) => points.map(({ x }) => x)) ?? [] : [];
  if (!points.some((x) => x === at)) yield ["the chart in the list", `its mark stands at “${chart.at}”, where the chart has no point`];
}

/** Bars side by side are compared by eye, so they have to measure the same, on one scale. Only shares have that: each is a part of the whole. */
function* inSets(id: SectionId, sets: Extract<Block, { type: "sets" }>["of"], results: Results): Generator<Problem> {
  if (sets.length < 2) yield [id, "a chart of several sets needs two at least"];
  for (const { bars } of sets) if (!Object.hasOwn(results.bars, bars)) yield [id, `the results have no bars “${bars}”`];
  const there = sets.filter(({ bars }) => Object.hasOwn(results.bars, bars)).map(({ bars }) => results.bars[bars]);
  if (new Set(there.map(({ title, y }) => `${title} ${y.label} ${y.unit}`)).size > 1) yield [id, "the bars of a chart of several sets do not all measure the same"];
  if (there.some(({ y }) => y.unit !== "share")) yield [id, "a chart of several sets can only show shares"];
}

function* inResults({ made, facts, sweeps, bars, tables }: Results): Generator<Problem> {
  if (!isDay(made.on)) yield ["made", `“${made.on}” is no day like 2026-12-24`];
  if (!made.data.length) yield ["made", "it does not say what it was measured on"];
  for (const { name, license, source } of made.data) {
    if (!license) yield ["made", `the licence of “${name}” is missing`];
    if (!/^https:\/\//.test(source)) yield ["made", `the source of “${name}” is no address: “${source}”`];
  }
  for (const [name, fact] of Object.entries(facts)) {
    if (typeof fact !== "number" && typeof fact !== "string") yield ["facts", `“${name}” is neither a number nor a word`];
  }
  for (const [name, { x, y, series, usual }] of Object.entries(sweeps)) {
    const where = `the sweep “${name}”`;
    if (series.length < 1 || series.length > MOST_LINES) yield [where, `it has ${series.length} lines, and there should be one to ${MOST_LINES}`];
    yield* twice(where, series.map((line) => line.name));
    if (usual !== undefined) yield* onAxis(where, x, [usual]);
    for (const { name: line, points } of series) {
      if (!points.length) yield [where, `“${line}” has no points`];
      yield* onAxis(where, x, points.map((point) => point.x));
      yield* onAxis(where, y, points.map((point) => point.y));
    }
  }
  for (const [name, { y, bars: some }] of Object.entries(bars)) {
    const where = `the bars “${name}”`;
    if (!some.length) yield [where, "there are none"];
    yield* twice(where, some.map((bar) => bar.name));
    yield* onAxis(where, y, some.map((bar) => bar.value));
  }
  for (const [name, { columns, rows }] of Object.entries(tables)) {
    const where = `the table “${name}”`;
    if (!rows.length) yield [where, "it has no rows"];
    yield* twice(where, columns.map(({ key }) => key));
    for (const { key, unit } of columns) {
      if (unit !== "text" && !isUnit(unit)) yield [where, `“${key}” has the unit “${unit}”, which is none of ${UNIT_NAMES}`];
      for (const [i, row] of rows.entries()) {
        const cell: unknown = row[key];
        const reason = typeof cell === "number" ? (isUnit(unit) ? unfit(cell, unit) : null) : typeof cell === "string" && cell !== "" ? null : "is neither a number nor a word";
        if (reason) yield [where, `“${key}” of row ${i + 1}: ${cell === "" ? "nothing" : String(cell)} ${reason}`];
      }
    }
  }
}

function* onAxis(where: string, { label, unit, log }: Axis, values: readonly number[]): Generator<Problem> {
  if (!isUnit(unit)) return yield [where, `“${label}” has the unit “${String(unit)}”, which is none of ${UNIT_NAMES}`];
  for (const value of values) {
    const reason = unfit(value, unit) ?? (log && value <= 0 ? "has no place on an axis whose steps multiply" : null);
    if (reason) yield [where, `“${label}”: ${value} ${reason}`];
  }
}

function* twice(where: string, names: readonly string[]): Generator<Problem> {
  for (const name of new Set(names.filter((name, i) => names.indexOf(name) !== i))) yield [where, `“${name}” is there twice`];
}
