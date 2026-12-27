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
import { byPlace, isThrough, mergedOf, nthSearch, searchOf } from "./throughAPipeline";
import { InnerStep, Known } from "./words";

const time = (ms: number | null | undefined) => (ms == null ? null : formatTime(ms));

// ---- The question ------------------------------------------------------- //

/** Why the previous question was put in front, when the chat model was asked for something better. */
const FELL_BACK: Record<NonNullable<RestatedStep["problem"]>, string> = {
  model_failed: "The chat model failed, so your previous question was put in front of this one.",
  no_usable_question: "What the chat model wrote could not be used, so your previous question was put in front of this one.",
  no_call_left: "The chat model had no call free, so your previous question was put in front of this one.",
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
          {reworded.phrasings.map((phrasing, i) => <li key={i} className="break-words"><bdi>{phrasing}</bdi></li>)}
        </ol>
        {reworded.imagined_answers.map((imagined, i) => (
          <StepPart key={i} title="Imagined answer" aside={<TermPill {...termOf("hyde")} />}>
            <p dir="auto" className="max-w-[50ch] whitespace-pre-wrap break-words rounded bg-surface-raised px-4 py-3 text-fg-muted">{imagined}</p>
          </StepPart>
        ))}
        {reworded.errors.length > 0 && <p className="max-w-[50ch] text-fg-muted">What did not work: {reworded.errors.map((error) => error.replace(/\.$/, "")).join("; ")}.</p>}
      </InnerStep>
    </>
  );
}

// ---- The two searches ---------------------------------------------------- //

/** "bm25:variant_1" → "variant_1": the two lists of one wording end alike. */
const wordingOf = ({ label }: RankedList): string => label.slice(label.indexOf(":") + 1);

/** What a list is called where there is a choice. `several`: a mode searched more than once, and then it is said which search it is of. */
function nameWording(list: RankedList, i: number, several: boolean): string {
  const wording = wordingOf(list).replace(/^round_\d+_?/, "");
  if (!several) return wording.startsWith("hyde") ? `Imagined answer: ${list.query}` : `${i + 1}. ${list.query}`;
  const kind = wording.startsWith("hyde") ? ", imagined answer" : wording.startsWith("variant") ? ", other wording" : "";
  return `${nthSearch(searchOf(list)).replace(/^the /, "").replace(/^./, (c) => c.toUpperCase())}${kind}: ${list.query}`;
}

/** Of which search of a mode a step tells. Nothing where there was one. */
const OfSearch = ({ n }: { n: number | undefined }) => (n === undefined ? null : <p className="max-w-[50ch] text-[0.9375rem]">Of {nthSearch(n)}, the last that found something. What the others found is in the lists of the two searches.</p>);

/** With rewording there is a list for every wording. This chooses whose is in sight, by its place among them: a mode can search twice in the same words. */
function useWording(lists: readonly RankedList[]): [at: number, choice: React.ReactNode] {
  const first = Math.max(0, lists.findIndex((list) => wordingOf(list) === "original"));
  const [picked, pick] = React.useState<number | null>(null);
  const at = picked !== null && picked < lists.length ? picked : first;
  const id = React.useId();
  const several = lists.some((list) => searchOf(list) > 1);
  const choice = lists.length > 1 && (
    <div className="mb-3">
      <label htmlFor={id} className="mb-1.5 block text-sm text-fg-muted">Searched for</label>
      <Select id={id} value={String(at)} onChange={(e) => pick(Number(e.target.value))} options={lists.map((list, i) => ({ value: String(i), label: nameWording(list, i, several) }))} />
    </div>
  );
  return [at, choice];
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
  const [at, choice] = useWording(step.lists);
  const list = step.lists[at];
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
          ? <PassageList key={at} label="Passages, most similar first" {...shown} rows={list.passages.map((p) => ({ id: p.chunk_id, place: p.rank, mark: { label: "similarity", score: p.score, max: 1 } }))} />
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
  const [at, choice] = useWording(step.lists);
  const list = step.lists[at];
  return (
    <StepPart title={`What it found, at most ${plural(step.candidates, "passage")}`} aside="Score">
      {choice}
      {list.passages.length > 0
        ? <PassageList key={at} label="Passages, best score first" {...shown} rows={list.passages.map((p) => ({ id: p.chunk_id, place: p.rank, mark: { label: "score", score: p.score, max: list.passages[0].score } }))} />
        : <p className="text-fg-muted">Nothing.</p>}
      {list.latency_ms != null && <p className="mt-2 text-sm text-fg-muted">It took {time(list.latency_ms)}.</p>}
    </StepPart>
  );
}

// ---- The merge ------------------------------------------------------------ //

