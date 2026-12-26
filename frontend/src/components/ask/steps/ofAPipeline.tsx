/** The three steps that only a pipeline of one's own has: which passages were searched at all, the searches of a mode, and what became of the best before they were sent. */

import * as React from "react";
import Link from "next/link";
import { FileName } from "@/components/files/FileName";
import { Facts } from "@/components/ui/Section";
import { Term, TermPill, type Explanation } from "@/components/ui/Term";
import { StepPart, ThreadStep } from "@/components/ui/Thread";
import type { DidSomething, RoundsStep, SearchSteps } from "@/lib/api/steps";
import { STEPS } from "@/lib/learn/steps";
import { MODES, NAMES, ONLY_NAMES } from "@/lib/pipelines/names";
import { formatNumber, formatTime, plural } from "@/lib/utils/format";
import { nameOf, type Row, type ThreadStepId } from "./making";
import { byPlace, isThrough, notMadeOf } from "./throughAPipeline";
import { Known, pillOf } from "./words";

export type OwnStepId = "narrowed" | "rounds" | "chosen";

const Build = ({ children }: { children: React.ReactNode }) => <Link href="/build" className="link">{children}</Link>;

/**
 * The rows of the thread with those of a pipeline, each where its work is done. One that the pipeline does not use has no row: it
 * would say the same under every answer. What there is to choose from is said once, under the list (`NotUsed`).
 */
export function withOwnRows(rows: readonly Row[], steps: SearchSteps | null): ReadonlyArray<Row | OwnStepId> {
  if (!steps || !isThrough(steps)) return rows;
  const first = (["narrowed", "rounds"] as const).filter((id) => steps[id]?.ran);
  return [...first, ...rows.slice(0, -1), ...(steps.chosen?.ran ? ["chosen" as const] : []), ...rows.slice(-1)];
}

// ---- The words ------------------------------------------------------------ //

const leftOut = (n: number) => (n ? `${plural(n, "passage")} left out` : "none left out");

/** What a setting did, by its path: its name in Build with the usual term, and what its number counts. */
const DID: Readonly<Record<string, { name: string; term?: string; said: (n: number) => string }>> = {
  ...Object.fromEntries(Object.entries(ONLY_NAMES).map(([setting, name]) => [setting, { name, said: leftOut }])),
  "copies.exact": { ...NAMES["copies.exact"], said: leftOut },
  "copies.near": { ...NAMES["copies.near"], said: leftOut },
  "question.route": { name: "Only the files that the question is about", term: NAMES["question.route_by_rules"].term, said: leftOut },
  "sent.characters": { ...NAMES["sent.characters"], said: (n) => `${plural(n, "passage")} fit in` },
  "sent.nothing_below": { ...NAMES["sent.nothing_below"], said: leftOut },
  "sent.variety": { ...NAMES["sent.variety"], said: (n) => (n ? `${plural(n, "passage")} from further down` : "nothing changed") },
  "sent.neighbours": { ...NAMES["sent.neighbours"], said: (n) => `${formatNumber(n)} with the text around ${n === 1 ? "it" : "them"}` },
  "cutting.large": { ...NAMES["cutting.large"], said: (n) => `${formatNumber(n)} as the larger piece` },
  "sent.order": { ...NAMES["sent.order"], said: (n) => (n ? `${formatNumber(n)} in another place` : "nothing moved") },
};

const Did = ({ by }: { by: readonly DidSomething[] }) => by.length > 0 && (
  <Facts
    rows={by.map(({ setting, count }) => {
      const words = DID[setting];
      return [words?.term ? <Term key={setting} name={words.name} term={words.term} /> : words?.name ?? setting, words?.said(count) ?? formatNumber(count)] as const;
    })}
  />
);

/** One that this page does not know yet. */
const SOME_MODE: (typeof MODES)[string] = { name: "Several steps", term: "advanced modes", does: "Searches in more than one step." };

