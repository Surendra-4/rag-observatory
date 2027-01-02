import * as React from "react";
import Link from "next/link";
import { SECTION } from "@/components/learn/SectionTitle";
import { AskForm } from "@/components/newsletter/AskForm";
import { ArrowRightIcon } from "@/components/ui/icons";
import { firstSentence, plainText } from "@/lib/findings/text";
import type { Post, Results, Sweep, Text } from "@/lib/findings/types";
import { headed } from "@/lib/findings/units";
import { cn } from "@/lib/utils/cn";
import { plural } from "@/lib/utils/format";
import { BarRows } from "./BarRows";
import { Dateline } from "./Dateline";
import { ChartFigure, TableFigure } from "./Figure";
import { barAbout, looksOf, type Looks } from "./looks";
import { METHOD, Method } from "./Method";
import { PostContents } from "./PostContents";
import { Questions } from "./Questions";
import { ReadNext } from "./ReadNext";
import { ResultTable } from "./ResultTable";
import { Rich } from "./Rich";
import { runsOf, type Cell, type Drawn, type Said } from "./runs";
import { SideNote } from "./SideNote";
import { QUESTION, RESULT, SMALL_TITLE, TITLE } from "./sizes";
import { SweepChart } from "./SweepChart";
import { TryIt } from "./TryIt";
import { withWords } from "./withWords";

/**
 * One finding, set as a paper: the question, the result in a sentence with the rest of the short answer under it, the
 * six parts of the post, where to read on, and how it was measured. `others` are asked at its end: they are none of those
 * that the post names itself under "Read next".
 */
export function PostPage({ post, others = [] }: { post: Post; others?: readonly Post[] }) {
  // The post as it is shown: everything below reads this one, since the drawn blocks are told apart by which object they are.
  const shown = withWords(post);
  const { title, answer, results, sections } = shown;
  const { facts } = results;
  const looks = looksOf(shown);
  const sweeps = sections.flatMap(({ blocks }) => blocks.flatMap((block) => (block.type === "sweep" ? results.sweeps[block.of] : [])));
  const places = placesOf(shown);
  const rich = (text: Text) => <Rich text={text} facts={facts} />;
  const result = firstSentence(answer);
  const more = answer.slice(result.length).trim();
  return (
    <div className="pt-4 xl:grid xl:grid-cols-[14rem_minmax(0,1fr)] xl:gap-x-16 xl:pt-12">
      <PostContents parts={[...sections.map(({ id, title }) => ({ id, title: plainText(title, facts) })), METHOD]} />
      <article className="min-w-0 max-w-[59.5rem] max-xl:mt-4">
        <header className="border-b border-border pb-8 sm:pb-10">
          <h1 className={cn(QUESTION, "max-w-[46rem]")}>{rich(title)}</h1>
          <p className={cn(RESULT, "mt-6 max-w-[42rem] sm:mt-7")}><Rich text={result} facts={facts} marked /></p>
          {more && <p className="reading mt-4"><Rich text={more} facts={facts} marked /></p>}
          <p className="mt-6 text-[0.9375rem] text-fg-muted"><Dateline post={post} /></p>
        </header>
        {sections.map(({ id, title, blocks }, s) => (
          <section key={id} id={id} tabIndex={-1} aria-labelledby={`${id}-title`} className={cn(SECTION, s ? "mt-16" : "mt-10")}>
            <h2 id={`${id}-title`} className={TITLE}>{rich(title)}</h2>
            {runsOf(blocks).map((run, i) => ("drawn" in run
              ? <div key={i} className={i ? "my-12" : "mb-12 mt-7"}><DrawnBlock block={run.drawn} n={places.get(run.drawn)!} results={results} looks={looks} among={sweeps} /></div>
              : <SaidBlocks key={i} cells={run.cells} rows={run.rows} rich={rich} />))}
          </section>
        ))}
        {post.next && <ReadNext links={post.next} />}
        <Method made={results.made} />
        {others.length > 0 && (
          <section aria-labelledby="others" className="mt-16">
            <h2 id="others" className={SMALL_TITLE}>Other questions</h2>
            <Questions posts={others} />
          </section>
        )}
        <Link href="/findings" className="link mt-6 inline-flex min-h-11 items-center gap-2"><ArrowRightIcon className="rotate-180" />Back to all findings</Link>
      </article>
      {/* Outside the article: it is no part of what was measured, and the Markdown copy has nothing of it. */}
      <AskForm className="mt-12 border-t border-border pt-9 xl:col-start-2" />
    </div>
  );
}

