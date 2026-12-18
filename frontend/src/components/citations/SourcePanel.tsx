"use client";

import * as React from "react";
import type { RetrievalResult } from "@/lib/api";
import { FileCover, fileKind, fileTitle } from "@/components/files/FileCover";
import { closestSentence, excerpt, foundBy, readable } from "@/lib/utils/evidence";

/**
 * Where the answer came from, as cards. Only passages with a marked sentence show
 * at first (or the best one, when nothing is marked); the rest are one press away.
 */
export function SourcePanel({ sources, reference, showAll, note }: {
  sources: RetrievalResult[];
  /** Marks the sentence closest to this text in every passage. */
  reference?: string;
  /** For a plain search, where every passage is the point. */
  showAll?: boolean;
  /** Shown with the rest of the detail. */
  note?: React.ReactNode;
}) {
  const [more, setMore] = React.useState(false);
  const marked = sources.filter((s) => reference && closestSentence(readable(s).text, reference));
  const first = showAll ? sources : marked.length ? marked : sources.slice(0, 1);
  const rest = sources.filter((s) => !first.includes(s));
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        {[...first, ...(more ? rest : [])].map((source, i) => <Source key={source.chunk_id ?? i} source={source} reference={reference} />)}
      </div>
      {rest.length > 0 && !more && (
        <button type="button" onClick={() => setMore(true)} className="chip">Show {rest.length} other {rest.length === 1 ? "passage" : "passages"}</button>
      )}
      {more && note && <p className="text-sm text-fg-muted">{note}</p>}
    </div>
  );
}

function Source({ source, reference }: { source: RetrievalResult; reference?: string }) {
  const [whole, setWhole] = React.useState(false);
  const { text, before, after } = readable(source);
  const found = reference ? closestSentence(text, reference) : null;
  const short = excerpt(text, found);
  const view = whole ? { before: found?.before ?? text, after: found?.after ?? "", cutBefore: before, cutAfter: after } : short;
  return (
    <article className="rise overflow-hidden rounded-card border border-border bg-surface">
      <FileCover name={source.document_name} wide marked={!!found} />
      <div className="p-5">
        <h3 className="font-bold"><bdi dir="auto" className="break-words">{fileTitle(source.document_name)}</bdi></h3>
        <p className="text-sm text-fg-muted">
          {fileKind(source.document_name).label}{source.page_number != null && <> · <span>page {source.page_number}</span></>}
        </p>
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