/** The list of the word search for the wording that stands at `at` among those by meaning. Of several with the same label the first goes with the first. */
function sameWords(byMeaning: readonly RankedList[], at: number, byWords: readonly RankedList[]): RankedList | undefined {
  if (!byMeaning.length) return byWords[0];
  const alike = (list: RankedList) => wordingOf(list) === wordingOf(byMeaning[at]);
  return byWords.filter(alike)[byMeaning.slice(0, at).filter(alike).length];
}

const ranking = (name: string, term: string, said: string, list: RankedList | undefined): Ranking => ({ name, term, said, order: list?.passages.map((p) => p.chunk_id) ?? [] });

export function MergeDetail(shown: Shown) {
  const { merge, meaning_search, word_search, passages } = shown.steps;
  const [byMeaning, byWords] = [mergedOf(shown.steps, meaning_search.lists), mergedOf(shown.steps, word_search.lists)];
  const [at, choice] = useWording(byMeaning);
  const [selected, select] = React.useState<string | null>(null);
  const meaning = ranking("Meaning search", "vector search", "in meaning search", byMeaning[at]);
  const words = sameWords(byMeaning, at, byWords);
  const lists = byMeaning.length + byWords.length;
  const chosen = merge.passages.find((p) => p.chunk_id === selected);
  const byScore = isThrough(shown.steps) && !byPlace(merge);
  // It opens under the whole chart, which can be taller than the screen.
  const box = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => { if (selected) intoView(box.current, "nearest"); }, [selected]);
  return (
    <>
      <OfSearch n={merge.of_search} />
      <StepPart
        title={lists > 2 ? `Two of the ${lists} lists, and what all of them made` : "The two lists, and what they made"}
        aside={byScore ? "By score" : <span className="inline-flex flex-wrap items-center gap-2">1 / ({merge.rrf_k} + place)<TermPill {...termOf("rrf-k")} /></span>}
      >
        {choice}
        <RankShift
          label="How the two searches were merged" className="mt-3" selected={selected} onSelect={select}
          passages={Object.entries(passages).map(([id, passage]) => ({ id, ...nameOf(passage) }))}
          // An imagined answer is searched with by meaning only.
          from={words ? [meaning, ranking("Word search", "BM25", "in word search", words)] : [meaning]}
          to={{ name: "Merged", term: byScore ? "by score" : "RRF", said: "after the merge", order: merge.passages.map((p) => p.chunk_id), kept: merge.kept }}
        />
        <MergeKey />
      </StepPart>
      <div ref={box} className="scroll-mb-4 empty:hidden">
        {selected && (
          <PassageText
            key={selected} id={selected} {...shown}
            note={chosen && <>Its score: <span className="tabular-nums text-fg">{!byScore && `${Object.values(chosen.ranks).map((place) => `1/${merge.rrf_k + place}`).join(" + ")} = `}<span className="font-semibold">{formatScore(chosen.score)}</span></span></>}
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
      <p className="hidden flex-wrap items-center gap-x-5 gap-y-1 [@container(min-width:40rem)]:flex">
        <span className="flex items-center gap-2"><span aria-hidden="true" className={SIGN}><svg width="20" height="8"><path d="M0 4H20" stroke="rgb(var(--border-strong))" strokeDasharray="3 3" /></svg></span>A passage that was left out</span>
        <span className="flex items-center gap-2"><span aria-hidden="true" className={SIGN}><span className="h-2 w-2 rounded-full border-[1.5px] border-border-strong" /></span>Not in the list on that side</span>
      </p>
      <p className="flex flex-wrap items-center gap-x-5 gap-y-1 [@container(min-width:40rem)]:hidden">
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
      <OfSearch n={step.of_search} />
      {step.problem && <p className="max-w-[50ch] text-[0.9375rem]">{step.problem}</p>}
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
  const { sent_on, second_reading, merge, chosen } = shown.steps;
  const last = second_reading.ran ? second_reading.passages : merge.passages;
  const kept = new Set(sent_on.passages.map((p) => p.chunk_id));
  const rows: Listed[] = [
    ...sent_on.passages.map((p) => ({ id: p.chunk_id, place: p.rank })),
    ...last.filter((p) => !kept.has(p.chunk_id)).map((p) => ({ id: p.chunk_id, place: p.rank })),
  ];
  return (
    <StepPart title="What was kept, and what was left out" aside={chosen?.by.some(({ setting }) => setting === "sent.characters") ? "By length" : `${sent_on.k} asked for`}>
      <PassageList label="Passages, best first" {...shown} rows={rows} kept={sent_on.passages.length} />
    </StepPart>
  );
}