const STOPPED: Partial<Record<NonNullable<RoundsStep["stopped"]>, string>> = {
  calls: "It stopped there, because one question may take no more calls to the chat model.",
  seconds: "It stopped there, because one question may take no more time.",
  no_fit: "It stopped there, because what the chat model wrote back could not be used.",
  not_now: "It stopped there, because the chat model had no call free.",
  failed: "It stopped there, because the chat model did not answer.",
};

const SENT = { passage: "as it was found", large: "the larger piece it was cut from", neighbours: "with the text around it" } as const;

// ---- The rows ------------------------------------------------------------- //

/** One of the three as a row of the thread. It shows what the server sent, and nothing that was worked out here. */
export function OwnStep({ id, n, steps, onOpen }: { id: OwnStepId; n: number; steps: SearchSteps; onOpen?: (open: boolean) => void }) {
  const row = { id, n, onOpenChange: onOpen };
  if (id === "narrowed") {
    const { by, searched, of } = steps.narrowed!;
    return (
      <ThreadStep {...row} name="What is searched" result={searched !== null && of !== null && `${formatNumber(searched)} of ${plural(of, "passage")}`}>
        <Inside
          name="What is searched" term="metadata filtering" what="Leaves passages out before either search looks at them."
          explanation="Leaving passages out by what is known of them, such as their file, its kind or its date, before the question is compared with any."
          said={searched !== null && of !== null && `Searched ${formatNumber(searched)} of the ${plural(of, "passage")} that you may read.`}
        >
          <div className="text-[0.9375rem] leading-[1.4375rem] empty:hidden"><Unmade files={notMadeOf(steps)} /></div>
          <Did by={by} />
        </Inside>
      </ThreadStep>
    );
  }
  if (id === "rounds") {
    const { mode, rounds, calls, stopped, latency_ms } = steps.rounds!;
    const { name, term, does } = (mode !== null && MODES[mode]) || SOME_MODE;
    const searches = rounds.length > 0 && plural(rounds.length, "search", "searches");
    return (
      <ThreadStep {...row} name={name} result={searches}>
        <Inside name={name} term={term} what={does} said={<>{searches ? `${searches}, with` : "With"} {calls ? plural(calls, "call") : "no call"} to the chat model for it. {stopped && STOPPED[stopped]}</>}>
          {rounds.length > 0 && (
            <StepPart title="What was searched for">
              <ol className="divide-y divide-border">
                {rounds.map(({ question, why, new: found }, i) => (
                  <li key={i} className="grid grid-cols-[1.125rem_minmax(0,1fr)] gap-x-2 py-2 text-sm leading-5 text-fg-muted">
                    <span className="tabular-nums">{i + 1}</span>
                    <span className="min-w-0 break-words">
                      <bdi dir="auto" className="block font-display text-base italic leading-6 text-fg">{question}</bdi>
                      {why && <bdi className="block">{why}</bdi>}
                      <span className="block tabular-nums">{found ? plural(found, "new passage") : "Nothing new"}</span>
                    </span>
                  </li>
                ))}
              </ol>
            </StepPart>
          )}
          <Known rows={[["Time", latency_ms == null ? null : formatTime(latency_ms)]]} />
        </Inside>
      </ThreadStep>
    );
  }
  const { by, characters, passages } = steps.chosen!;
  return (
    <ThreadStep {...row} name="What is sent" result={plural(characters, "character")}>
      <Inside
        name="What is sent" term="context" what="Goes over the best passages before the chat model gets them: which of them, how much of each, and in what order."
        explanation="The text that the chat model gets to read with your question. It answers from that alone."
        said={`${plural(passages.length, "passage")} sent, ${plural(characters, "character")} in all.`}
      >
        <Did by={by} />
        <StepPart title="As they stand in the prompt">
          <ol className="divide-y divide-border">
            {passages.map(({ chunk_id, rank, sent, chars }) => <SentPassage key={chunk_id} rank={rank} how={`${SENT[sent] ?? sent}, ${plural(chars, "character")}`} passage={steps.passages[chunk_id]} />)}
          </ol>
        </StepPart>
      </Inside>
    </ThreadStep>
  );
}

