"use client";

import * as React from "react";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Field, Textarea } from "@/components/ui/Input";
import { Waiting } from "@/components/ui/Section";
import { Slider } from "@/components/ui/Slider";
import { TermPill } from "@/components/ui/Term";
import { CUT_LIMITS, maxOverlap, type ChunkPreview, type CutSizes, type DocumentInNumbers } from "@/lib/api/study";
import { useChunkPreview } from "@/lib/hooks/useChunkPreview";
import { termOf } from "@/lib/learn/terms";
import { cn } from "@/lib/utils/cn";
import { formatNumber, plural } from "@/lib/utils/format";
import { between, stretchesOf, whyOther, type Beginning } from "./cuts";
import { HowMany } from "./HowMany";
import { forReading } from "./lineBreaks";
import { LINE } from "./Sides";

const characters = (n: number) => plural(n, "character");

/** The largest of these steps that can reach `n`, so that a slider can always go back to what the server uses. */
const stepTo = (n: number, steps: readonly number[]) => steps.find((step) => n % step === 0) ?? 1;

/** Other sizes on the same text, to see what they would do. Nothing stored changes. */
export function AnotherCut({ doc, beginning: start, loading: coming, problem, onRetry }: {
  doc: DocumentInNumbers;
  /** The beginning of this file's text; empty until its passages are in. */
  beginning: Beginning;
  loading: boolean;
  /** Why the passages did not come. */
  problem: Error | null;
  onRetry: () => void;
}) {
  const textId = React.useId();
  /** What the server uses now. */
  const sizes: CutSizes = doc.cut;
  const beginning = start.text;
  const [chunkSize, setChunkSize] = React.useState(sizes.chunk_size);
  /** As it was asked for: a small passage size holds it back only while it lasts. */
  const [askedOverlap, setAskedOverlap] = React.useState(sizes.overlap);
  /** Null while it is still the text of the file. */
  const [typed, setTyped] = React.useState<string | null>(null);
  const text = typed ?? beginning;
  const tooLong = text.length > CUT_LIMITS.chars;
  const most = maxOverlap(chunkSize);
  const overlap = Math.min(askedOverlap, most);
  const { preview, loading, error, retry } = useChunkPreview({ text: tooLong ? "" : text, chunkSize, overlap });
  const nothing = !text && !beginning;

  return (
    // Beside the sliders on a wide screen, and right under them on a phone: what they change.
    <div className="grid gap-x-12 gap-y-6 lg:grid-cols-2 lg:grid-rows-[auto_1fr]">
      <div className="min-w-0 space-y-4">
        <p className={LINE}>This is a trial. The stored file does not change, and nothing you write here is kept.</p>
        <Slider
          label="Passage size" aside={<TermPill {...termOf("chunk-size")} />}
          value={chunkSize} min={CUT_LIMITS.minSize} max={CUT_LIMITS.maxSize} step={stepTo(sizes.chunk_size, [50, 10])}
          onChange={setChunkSize} suggested={sizes.chunk_size} format={characters}
        />
        <Slider
          label="Overlap" aside={<TermPill {...termOf("overlap")} />}
          value={overlap} min={0} max={most} step={stepTo(sizes.overlap, [5])}
          onChange={setAskedOverlap} suggested={Math.min(sizes.overlap, most)} format={characters}
        />
      </div>
      <div className="min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1">
        {nothing && problem ? <ErrorBox title="The beginning of this file could not be loaded" error={problem} onRetry={onRetry} />
          : nothing && coming ? <Waiting label="Loading the beginning of this file" />
          : error ? <ErrorBox title="This cut could not be tried" error={error} onRetry={retry} />
          : preview ? <div aria-busy={loading} className={cn("transition-opacity", loading && "opacity-60")}><CutText text={text} format={doc.format} preview={preview} why={typed === null ? whyOther(doc, start, preview) : null} /></div>
          : loading ? <Waiting label="Cutting the text" />
          : !tooLong && <p className="text-fg-muted">Write or paste a text to see how it would be cut.</p>}
      </div>
      <Field
        label="Text to cut" htmlFor={textId} className="min-w-0"
        aside={typed !== null && beginning && <button type="button" onClick={() => setTyped(null)} className="link relative text-sm before:absolute before:-inset-x-2 before:-inset-y-3">Use this file again</button>}
        hint={typed === null && beginning ? "The beginning of this file. Change it, or paste another text." : undefined}
        error={tooLong && `This text has ${characters(text.length)}. The most that can be tried is ${formatNumber(CUT_LIMITS.chars)}.`}
      >
        <Textarea id={textId} rows={7} dir="auto" value={text} onChange={(e) => setTyped(e.target.value)} />
      </Field>
    </div>
  );
}

/** Passages are drawn until there is this much text, and at least two, or there would be no cut to see. */
const ENOUGH = 800;

const SHARED = "rounded-[0.25em] bg-fg/[0.12] box-decoration-clone py-[0.1em] text-fg";

/** The text with a number at every cut, as it reads best. How it was sent, line for line, is in the box beside it. */
const CutText = React.memo(function CutText({ text, format, preview: { passages, count, overlap }, why }: {
  text: string;
  /** What the file is, for the line breaks in its text. */
  format: string | null;
  preview: ChunkPreview;
  /** Said of the numbers, where they are not those of the stored passages above. */
  why: string | null;
}) {
  const part = React.useRef<HTMLDivElement>(null);
  const [all, setAll] = React.useState(false);
  const stretches = React.useMemo(() => stretchesOf(forReading(text, format, 0)[1], passages, overlap), [text, format, passages, overlap]);
  const lengths = passages.map((p) => p.chars);
  let first = 0;
  for (let drawn = 0; first < stretches.length && (first < 2 || drawn < ENOUGH); first++) drawn += stretches[first].own.length + stretches[first].shared.length;
  // One more needs no button.
  const some = count > first + 1;
  const shown = some && !all ? stretches.slice(0, first) : stretches;
  return (
    <div ref={part} className="max-w-[calc(50ch+2.625rem)]">
      <p role="status">
        <span className="font-display text-2xl">{plural(count, "passage")}</span>{" "}
        <span className="text-fg-muted">of {between(Math.min(...lengths), Math.max(...lengths))}</span>
      </p>
      {why && <p className={cn("mt-1 text-sm", LINE)}>{why}</p>}
      <p className={cn("mt-1 text-sm text-fg-muted", LINE)}>
        Each number marks a cut.
        {overlap > 0 && count > 1 && <> <span className={SHARED}>Shaded text</span> is in two passages, at the end of one and at the start of the next.</>}
      </p>
      <div role="group" aria-label="The text with its cuts" className="mt-3 border-y border-border py-4">
        <p dir="auto" className="whitespace-pre-wrap break-words leading-7">
          {shown.map(({ gap, own, shared }, i) => (
            <React.Fragment key={i}>
              {gap}
              <span className="me-1.5 inline-block rounded-[0.3125rem] bg-ink px-1.5 text-[0.8125rem] font-semibold leading-5 text-ink-fg"><span dir="ltr" className="sr-only">Passage </span>{formatNumber(i + 1)}</span>
              {own}
              {shared && <span className={SHARED}><span dir="ltr" className="sr-only"> In the next one too: </span>{shared}</span>}
            </React.Fragment>
          ))}
        </p>
      </div>
      {some && <HowMany shown={shown.length} total={count} all={all} onAll={setAll} part={part} />}
    </div>
  );
});
