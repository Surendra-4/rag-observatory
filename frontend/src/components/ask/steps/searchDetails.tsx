"use client";

import * as React from "react";
import { RankShift } from "@/components/charts/RankShift";
import type { Ranking } from "@/components/charts/shifts";
import { intoView } from "@/components/citations/intoView";
import { Button } from "@/components/ui/Button";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { ArrowUpIcon } from "@/components/ui/icons";
import { Select } from "@/components/ui/Select";
import { TermPill } from "@/components/ui/Term";
import { StepPart } from "@/components/ui/Thread";
import type { QuestionStep, RankedList, RestatedStep } from "@/lib/api/steps";
import { termOf } from "@/lib/learn/terms";
import { formatScore, formatTime, plural } from "@/lib/utils/format";
import { nameOf } from "./making";
import { PassageList, PassageText, type Listed, type Shown } from "./passages";
import { InnerStep, Known } from "./words";

const time = (ms: number | null | undefined) => (ms == null ? null : formatTime(ms));

// ---- The question ------------------------------------------------------- //

/** Why the previous question was put in front, when the chat model was asked for something better. */
const FELL_BACK: Record<NonNullable<RestatedStep["problem"]>, string> = {
  model_failed: "The chat model failed, so your previous question was put in front of this one.",
  no_usable_question: "What the chat model wrote could not be used, so your previous question was put in front of this one.",
};

export function QuestionDetail({ question: { asked, searched, restated, reworded } }: { question: QuestionStep }) {
  const wrote = (step: { model: string | null; latency_ms?: number | null }) => <>Written by {step.model ?? "the chat model"}.{step.latency_ms != null && ` It took ${time(step.latency_ms)}.`}</>;
  return (
    <>
      <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-[7rem_minmax(0,1fr)] sm:gap-y-2">
        {[["You asked", asked], ...(searched === asked ? [] : [["Searched for", searched]])].map(([name, text]) => (
          <React.Fragment key={name}>
            <dt className="text-fg-muted">{name}</dt>
            <dd dir="auto" className="break-words font-display text-[1.0625rem] italic leading-snug max-sm:mb-2">{text}</dd>
          </React.Fragment>
        ))}
      </dl>
      <InnerStep id="restated" step={restated} said={restated.problem ? FELL_BACK[restated.problem] : wrote(restated)}>
        {restated.messages.map((message, i) => <CodeBlock key={i} label="What the chat model was given" text={message.content} lines={8} />)}
        {restated.reply !== null && <CodeBlock label="What it wrote back" text={restated.reply} lines={4} />}
      </InnerStep>
      <InnerStep id="reworded" step={reworded} said={wrote(reworded)}>
        <ol className="max-w-[50ch] list-decimal space-y-1 ps-5 marker:font-semibold marker:text-fg-muted">
          {reworded.phrasings.map((phrasing) => <li key={phrasing} className="break-words"><bdi>{phrasing}</bdi></li>)}
        </ol>
        {reworded.imagined_answers.map((imagined) => (
          <StepPart key={imagined} title="Imagined answer" aside={<TermPill {...termOf("hyde")} />}>
            <p dir="auto" className="max-w-[50ch] whitespace-pre-wrap break-words rounded bg-surface-raised px-4 py-3 text-fg-muted">{imagined}</p>
          </StepPart>
        ))}
        {reworded.errors.length > 0 && <p className="max-w-[50ch] text-fg-muted">What did not work: {reworded.errors.join("; ")}.</p>}
      </InnerStep>
    </>
  );
}

// ---- The two searches ---------------------------------------------------- //

/** "bm25:variant_1" → "variant_1": the two lists of one wording end alike. */
const wordingOf = ({ label }: RankedList): string => label.slice(label.indexOf(":") + 1);

const nameWording = (wording: string, query: string, i: number): string => (wording.startsWith("hyde") ? `Imagined answer: ${query}` : `${i + 1}. ${query}`);

/** With rewording there is a list for every wording. This chooses whose is in sight. */
function useWording(lists: readonly RankedList[]): [wording: string, choice: React.ReactNode] {
  const [wording, setWording] = React.useState("original");
  const id = React.useId();
  const choice = lists.length > 1 && (
    <div className="mb-3">
      <label htmlFor={id} className="mb-1.5 block text-sm text-fg-muted">Searched for</label>
      <Select id={id} value={wording} onChange={(e) => setWording(e.target.value)} options={lists.map((list, i) => ({ value: wordingOf(list), label: nameWording(wordingOf(list), list.query, i) }))} />
    </div>
  );
  return [wording, choice];
}

