"use client";

import * as React from "react";
import type { RetrievalResult } from "@/lib/api";
import { FileCover, fileKind, fileTitle } from "@/components/files/FileCover";
import { cn } from "@/lib/utils/cn";
import { closestSentence, excerpt, foundBy, isGone, readable } from "@/lib/utils/evidence";

/** Which passage to bring into view. `at` changes on every press, so the same one can be shown twice. */
export interface PassageFocus {
  passage: number;
  at: number;
}

/**
 * Where the answer came from, as numbered cards: the answer's "[2]" is card 2.
 * The passages it cites, and any with a marked sentence, show at first (or the
 * best one, when there are neither); the rest are one press away.
 */
export function SourcePanel({ sources, reference, cited, showAll, note, focus }: {
  sources: RetrievalResult[];
  /** Marks the sentence closest to this text in every passage. */
  reference?: string;
  /** Numbers of the passages the answer cites: those are shown from the start. */
  cited?: number[];
  /** For a plain search, where every passage is the point. */
  showAll?: boolean;
  /** Shown with the rest of the detail. */
  note?: React.ReactNode;
  /** A passage cited in the answer that the reader asked to see. */
  focus?: PassageFocus | null;
}) {
  const [more, setMore] = React.useState(false);
  const [lit, setLit] = React.useState<number | null>(null);
  const numbered = sources.map((source, i) => ({ source, n: i + 1 }));
  const telling = numbered.filter(({ source, n }) => cited?.includes(n) || (reference && closestSentence(readable(source).text, reference)));
  const first = showAll ? numbered : telling.length ? telling : numbered.slice(0, 1);
  const rest = numbered.filter((entry) => !first.includes(entry));

  // A cited passage may be among the ones not shown yet: show them, then go to it.
  React.useEffect(() => {
    if (!focus) return;
    setMore(true);
    setLit(focus.passage);
    const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(`passage-${focus.passage}`)?.scrollIntoView?.({ behavior: calm ? "auto" : "smooth", block: "center" });
    });
    const timer = window.setTimeout(() => setLit(null), 2200);
    return () => { window.cancelAnimationFrame(frame); window.clearTimeout(timer); };
  }, [focus]);

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        {[...first, ...(more ? rest : [])].map(({ source, n }) => isGone(source)
          ? <Gone key={source.chunk_id ?? n} n={n} lit={lit === n} />
          : <Source key={source.chunk_id ?? n} source={source} n={n} reference={reference} lit={lit === n} />)}
      </div>
      {rest.length > 0 && !more && (
        <button type="button" onClick={() => setMore(true)} className="chip">Show {rest.length} other {rest.length === 1 ? "passage" : "passages"}</button>
      )}
      {more && note && <p className="text-sm text-fg-muted">{note}</p>}
    </div>
  );
}

const card = (lit?: boolean) => cn("rise overflow-hidden rounded-card border border-border bg-surface transition-shadow duration-300", lit && "ring-2 ring-accent ring-offset-2 ring-offset-bg");

function PassageNumber({ n }: { n: number }) {
  return (
    <span title={`Passage ${n}`} className="mt-px grid h-6 min-w-6 shrink-0 place-items-center rounded-full bg-accent-soft px-1.5 text-[0.8125rem] font-bold leading-none text-accent-text">
      <span className="sr-only">Passage </span>{n}
    </span>
  );
}

function Gone({ n, lit }: { n: number; lit?: boolean }) {
  return (
    <article id={`passage-${n}`} className={cn(card(lit), "flex items-start gap-2.5 self-start p-5")}>
      <PassageNumber n={n} />
      <p className="text-fg-muted">This passage is no longer in your files.</p>
    </article>
  );
}

function Source({ source, n, reference, lit }: { source: RetrievalResult; n: number; reference?: string; lit?: boolean }) {
  const [whole, setWhole] = React.useState(false);
  const { text, before, after } = readable(source);
  const found = reference ? closestSentence(text, reference) : null;
  const short = excerpt(text, found);
  const view = whole ? { before: found?.before ?? text, after: found?.after ?? "", cutBefore: before, cutAfter: after } : short;
  return (
    <article id={`passage-${n}`} className={card(lit)}>
      <FileCover name={source.document_name} wide marked={!!found} />
      <div className="p-5">
        <div className="flex items-start gap-2.5">
          <PassageNumber n={n} />
          <div className="min-w-0">
            <h3 className="font-bold"><bdi dir="auto" className="break-words">{fileTitle(source.document_name)}</bdi></h3>
            <p className="text-sm text-fg-muted">
              {fileKind(source.document_name).label}{source.page_number != null && <> · <span>page {source.page_number}</span></>}
            </p>
          </div>
        </div>
        <p dir="auto" className="mt-3 whitespace-pre-wrap break-words leading-relaxed">
          {view.cutBefore && "… "}{view.before}{found && <mark className="marked">{found.marked}</mark>}{view.after}{view.cutAfter && " …"}
        </p>
        <button type="button" aria-expanded={whole} onClick={() => setWhole(!whole)} className="mt-3 rounded text-sm font-semibold underline underline-offset-4">
          {whole ? "Show less" : short.cutBefore || short.cutAfter ? "Show more" : "Details"}
        </button>
        {whole && (
          <div className="mt-2 text-sm text-fg-muted">
            <p>{foundBy(source)}.</p>
            <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
              <li>RRF {source.hybrid_score.toFixed(4)}</li>
              {source.vector_rank != null && <li>vec #{source.vector_rank}</li>}
              {source.bm25_rank != null && <li>bm25 #{source.bm25_rank}</li>}
              {source.rerank_score != null && <li>rerank {source.rerank_score.toFixed(2)}</li>}
              {source.chunk_id && <li className="break-all font-mono">{source.chunk_id}</li>}
            </ul>
          </div>
        )}
      </div>
    </article>
  );
}
