"use client";

import * as React from "react";
import { RankShift } from "@/components/charts/RankShift";
import { fileTitle } from "@/components/files/kinds";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Field, Input } from "@/components/ui/Input";
import { Note } from "@/components/ui/Note";
import { Reference, References } from "@/components/ui/Reference";
import { STAGES } from "@/content/pipelines";
import type { RetrievalResult } from "@/lib/api";
import type { Pipeline } from "@/lib/api/pipelines";
import { QUESTION_CHARS } from "@/lib/ask/question";
import { callsOf, chosenIn, same } from "@/lib/pipelines/pipeline";
import { room, type TwoLists } from "@/lib/pipelines/room";
import { cn } from "@/lib/utils/cn";
import { formatNumber, plural } from "@/lib/utils/format";
import { useFiles } from "./useFiles";
import { useRoom } from "./useRoom";

/** One question, searched for as it is now and with the changes, side by side. It is asked when they press. */
export function TryQuestion() {
  const { instead } = useFiles();
  const { question, asked } = useRoom();
  const id = React.useId();
  if (instead) return instead;
  const pair = room.pair()!;
  const changed = !same(pair.now, pair.then);
  const saved = pair.against === "saved";
  const [least, most] = (changed ? [pair.now, pair.then] : [pair.now]).map(callsToTry).reduce(([a, b], [c, d]) => [a + c, b + d]);
  const holds = asked && same(asked.with.now, pair.now) && same(asked.with.then, pair.then) && asked.with.question === question.trim();
  return (
    <div className="space-y-5">
      <form className="flex max-w-[44rem] flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); void room.ask(); }}>
        <Field label="A question about your files" htmlFor={id} className="min-w-0 flex-1 basis-60">
          <Input id={id} dir="auto" value={question} maxLength={QUESTION_CHARS} autoComplete="off" onChange={(e) => room.type(e.target.value)} />
        </Field>
        <Button type="submit" variant="secondary" loading={asked?.going} disabled={!question.trim()}>{changed ? "Compare" : "Search"}</Button>
      </form>
      <div className="max-w-[58ch] space-y-1.5 text-[0.9375rem] text-fg-muted">
        <p>{!changed ? "Nothing on the side of the question differs from what the site does, so there is one list to see." : saved ? "Your changes against the pipeline as you saved it." : "Your pipeline against what the site does."}</p>
        {pair.own && pair.over === "own" && <p>Both lists come from the passages of this pipeline.</p>}
        {!pair.own && <p>Passages cut like this are not made yet, so both lists come from {pair.over === "own" ? "the ones this pipeline has" : "the ones every question searches"}. What you changed on the side of the files does not show here.</p>}
        {most > 0 && <p>This takes {least < most && "up to "}{plural(most, "call")} to the chat model.</p>}
      </div>
      {asked?.error && <ErrorBox title="The question could not be tried" error={asked.error} onRetry={() => void room.ask()} className="max-w-[44rem]" />}
      {asked?.answer && !holds && !asked.going && <Note className="max-w-[44rem]">This was tried before your last change. Press “{changed ? "Compare" : "Search"}” to see it as it is now.</Note>}
      {asked?.answer && <div className={cn("transition-opacity", !holds && "opacity-60")}><Found key={asked.with.question} question={asked.with.question} saved={asked.with.against === "saved"} lists={asked.answer} /></div>}
    </div>
  );
}

/** The calls of one search. It has no question before it, so "Restate a follow-up" never asks for one. */
const callsToTry = (pipeline: Pipeline) => callsOf(STAGES.flatMap((stage) => chosenIn(pipeline, stage)).filter(({ id }) => id !== "question.follow_up"));

/** A passage by its own id, or by where it stands where the server gave none. */
const idOf = ({ chunk_id, doc_id, chunk_index }: RetrievalResult): string => chunk_id ?? `${doc_id}:${chunk_index}`;

const placeOf = ({ page_number: page, chunk_index: index }: RetrievalResult): string =>
  [page != null && `page ${formatNumber(page)}`, index != null && `passage ${formatNumber(index + 1)}`].filter(Boolean).join(", ");

const amountOf = (list: readonly RetrievalResult[]): string => `${plural(list.length, "passage")}, ${plural(list.reduce((n, { text }) => n + [...text].length, 0), "character")}`;

function Found({ question, saved, lists: { now, then, calls } }: { question: string; /** Against the pipeline as it was saved. Otherwise against what the site does. */ saved: boolean; lists: TwoLists }) {
  const [selected, select] = React.useState<string | null>(null);
  const known = new Map([...now, ...(then ?? [])].map((one) => [idOf(one), one]));
  const asked = <p dir="auto" className="font-display text-[1.1875rem] italic leading-snug">{question}</p>;
  const took = calls > 0 && <p className="text-sm text-fg-muted">The chat model was asked {calls === 1 ? "once" : plural(calls, "time")}.</p>;
  if (!known.size) return <div className="space-y-3">{asked}<p>No passage was found.</p>{took}</div>;
  if (!then) {
    return (
      <div className="max-w-[44rem] space-y-3">
        {asked}
        <References label="What was found">
          {now.map((one, i) => <Reference key={idOf(one)} n={i + 1} title={fileTitle(one.document_name)} place={placeOf(one)} after={beginning(one.text)} />)}
        </References>
        {took}
      </div>
    );
  }
  const shown = selected === null ? undefined : known.get(selected);
  return (
    <div className="space-y-4">
      {asked}
      <RankShift
        label={saved ? "What the question finds with your changes, and without" : "What the question finds with your pipeline, and as the site does it"} selected={selected} onSelect={select}
        passages={[...known.values()].map((one) => ({ id: idOf(one), title: fileTitle(one.document_name), detail: placeOf(one) || undefined }))}
        from={[{ ...(saved ? { name: "As you saved it", said: "as you saved it" } : { name: "As the site does it", said: "as the site does it" }), order: now.map(idOf) }]}
        to={{ name: saved ? "With your changes" : "With your pipeline", said: saved ? "with your changes" : "with your pipeline", order: then.map(idOf) }}
      />
      <p className="text-sm text-fg-muted">{saved ? "As you saved it" : "As the site does it"}: {amountOf(now)} sent. {saved ? "With your changes" : "With your pipeline"}: {amountOf(then)}. Press a passage to read it.</p>
      {took}
      {shown && (
        <div className="max-w-[44rem] border-t border-border pt-4">
          <p className="flex flex-wrap items-baseline gap-x-3"><cite className="font-display text-base italic">{fileTitle(shown.document_name)}</cite><span className="text-sm text-fg-muted">{placeOf(shown)}</span></p>
          <p dir="auto" className="mt-1.5 max-w-[68ch] whitespace-pre-wrap break-words text-[0.9375rem] leading-relaxed">{then.find((one) => idOf(one) === selected)?.text ?? shown.text}</p>
        </div>
      )}
    </div>
  );
}

function beginning(text: string): string {
  const letters = [...text.replace(/\s+/g, " ").trim()];
  return letters.length <= 220 ? letters.join("") : `${letters.slice(0, 220).join("").replace(/\s\S*$/, "")} …`;
}
