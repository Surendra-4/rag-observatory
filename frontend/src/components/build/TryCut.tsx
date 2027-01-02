"use client";

import * as React from "react";
import { between } from "@/components/files/cuts";
import { fileTitle } from "@/components/files/kinds";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Field } from "@/components/ui/Input";
import { Note } from "@/components/ui/Note";
import { Select } from "@/components/ui/Select";
import type { DocumentSummary } from "@/lib/api";
import type { TriedCut } from "@/lib/api/pipelines";
import { stretchesOf } from "@/lib/pipelines/cuts";
import { samePassages } from "@/lib/pipelines/pipeline";
import { room, stillHolds } from "@/lib/pipelines/room";
import { cn } from "@/lib/utils/cn";
import { formatNumber, plural } from "@/lib/utils/format";
import { useFiles } from "./useFiles";
import { useRoom, useWork } from "./useRoom";

/** A file of the person's own, cut as the pipeline says now. It is sent when they press, and nothing is stored. */
export function TryCut() {
  const { files, instead } = useFiles();
  const { doc: chosen, cut } = useRoom();
  const { draft } = useWork();
  const id = React.useId();
  if (instead) return instead;
  const doc = files.find((file) => file.doc_id === chosen) ?? files[0];
  const holds = cut !== null && cut.with.doc === doc.doc_id && stillHolds(cut.with, draft);
  return (
    <div className="space-y-5">
      <form className="flex max-w-[44rem] flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); void room.tryCut(doc.doc_id); }}>
        <Field label="A file" htmlFor={id} className="min-w-0 flex-1 basis-60">
          <Select id={id} value={doc.doc_id} onChange={(e) => room.chooseDoc(e.target.value)} options={files.map((file) => ({ value: file.doc_id, label: fileTitle(file.document_name) }))} />
        </Field>
        <Button type="submit" variant="secondary" loading={cut?.going}>Show the cuts</Button>
      </form>
      {cut?.error && <ErrorBox title="The cut could not be tried" error={cut.error} onRetry={() => void room.tryCut(cut.with.doc)} className="max-w-[44rem]" />}
      {cut?.answer && !holds && !cut.going && <Note className="max-w-[44rem]">This was cut before your last change. Press “Show the cuts” to see it as it is now.</Note>}
      {cut?.answer && <div className={cn("transition-opacity", !holds && "opacity-80")}><Drawing cut={cut.answer} file={files.find((file) => file.doc_id === cut.with.doc)} /></div>}
    </div>
  );
}

/** So many passages are drawn before "Show more", and so many more with each press. */
const FIRST = 4;
const MORE = 12;

const SHARED = "rounded-[0.25em] bg-fg/[0.12] box-decoration-clone py-[0.1em] text-fg";
const LINE = "max-w-[58ch]";

/** The text with a number at every cut, as a file's own page draws it. */
const Drawing = React.memo(function Drawing({ cut: { count, passages, larges, text, beginning }, file }: { cut: TriedCut; file: DocumentSummary | undefined }) {
  const [shown, setShown] = React.useState(FIRST);
  const stretches = React.useMemo(() => stretchesOf(passages), [passages]);
  const { draft, site } = useWork();
  if (!passages.length) return <p>There is no text in this file to cut.</p>;
  const lengths = passages.map(({ chars }) => chars);
  const drawn = stretches.slice(0, shown);
  const repeats = drawn.some(({ shared }) => shared);
  return (
    <div className="max-w-[calc(50ch+2.625rem)]">
      <p>
        <span className="font-display text-2xl">{plural(count, "passage")}</span>{" "}
        <span className="text-fg-muted">of {between(Math.min(...lengths), Math.max(...lengths))}</span>
      </p>
      {beginning !== null && <p className={cn("mt-1 text-sm", LINE)}>This is a long file, so only its first {plural(beginning, "character")} were cut here. All of it is cut when the passages are made.</p>}
      {file && beginning === null && !samePassages(draft, site) && <p className={cn("mt-1 text-sm text-fg-muted", LINE)}>As the site cuts it, this file has {formatNumber(file.chunk_count)}.</p>}
      {text === "put_together" && <p className={cn("mt-1 text-sm", LINE)}>This file was added before the site kept its text, so headings may be missed. Add it again to fix that.</p>}
      <p className={cn("mt-1 text-sm text-fg-muted", LINE)}>
        Each number marks a cut.
        {repeats && <> <span className={SHARED}>Shaded text</span> is in two passages, at the end of one and at the start of the next.</>}
      </p>
      <div role="group" aria-label="The text with its cuts" tabIndex={-1} className="mt-3 border-y border-border py-4">
        {inBlocks(drawn).map((block) => {
          const { passage: first } = block[0];
          const large = first.large === null ? undefined : larges.find(({ index }) => index === first.large) ?? larges[first.large];
          return (
            <div key={first.index} className="[&:not(:first-child)]:mt-4 [&:not(:first-child)]:border-t [&:not(:first-child)]:border-border [&:not(:first-child)]:pt-4">
              <Where headings={first.headings} page={first.page} large={large && `The larger piece, ${plural(large.chars, "character")}`} />
              <p dir="auto" className="whitespace-pre-wrap break-words leading-7">
                {block.map(({ passage: { index }, own, shared }) => (
                  <React.Fragment key={index}>
                    <span className="me-1.5 inline-block rounded-[0.3125rem] bg-ink px-1.5 text-[0.8125rem] font-semibold leading-5 text-ink-fg"><span dir="ltr" className="sr-only">Passage </span>{formatNumber(index + 1)}</span>
                    {own}
                    {shared && <> <span className={SHARED}><span dir="ltr" className="sr-only"> In the next one too: </span>{shared}</span></>}
                    {" "}
                  </React.Fragment>
                ))}
              </p>
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
        <p className="tabular-nums">{drawn.length < count ? `The first ${formatNumber(drawn.length)} of` : "All"} {plural(count, "passage")} {drawn.length === 1 ? "is" : "are"} shown.</p>
        {shown < passages.length && <Button size="sm" variant="secondary" onClick={() => setShown(shown + MORE)}>Show more</Button>}
      </div>
    </div>
  );
});

type Stretches = ReturnType<typeof stretchesOf>;

/** The passages that go on from one another, without a new page, heading or larger piece between them. */
function inBlocks(stretches: Stretches): Stretches[] {
  const blocks: Stretches[] = [];
  for (const stretch of stretches) {
    if (stretch.apart || !blocks.length) blocks.push([stretch]);
    else blocks.at(-1)!.push(stretch);
  }
  return blocks;
}

/** What the passages of a block stand under. */
function Where({ headings, page, large }: { headings: string[]; page: number | null; large?: string }) {
  const said = [page !== null && `Page ${formatNumber(page)}`, large].filter(Boolean).join(" · ");
  if (!headings.length && !said) return null;
  return (
    <p className="mb-1 text-sm text-fg-muted">
      {headings.length > 0 && <bdi dir="auto" className="font-semibold">{headings.join(" › ")}</bdi>}{headings.length > 0 && said && " · "}{said}
    </p>
  );
}