/** The number of each chart and each table: two counts, as in a paper. */
function placesOf({ sections }: Post): ReadonlyMap<Drawn, number> {
  const drawn = sections.flatMap(({ blocks }) => runsOf(blocks).flatMap((run) => ("drawn" in run ? [run.drawn] : [])));
  const [tables, charts] = [drawn.filter(({ type }) => type === "table"), drawn.filter(({ type }) => type !== "table")];
  return new Map([tables, charts].flatMap((some) => some.map((block, i) => [block, i + 1] as const)));
}

/** A longer table is closed until someone asks: whoever reads on has not got to get past all of it. */
const MOST_ROWS = 10;

function DrawnBlock({ block, n, results, looks, among }: { block: Drawn; n: number; results: Results; looks: Looks; among: readonly Sweep[] }) {
  const caption = block.caption && <Rich text={block.caption} facts={results.facts} />;
  switch (block.type) {
    case "table": {
      const table = results.tables[block.of];
      return <TableFigure n={n} title={table.title} caption={caption} folded={table.rows.length > MOST_ROWS && plural(table.rows.length, "row")}><ResultTable table={table} /></TableFigure>;
    }
    case "sweep": {
      const sweep = results.sweeps[block.of];
      return <ChartFigure n={n} title={sweep.title} caption={caption}><SweepChart sweep={sweep} looks={looks[block.of].lines} about={looks[block.of].about} among={among} /></ChartFigure>;
    }
    case "bars": {
      const bars = results.bars[block.of];
      return <ChartFigure n={n} title={bars.title} caption={caption}><BarRows bars={bars} about={barAbout(bars, block.about)} /></ChartFigure>;
    }
    case "sets": {
      const { title, y } = results.bars[block.of[0].bars];
      return (
        <ChartFigure n={n} title={title} caption={caption}>
          {y.label !== title && <p className="mb-3 text-sm text-fg-muted">{headed(y.label, y.unit)}</p>}
          <div className="max-w-3xl divide-y divide-border border-y border-border">
            {block.of.map(({ bars, name }) => <div key={bars} className="py-4"><BarRows of={<Rich text={name} facts={results.facts} />} bars={results.bars[bars]} about={barAbout(results.bars[bars], block.about)} /></div>)}
          </div>
        </ChartFigure>
      );
    }
  }
}

/** Text down one column with the notes beside it. Where there is no room beside it, a note stands under the text it belongs to. */
function SaidBlocks({ cells, rows, rich }: { cells: readonly Cell[]; rows: number; rich: (text: Text) => React.ReactNode }) {
  const withNotes = cells.some((cell) => "notes" in cell);
  return (
    <div className={cn("mt-4", withNotes && "lg:grid lg:grid-cols-[var(--measure)_minmax(0,20rem)] lg:justify-between lg:gap-x-14")} style={{ gridTemplateRows: `${"auto ".repeat(rows)}1fr` }}>
      {cells.map((cell, i) => ("notes" in cell ? (
        <div key={i} style={{ gridRow: `${cell.row} / ${cell.end}` }} className={cn("max-w-[var(--measure)] space-y-5 max-lg:my-7 lg:col-start-2", i > 0 && "lg:mt-7", cell.row === 1 && "lg:mt-1.5")}>
          {cell.notes.map(({ title, text }) => <SideNote key={title} title={title}>{rich(text)}</SideNote>)}
        </div>
      ) : (
        <div key={i} style={{ gridRow: cell.row }} className={cn("reading lg:col-start-1", i > 0 && "mt-5", cell.row === 1 && "lg:mt-0")}><SaidBlock block={cell.block} rich={rich} /></div>
      )))}
    </div>
  );
}

function SaidBlock({ block, rich }: { block: Exclude<Said, { type: "note" }>; rich: (text: Text) => React.ReactNode }) {
  if (block.type === "p") return <p>{rich(block.text)}</p>;
  if (block.type === "try") return <TryIt href={block.href} label={block.label}>{rich(block.text)}</TryIt>;
  const items = block.items.map((item) => <li key={item} className="ps-1.5">{rich(item)}</li>);
  return block.numbered
    ? <ol className="list-decimal space-y-2.5 ps-6 marker:font-display marker:text-accent-text">{items}</ol>
    : <ul className="list-disc space-y-2.5 ps-6 marker:text-fg-muted">{items}</ul>;
}