function SentPassage({ rank, how, passage }: { rank: number; how: string; passage: SearchSteps["passages"][string] | undefined }) {
  return (
    <li className="grid grid-cols-[1.125rem_minmax(0,1fr)] gap-x-2 py-2 text-sm leading-5 text-fg-muted">
      <span className="tabular-nums">{rank}</span>
      <span className="min-w-0 break-words">
        {passage && <span className="block text-fg"><FileName name={passage.document_name} className="font-display text-[0.90625rem] italic" />{nameOf(passage).detail && <>, {nameOf(passage).detail}</>}</span>}
        <span className="block tabular-nums">{how}</span>
      </span>
    </li>
  );
}

/** What is told inside of such a row, set as in the others: what came of it, what it is for with its usual term, and all of it. */
function Inside({ name, term, explanation, what, said, children }: { name: string; term: string; explanation?: string; what: string; said: React.ReactNode; children: React.ReactNode }) {
  const explained: Explanation | undefined = explanation === undefined ? undefined : { text: explanation };
  return (
    <div className="space-y-4">
      <div className="text-[0.9375rem] leading-[1.4375rem]">
        {said && <p className="break-words">{said}</p>}
        <p className="text-fg-muted">{what} <TermPill term={term} explanation={explained} name={name} /></p>
      </div>
      {children}
      <p className="text-sm"><Build>Change it in Build</Build></p>
    </div>
  );
}

/** That files were not searched: beside the answer, so that nobody has to wonder why one of them is not in it, and in the step. */
export function Unmade({ files }: { files: number }) {
  if (!files) return null;
  const one = files === 1;
  return <p>{plural(files, "file")} {one ? "was" : "were"} not searched, because the passages of this pipeline are not made for {one ? "it" : "them"} yet. <Build>Make them in Build</Build>.</p>;
}

const UNUSED: Readonly<Record<OwnStepId, string>> = {
  narrowed: "choosing what is searched (filters, copies)",
  rounds: "searching in several steps",
  chosen: "choosing what is sent (variety, neighbors, order)",
};

/** Under the list, in one line: what a pipeline could do besides. Someone who is learning hears of it, and no row says "did not run". */
export function NotUsed({ steps, className }: { steps: SearchSteps | null; className?: string }) {
  if (!steps || !isThrough(steps)) return null;
  const unused = (["narrowed", "rounds", "chosen"] as const).filter((id) => steps[id] && !steps[id].ran).map((id) => UNUSED[id]);
  if (!unused.length) return null;
  const all = unused.length > 1 ? `${unused.slice(0, -1).join(", ")} and ${unused.at(-1)}` : unused[0];
  return <p className={className}>Not part of this pipeline: {all}. <Build>Turn {unused.length > 1 ? "them" : "it"} on in Build</Build>.</p>;
}

// ---- The usual steps, in the words that are true of them ------------------ //

/** What a usual step does, and its usual term. A pipeline can merge by scores, and what goes over the best passages does not always send the first of them. */
export function saysOf(id: ThreadStepId, steps: SearchSteps | null): { what: string; pill: ReturnType<typeof pillOf> } {
  const usual = { what: STEPS[id].what, pill: pillOf(id) };
  if (!steps || !isThrough(steps)) return usual;
  if (id === "merge" && !byPlace(steps.merge)) return { what: "Makes one ranking out of the two (hybrid search), from their scores brought to one scale.", pill: { term: NAMES["searching.by_score"].term } };
  if (id === "sent_on" && steps.chosen?.ran) return { what: "Keeps the passages that were chosen and drops the rest.", pill: usual.pill };
  return usual;
}

/** Of these a pipeline has settings of its own. The usual line names the admin's. */
export const SET_IN_BUILD: ReadonlySet<ThreadStepId> = new Set(["meaning_search", "word_search", "merge", "second_reading"]);

/** In place of the usual line on what steers such a step. */
export const OwnSetting = ({ id }: { id: ThreadStepId }) => (
  <>
    <StepPart title="Setting"><p>This pipeline has its own. <Build>Change it in Build</Build>.</p></StepPart>
    <StepPart title="Try this"><p>{STEPS[id].tryThis}</p></StepPart>
  </>
);