const METHODS = { scan: "Compared with every passage you may search", index: "Asked the index of the vector store" } as const;

/** What a step has besides its list, one press away: the map takes every vector there is, and most of a narrow panel. */
function OnRequest({ children }: { children: () => React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  return (
    <div className="space-y-4">
      <Button variant="secondary" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide the map" : "Show the map"}</Button>
      {open && children()}
    </div>
  );
}

/** `onMap` draws what a list found among the person's passages, once someone asks for the map. Without it there is none. */
export function MeaningSearchDetail({ onMap, ...shown }: Shown & { onMap?: (list: RankedList) => React.ReactNode }) {
  const step = shown.steps.meaning_search;
  const [wording, choice] = useWording(step.lists);
  const list = step.lists.find((l) => wordingOf(l) === wording) ?? step.lists[0];
  const { method, index_name, left_out = 0 } = step;
  return (
    <>
      {left_out > 0 && (
        <p className="max-w-[50ch]">
          {plural(left_out, "file")} {left_out === 1 ? "was" : "were"} passed over, because another embedding model made {left_out === 1 ? "its" : "their"} vectors and those cannot be compared with the question’s.
        </p>
      )}
      {choice}
      <StepPart title={`What it found, at most ${plural(step.candidates, "passage")}`} aside={<span className="inline-flex flex-wrap items-center gap-2">Similarity<TermPill {...termOf("cosine-similarity")} /></span>}>
        {list.passages.length > 0
          ? <PassageList key={list.label} label="Passages, most similar first" {...shown} rows={list.passages.map((p) => ({ id: p.chunk_id, place: p.rank, mark: { label: "similarity", score: p.score, max: 1 } }))} />
          : <p className="text-fg-muted">Nothing.</p>}
      </StepPart>
      {onMap && <OnRequest>{() => onMap(list)}</OnRequest>}
      <InnerStep id="question_vector" said={<>Made by {step.model}.</>} />
      <Known rows={[["How it looked", index_name ? `Asked the index “${index_name}”` : method && METHODS[method]], ["Time", time(list.latency_ms)]]} />
    </>
  );
}

export function WordSearchDetail(shown: Shown) {
  const step = shown.steps.word_search;
  const [wording, choice] = useWording(step.lists);
  const list = step.lists.find((l) => wordingOf(l) === wording) ?? step.lists[0];
  return (
    <StepPart title={`What it found, at most ${plural(step.candidates, "passage")}`} aside="Score">
      {choice}
      {list.passages.length > 0
        ? <PassageList key={list.label} label="Passages, best score first" {...shown} rows={list.passages.map((p) => ({ id: p.chunk_id, place: p.rank, mark: { label: "score", score: p.score, max: list.passages[0].score } }))} />
        : <p className="text-fg-muted">Nothing.</p>}
      {list.latency_ms != null && <p className="mt-2 text-sm text-fg-muted">It took {time(list.latency_ms)}.</p>}
    </StepPart>
  );
}

// ---- The merge ------------------------------------------------------------ //

const ranking = (name: string, term: string, said: string, list: RankedList | undefined): Ranking => ({ name, term, said, order: list?.passages.map((p) => p.chunk_id) ?? [] });

export function MergeDetail(shown: Shown) {
  const { merge, meaning_search, word_search, passages } = shown.steps;
  const [wording, choice] = useWording(meaning_search.lists);
  const [selected, select] = React.useState<string | null>(null);
  const of = (lists: readonly RankedList[]) => lists.find((list) => wordingOf(list) === wording);
  const meaning = ranking("Meaning search", "vector search", "in meaning search", of(meaning_search.lists));
  const words = of(word_search.lists);
  const lists = meaning_search.lists.length + word_search.lists.length;
  const chosen = merge.passages.find((p) => p.chunk_id === selected);
  // It opens under the whole chart, which can be taller than the screen.
  const box = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => { if (selected) intoView(box.current, "nearest"); }, [selected]);
  return (
    <>
      <StepPart
        title={lists > 2 ? `Two of the ${lists} lists, and what all of them made` : "The two lists, and what they made"}
        aside={<span className="inline-flex flex-wrap items-center gap-2">1 / ({merge.rrf_k} + place)<TermPill {...termOf("rrf-k")} /></span>}
      >
        {choice}
        <RankShift
          label="How the two searches were merged" className="mt-3" selected={selected} onSelect={select}
          passages={Object.entries(passages).map(([id, passage]) => ({ id, ...nameOf(passage) }))}
          // An imagined answer is searched with by meaning only.
          from={words ? [meaning, ranking("Word search", "BM25", "in word search", words)] : [meaning]}
          to={{ name: "Merged", term: "RRF", said: "after the merge", order: merge.passages.map((p) => p.chunk_id), kept: merge.kept }}
        />
        <MergeKey />
      </StepPart>
      <div ref={box} className="scroll-mb-4 empty:hidden">
        {selected && (
          <PassageText
            key={selected} id={selected} {...shown}
            note={chosen && <>Its score: <span className="tabular-nums text-fg">{Object.values(chosen.ranks).map((place) => `1/${merge.rrf_k + place}`).join(" + ")} = <span className="font-semibold">{formatScore(chosen.score)}</span></span></>}
          />
        )}
      </div>
    </>
  );
}

