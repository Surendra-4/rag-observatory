"use client";

import * as React from "react";
import { fileTitle } from "@/components/files/kinds";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import type { CopiedPassage } from "@/lib/api/pipelines";
import { room } from "@/lib/pipelines/room";
import { formatNumber, formatShare, plural } from "@/lib/utils/format";
import { useFiles } from "./useFiles";
import { useRoom, useWork } from "./useRoom";

/** What is looked for while the pipeline names no share of its own. */
const ALIKE = 90;
const FIRST = 3;

/** Passages of the person's files that say the same, or nearly: what there is to leave out. */
export function FindCopies() {
  const { instead } = useFiles();
  const { copies } = useRoom();
  const { draft } = useWork();
  const [all, setAll] = React.useState(false);
  if (instead) return null; // the question under it says why
  const alike = draft.copies.near ?? ALIKE;
  const { answer, error, going } = copies ?? {};
  const pairs = answer?.pairs ?? [];
  const inAll = pairs.length + (answer?.left_out ?? 0);
  return (
    <div className="max-w-[44rem] space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button variant="secondary" loading={going} onClick={() => void room.findCopies(alike)}>Look for copies in my files</Button>
        <p className="text-[0.9375rem] text-fg-muted">Passages that are at least {alike}% alike.</p>
      </div>
      {error && <ErrorBox title="Your files could not be looked through" error={error} onRetry={() => void room.findCopies(alike)} />}
      {answer && (
        <p>{pairs.length ? <><span className="font-display text-2xl">{plural(inAll, "pair")}</span> <span className="text-fg-muted">at least {copies!.with}% alike{inAll > pairs.length && `. The ${formatNumber(pairs.length)} most alike are listed.`}</span></> : `No two passages are ${copies!.with}% alike or more.`}</p>
      )}
      {pairs.length > 0 && (
        <ol className="divide-y divide-border border-y border-border">
          {pairs.slice(0, all ? undefined : FIRST).map((pair, i) => (
            <li key={`${pair[0].chunk_id} ${pair[1].chunk_id}`} className="py-3">
              <p className="text-sm font-semibold">{formatShare(answer!.alike[i])} alike</p>
              <div className="mt-1.5 grid gap-x-6 gap-y-3 sm:grid-cols-2">{pair.map((one, side) => <One key={side} passage={one} />)}</div>
            </li>
          ))}
        </ol>
      )}
      {pairs.length > FIRST && <Button size="sm" variant="secondary" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${pairs.length}`}</Button>}
    </div>
  );
}

function One({ passage: { document_name, text } }: { passage: CopiedPassage }) {
  return (
    <div className="min-w-0">
      <cite className="break-words font-display text-base italic">{fileTitle(document_name)}</cite>
      <p dir="auto" className="mt-0.5 line-clamp-4 break-words text-[0.9375rem] leading-relaxed text-fg-muted">{text}</p>
    </div>
  );
}
