"use client";

import * as React from "react";
import type { RetrievalResult } from "@/lib/api";
import { fileKind } from "@/components/files/kinds";
import { FileName } from "@/components/files/FileName";
import { Reference, References } from "@/components/ui/Reference";
import { cn } from "@/lib/utils/cn";
import { excerpt, foundBy, isGone, ofItsOwnSet, onlyBeginning, withMark } from "@/lib/utils/evidence";
import { intoView } from "./intoView";

/** Which passage to bring into view. `at` changes on every press, so the same one can be shown twice. */
export interface PassageFocus {
  passage: number;
  at: number;
}

/**
 * Where the answer came from, set like references: the answer's "[2]" is number 2, with its file and the passage.
 *
 * What an answer cites is its source, and nothing else is. So with any `cited`, those show at first, and only they get a
 * mark. Without, wording has to do: the passages with a marked sentence show at first, or the best one when there is
 * none. The rest are one press away, and never marked.
 */
export function SourcePanel({ sources, reference, cited = [], showAll, focus }: {
  sources: RetrievalResult[];
  /** Marks the sentence closest to this text in each of the first passages. */
  reference?: string;
  /** Numbers of the passages the answer cites. */
  cited?: number[];
  /** For a plain search, where every passage is the point. */
  showAll?: boolean;
  /** A passage that the reader asked to see. */
  focus?: PassageFocus | null;
}) {
  const [more, setMore] = React.useState(false);
  const [lit, setLit] = React.useState<number | null>(null);
  const numbered = sources.map((source, i) => ({ source, n: i + 1 }));
  const telling = numbered.filter(({ source, n }) => (cited.length ? cited.includes(n) : withMark(source, reference).found));
  const first = showAll ? numbered : telling.length ? telling : numbered.slice(0, 1);
  const rest = numbered.filter((entry) => !first.includes(entry));
  const { passage, at } = focus ?? {};
  const tuckedAway = rest.some(({ n }) => n === passage);

  React.useEffect(() => {
    if (passage === undefined) return;
    if (tuckedAway) setMore(true);
    setLit(passage);
    const frame = window.requestAnimationFrame(() => {
      const asked = document.getElementById(`passage-${passage}`);
      intoView(asked, "center");
      // In a sheet (a phone) the panel covers the answer: the keyboard and a screen reader are taken to what was asked for.
      if (asked?.closest("dialog")) asked.focus({ preventScroll: true });
    });
    const timer = window.setTimeout(() => setLit(null), 2200);
    return () => { window.cancelAnimationFrame(frame); window.clearTimeout(timer); };
  }, [passage, at, tuckedAway]);

  const entries = (some: typeof numbered, marks?: string) => some.map(({ source, n }) => (
    <Source key={source.chunk_id ?? n} source={source} n={n} reference={marks} uncited={cited.length > 0 && !cited.includes(n)} lit={lit === n} asked={passage === n} />
  ));
  return (
    <>
      <References className="border-t border-accent pt-3">{entries(first, reference)}</References>
      {more && (
        <>
          {cited.length > 0 && <p className="mt-3 border-t border-border pt-3 text-sm text-fg-muted">The answer does not cite {rest.length === 1 ? "this one" : "these"}.</p>}
          <References label="Other passages" className={cn("mt-3", !cited.length && "border-t border-border pt-3")}>{entries(rest)}</References>
        </>
      )}
      {rest.length > 0 && !more && (
        <button type="button" onClick={() => setMore(true)} className="link relative mt-3 text-sm before:absolute before:-inset-x-3 before:-inset-y-2.5">Show {rest.length} other {rest.length === 1 ? "passage" : "passages"}</button>
      )}
    </>
  );
}

/** The one that was asked for, for as long as the eye needs to find it. */
const FOUND = "rounded-sm bg-accent-soft shadow-[0_0_0_0.5rem_rgb(var(--accent-soft))]";

function Source({ source, n, reference, uncited, lit, asked }: { source: RetrievalResult; n: number; reference?: string; uncited: boolean; lit: boolean; asked: boolean }) {
  const [whole, setWhole] = React.useState(false);
  // "Show more" and "Details" stand under every passage: which passage each is of is said after its name.
  const of = React.useId();
  const own = { n, uncited, asked, id: `passage-${n}`, className: cn("scroll-my-6 [&_p[dir=auto]]:whitespace-pre-line transition-[background-color,box-shadow] duration-300", lit && FOUND) };
  if (isGone(source)) return <Reference {...own} title={ofItsOwnSet(source.chunk_id) ? "A pipeline made this passage, and its words were not kept with the answer. Ask again to see them." : "This passage is no longer in your files."} />;

  const { text, before, found } = withMark(source, reference);
  const short = excerpt(text, found);
  const cut = onlyBeginning(source);
  const view = whole ? { before: found?.before ?? text, after: found?.after ?? "", cutBefore: false, cutAfter: false } : short;
  return (
    <Reference
      {...own} title={<span id={`${of}file`}><FileName name={source.document_name} /></span>}
      place={(
        <span id={`${of}place`}>
          {fileKind(source.document_name)}
          {source.page_number != null && <>, <span>page {source.page_number}</span></>}
          {source.chunk_index != null && <>, <span>passage {source.chunk_index + 1}</span></>}
        </span>
      )}
      // The two ellipses hold on to the word beside them, or one could stand alone on a line.
      before={`${before || view.cutBefore ? "…\u00a0" : ""}${view.before}`} quote={found?.marked} after={`${view.after}${view.cutAfter || cut ? "\u00a0…" : ""}`}
    >
      {source.cut_since && <p className="mb-2 max-w-[60ch] text-sm leading-5 text-fg-muted">This file was added again and is cut differently now. This is what stands at that place today.</p>}
      <button type="button" aria-expanded={whole} aria-describedby={`${of}file ${of}place`} onClick={() => setWhole(!whole)} className="link relative text-sm before:absolute before:-inset-x-3 before:-inset-y-2.5">
        {whole ? "Show less" : short.cutBefore || short.cutAfter ? "Show more" : "Details"}
      </button>
      {whole && (
        <div className="mt-2 text-sm leading-5 text-fg-muted">
          {cut && <p>{cut}</p>}
          <p>{foundBy(source)}.</p>
          <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
            <li>RRF {source.hybrid_score.toFixed(4)}</li>
            {source.vector_rank != null && <li>vec #{source.vector_rank}</li>}
            {source.bm25_rank != null && <li>bm25 #{source.bm25_rank}</li>}
            {source.rerank_score != null && <li>rerank {source.rerank_score.toFixed(2)}</li>}
            {source.chunk_id && <li className="break-all font-mono">{source.chunk_id}</li>}
          </ul>
        </div>
      )}
    </Reference>
  );
}