const SIGN = "grid h-5 min-w-5 shrink-0 place-items-center";

/** What the signs of the merge mean. `RankShift` draws lines from 640 pixels on, and arrows and numbers below that. */
function MergeKey() {
  return (
    <div className="mt-3 text-sm text-fg-muted [container-type:inline-size]">
      <p className="hidden flex-wrap items-center gap-x-5 gap-y-1 [@container(min-width:640px)]:flex">
        <span className="flex items-center gap-2"><span aria-hidden="true" className={SIGN}><svg width="20" height="8"><path d="M0 4H20" stroke="rgb(var(--border-strong))" strokeDasharray="3 3" /></svg></span>A passage that was left out</span>
        <span className="flex items-center gap-2"><span aria-hidden="true" className={SIGN}><span className="h-2 w-2 rounded-full border-[1.5px] border-border-strong" /></span>Not in the list on that side</span>
      </p>
      <p className="flex flex-wrap items-center gap-x-5 gap-y-1 [@container(min-width:640px)]:hidden">
        <span className="flex items-center gap-2"><span aria-hidden="true" className={SIGN}><ArrowUpIcon /></span>Ended higher than in that list</span>
        <span className="flex items-center gap-2"><span aria-hidden="true" className={SIGN}><ArrowUpIcon className="rotate-180" /></span>Ended lower</span>
      </p>
    </div>
  );
}

// ---- The second reading, and what was kept --------------------------------- //

export function SecondReadingDetail(shown: Shown) {
  const { second_reading: step, merge, question } = shown.steps;
  const before = new Map(merge.passages.map((p) => [p.chunk_id, p.rank]));
  const scores = step.passages.map((p) => p.score);
  return (
    <>
      <StepPart title="The new order" aside="Score">
        <PassageList
          label="Passages, best score first" {...shown} kept={step.kept}
          rows={step.passages.map((p) => ({
            id: p.chunk_id, place: p.rank, climb: (before.get(p.chunk_id) ?? p.rank) - p.rank,
            mark: { label: "score", score: p.score, min: Math.min(...scores), max: Math.max(...scores) },
          }))}
        />
      </StepPart>
      <Known rows={[["Model", step.model], ["Beside the question", step.query === question.searched ? null : step.query], ["Time", time(step.latency_ms)]]} />
    </>
  );
}

export function SentOnDetail(shown: Shown) {
  const { sent_on, second_reading, merge } = shown.steps;
  const last = second_reading.ran ? second_reading.passages : merge.passages;
  const kept = new Set(sent_on.passages.map((p) => p.chunk_id));
  const rows: Listed[] = [
    ...sent_on.passages.map((p) => ({ id: p.chunk_id, place: p.rank })),
    ...last.filter((p) => !kept.has(p.chunk_id)).map((p) => ({ id: p.chunk_id, place: p.rank })),
  ];
  return (
    <StepPart title="What was kept, and what was left out" aside={`${sent_on.k} asked for`}>
      <PassageList label="Passages, best first" {...shown} rows={rows} kept={sent_on.passages.length} />
    </StepPart>
  );
}
