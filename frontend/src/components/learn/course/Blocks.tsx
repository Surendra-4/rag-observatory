import * as React from "react";
import { SUM, cellsOf, type Block, type Way } from "@/lib/learn/course";
import { cn } from "@/lib/utils/cn";
import { together } from "@/lib/utils/format";
import { exampleOf } from "./exampleOf";
import type { Told } from "./lay";
import { Say } from "./Say";

type Of<Type extends Block["type"]> = Extract<Block, { type: Type }>;

/** One block of the text column. */
export function ToldBlock({ block }: { block: Told }) {
  switch (block.type) {
    case "p": return <p><Say text={block.text} /></p>;
    case "list": return <Items {...block} />;
    case "ways": return <Ways {...block} />;
    case "table": return block.of === "words" ? <Compared {...block} /> : <Numbers {...block} />;
    case "example": return <Example {...block} />;
    case "sum": return <Sum {...block} />;
  }
}

function Items({ items, numbered }: Of<"list">) {
  const all = items.map((item) => <li key={item} className="ps-1.5"><Say text={item} /></li>);
  return numbered
    ? <ol className="list-decimal space-y-2.5 ps-6 marker:font-display marker:text-accent-text">{all}</ol>
    : <ul className="list-disc space-y-2.5 ps-6 marker:text-fg-muted">{all}</ul>;
}

/** Several ways to do one thing, between fine rules: the plain name, the usual term beside it, what it does and what it takes. */
function Ways({ ways, numbered }: Of<"ways">) {
  const one = ({ name, term, text, costs }: Way) => (
    <>
      <p className="flex flex-wrap items-baseline gap-x-2.5"><strong className="font-semibold">{name}</strong>{term && <span className="text-[0.9375rem] text-fg-muted">{term}</span>}</p>
      <p className="mt-1"><Say text={text} /></p>
      {costs && <p className="mt-1.5 text-[0.9375rem] leading-relaxed text-fg-muted"><span className="font-semibold">Costs:</span> <Say text={costs} /></p>}
    </>
  );
  const List = numbered ? "ol" : "ul";
  return (
    <List className="divide-y divide-border border-b border-t border-b-border border-t-accent">
      {ways.map((way, i) => (
        <li key={way.name} className={cn("py-4", numbered && "grid grid-cols-[2.25rem_minmax(0,1fr)]")}>
          {numbered ? <><span aria-hidden="true" className="numeral lining-nums leading-7">{i + 1}</span><div>{one(way)}</div></> : one(way)}
        </li>
      ))}
    </List>
  );
}

/** A small table of numbers, set like one in a book. Its name stands above it and what to see in it below. */
function Numbers({ title, head, rows, caption }: Of<"table">) {
  const cell = "py-2.5 align-baseline first:pe-4 [&:not(:first-child)]:ps-3 [&:not(:first-child)]:text-end";
  const named = React.useId(); // the table is named by what stands over it, as the figure around it is
  return (
    <figure className="my-2">
      <figcaption id={named} className="mb-3 font-semibold leading-snug">{title}</figcaption>
      <table aria-labelledby={named} className="w-full border-b border-t border-b-border border-t-accent text-start text-base leading-snug tabular-nums max-[22.9375rem]:text-sm">
        <thead className="text-sm text-fg-muted">
          <tr>{head.map((name) => <th key={name} scope="col" className={cn(cell, "text-start align-bottom font-semibold")}>{name}</th>)}</tr>
        </thead>
        <tbody>
          {cellsOf(rows).map(([name, ...cells]) => (
            <tr key={name} className="border-t border-border">
              <th scope="row" className={cn(cell, "text-start font-medium")}>{name}</th>
              {cells.map((text, i) => <td key={i} className={cell}>{together(text)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      {caption && <p className="mt-3 font-display text-[1.0625rem] italic leading-normal text-fg-muted [&_em]:not-italic"><Say text={caption} /></p>}
    </figure>
  );
}

/** Things beside each other in words. On a phone each row stands by itself, and every cell says what it is about. */
export function Compared({ title, head, rows, caption }: Of<"table">) {
  const cell = "py-3 pe-5 align-top last:pe-0 max-sm:block max-sm:py-0 max-sm:pe-0";
  const named = React.useId();
  return (
    <figure className="my-2">
      <figcaption id={named} className="mb-3 font-semibold leading-snug">{title}</figcaption>
      <table aria-labelledby={named} className="w-full border-b border-t border-b-border border-t-accent text-start text-[0.9375rem] leading-normal max-sm:block">
        <thead className="text-sm text-fg-muted max-sm:sr-only">
          <tr>{head.map((name) => <th key={name} scope="col" className={cn(cell, "text-start align-bottom font-semibold")}>{name}</th>)}</tr>
        </thead>
        {/* A link in a cell answers over 24px; padding of a line's own does not move anything. */}
        <tbody className="max-sm:block [&_a]:py-1">
          {rows.map(([name, ...cells]) => (
            <tr key={name} className="border-t border-border max-sm:block max-sm:space-y-1.5 max-sm:py-3.5">
              <th scope="row" className={cn(cell, "text-start font-semibold")}><Say text={name} /></th>
              {cells.map((text, i) => <td key={i} data-of={head[i + 1]} className={cn(cell, "max-sm:before:me-1.5 max-sm:before:text-fg-muted max-sm:before:content-[attr(data-of)_':']")}><Say text={text} /></td>)}
            </tr>
          ))}
        </tbody>
      </table>
      {caption && <p className="mt-3 font-display text-[1.0625rem] italic leading-normal text-fg-muted [&_em]:not-italic"><Say text={caption} /></p>}
    </figure>
  );
}

function Example(block: Of<"example">) {
  const { question, quote, file, answer, n } = exampleOf(block);
  return (
    <figure className="my-2 border-y border-border py-5">
      <p className="font-display text-[1.25rem] italic leading-snug">{question}</p>
      <div className="mt-3.5 grid grid-cols-[1.75rem_minmax(0,1fr)]">
        <span aria-hidden="true" className="numeral lining-nums leading-7">{n}</span>
        <div>
          <cite className="font-display text-[1.0625rem] italic">{file}</cite>
          <blockquote className="mt-0.5 leading-relaxed">“<span className="marked">{quote}</span>”</blockquote>
        </div>
      </div>
      <p className="mt-3.5"><span className="font-semibold">Answer:</span> {answer}</p>
      <figcaption className="mt-3 text-[0.9375rem] leading-relaxed text-fg-muted"><Say text={block.text} /></figcaption>
    </figure>
  );
}

/** The three lines that close a section. */
function Sum(sum: Of<"sum">) {
  return (
    <dl className="mt-3 border-b border-t border-b-border border-t-accent text-base leading-relaxed">
      {(Object.keys(SUM) as (keyof typeof SUM)[]).map((key) => (
        <div key={key} className="border-t border-border py-3 first:border-t-0 sm:grid sm:grid-cols-[9.5rem_minmax(0,1fr)] sm:gap-x-4">
          <dt className="font-semibold">{SUM[key]}</dt>
          <dd><Say text={sum[key]} /></dd>
        </div>
      ))}
    </dl>
  );
}

