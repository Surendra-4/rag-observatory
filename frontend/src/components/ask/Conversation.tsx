"use client";

import * as React from "react";
import Link from "next/link";
import { fileKind } from "@/components/files/kinds";
import { FileName } from "@/components/files/FileName";
import { LibraryProblem } from "@/components/files/LibraryProblem";
import { IngestForm } from "@/components/ingest/IngestForm";
import { SampleFile } from "@/components/ingest/SampleFile";
import { useStatus } from "@/components/ingest/useStatus";
import { GuideStrip } from "@/components/learn/GuideStrip";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { ArrowRightIcon } from "@/components/ui/icons";
import { Waiting } from "@/components/ui/Section";
import { Helped } from "@/components/learn/words";
import { useAsk } from "@/lib/ask/AskContext";
import { SAMPLE } from "@/lib/example/sample";
import { useBatches, useOptionalUploads } from "@/lib/uploads/UploadsContext";
import { withoutCitations } from "@/lib/utils/citations";
import { cn } from "@/lib/utils/cn";
import { plural } from "@/lib/utils/format";
import { AnswerBody, AnswerFoot, AnswerNotes, AnswerText, CitedAnswer, STOPS_EARLY } from "./AnswerCard";
import { citedIn, filesOf, type Exchange } from "./exchange";
import { HEADING_ID, QUESTION_ID, focusHeading } from "./heading";
import { useMaking } from "./HowItWasMade";
import { Interrupted } from "./Interrupted";
import { Through } from "./PipelineChoice";
import { Sources } from "./Sources";

const COLUMN = "mx-auto w-full max-w-[43.5rem]";
const START_TITLE = "text-balance font-display text-[1.8125rem] leading-[2.1875rem] tracking-[-0.016em] sm:text-4xl sm:leading-[2.625rem]";

/** What the panel shows of the conversation: which exchange, which half, and the passage that was asked for. */
export interface Showing {
  turn: number;
  tab: "sources" | "steps";
  passage: number | null;
}

export interface Panel {
  /** Null while the panel is out of sight. */
  showing: Showing | null;
  onPassage: (turn: number, passage: number) => void;
  onSteps: (turn: number) => void;
}

/** The questions of this conversation with their answers, the last one at the end, as in any chat. */
export function Conversation({ exchanges, ...panel }: { exchanges: Exchange[] } & Panel) {
  const { conversation, unfinished } = useAsk();
  const last = exchanges.length - 1;
  const turn = conversation?.turns.at(-1)?.id;
  const box = React.useRef<HTMLDivElement>(null);
  const seen = React.useRef<string | undefined>(undefined);
  // Each question comes up at the top of the column, and its answer is written under it. Not again for every word of it.
  React.useLayoutEffect(() => {
    const question = document.getElementById(HEADING_ID);
    if (!box.current || !question || seen.current === turn) return;
    seen.current = turn;
    // In a low window it is not the column that scrolls but the whole room, and the box to ask in has the focus under the answer.
    if (getComputedStyle(box.current).overflowY === "visible") question.scrollIntoView?.({ block: "start" });
    else box.current.scrollTop += question.getBoundingClientRect().top - box.current.getBoundingClientRect().top - 28;
  }, [turn]);
  return (
    <div ref={box} className="ask-scroll ask-thread px-4 pt-5 sm:px-8 sm:pt-7">
      <div className={COLUMN}>
        {last > 0 && (
          <section aria-label="Earlier in this conversation" className="space-y-8 pb-8 sm:space-y-11 sm:pb-11">
            {exchanges.slice(0, last).map((exchange, i) => <Earlier key={i} exchange={exchange} turn={i} {...panel} />)}
          </section>
        )}
        <div className="ask-latest pb-6"><Latest exchange={exchanges[last]} turn={last} interrupted={!!unfinished} {...panel} /></div>
      </div>
    </div>
  );
}

const ASKED = "w-fit max-w-[90%] text-pretty break-words rounded-[0.625rem] rounded-ee-sm bg-surface-raised px-[1.125rem] pb-2.5 pt-2 font-display text-[1.1875rem] italic leading-[1.625rem] sm:max-w-[84%] sm:text-[1.3125rem] sm:leading-7";

function Latest({ exchange, turn, interrupted, showing, onPassage, onSteps }: Panel & { exchange: Exchange; turn: number; interrupted: boolean }) {
  const { asked, answer, busy } = useAsk();
  const making = useMaking();
  if (!asked) return null;
  const { sources, question } = exchange;
  const cited = citedIn(exchange);
  // A follow-up such as "and for pets?" is searched for in a fuller wording.
  const searchedFor = answer.searchQuery && answer.searchQuery.trim().toLowerCase() !== question.trim().toLowerCase() ? answer.searchQuery : null;
  const shown = showing?.turn === turn && showing.tab === "sources" ? showing.passage : null;
  return (
    // Not a live region: what a screen reader is told of it is in `Heard`.
    <section aria-labelledby={HEADING_ID}>
      <div className="flex flex-col items-end">
        <h1 id={HEADING_ID} tabIndex={-1} dir="auto" className={cn(ASKED, "scroll-mt-5")}>{question}</h1>
        {searchedFor && <p dir="auto" className="mt-1.5 max-w-[84%] text-end text-sm text-fg-muted">Searched for “{searchedFor}”</p>}
      </div>
      <div className="mt-[1.125rem]">{interrupted ? <Interrupted /> : <AnswerBody onCite={(n) => onPassage(turn, n)} lit={shown} />}</div>
      {!interrupted && (
        <>
          <AnswerNotes />
          {sources.length > 0 && !busy && <Sources exchange={exchange} open={shown} onOpen={(n) => onPassage(turn, n)} />}
          {making && <Made name={making.title} said={busy || making.wentWell ? null : making.line(cited.length)} kept={making.kept} shown={showing?.turn === turn && showing.tab === "steps"} onPress={() => onSteps(turn)} />}
          <AnswerFoot files={filesOf(exchange).size} />
        </>
      )}
    </section>
  );
}

/**
 * What there is no more of an earlier answer. One that was written had passages. A search may have found none, and what is kept
 * of it does not say so.
 */
const notKept = ({ written, mode, sources }: Exchange): string =>
  sources.length || (!written && mode === "answer") ? "Its steps were not kept."
    : written ? "Its sources and steps were not kept." : "Its steps were not kept, and there are no passages of it here.";

/** A question already answered in this conversation, as it was. Its passages may have been let go since, and its steps always are. */
function Earlier({ exchange, turn, showing, onPassage, onSteps }: Panel & { exchange: Exchange; turn: number }) {
  const { thread } = useAsk();
  const { question, mode, written, sources } = exchange;
  const cited = citedIn(exchange);
  const shown = showing?.turn === turn && showing.tab === "sources" ? showing.passage : null;
  const cutShort = thread[turn]?.cutShort;
  return (
    <section>
      <div className="flex justify-end"><h2 dir="auto" className={ASKED}>{question}</h2></div>
      <div className="mt-[1.125rem]">
        {written
          ? sources.length ? <CitedAnswer answer={written} sources={sources} onCite={(n) => onPassage(turn, n)} lit={shown} /> : <AnswerText>{withoutCitations(written)}</AnswerText>
          : <p className="text-[1.0625rem] text-fg-muted">{mode === "passages" ? "A search for passages, without an answer." : "No answer was written."}</p>}
      </div>
      {cutShort && <p className="mt-3 text-[0.9375rem] text-fg-muted">{STOPS_EARLY[cutShort]}</p>}
      {(cited.length > 0 || (mode === "passages" && sources.length > 0)) && <Sources exchange={exchange} open={shown} onOpen={(n) => onPassage(turn, n)} />}
      <Through pipeline={thread[turn]?.pipeline} className="mt-3 text-sm text-fg-muted" />
      <Made said={notKept(exchange)} kept={false} shown={showing?.turn === turn && showing.tab === "steps"} onPress={() => onSteps(turn)} />
    </section>
  );
}

/**
 * The way to all of how an answer was made, or to why that is gone. `said`: what there is to say of it first, which can be
 * pressed with it. Where all went well there is nothing: the counts are with the steps.
 */
function Made({ name = "How this answer was made", said, kept, shown, onPress }: { /** What the panel it opens is headed. */ name?: string; /** Null only where the steps are kept. */ said: string | null; kept: boolean; shown: boolean; onPress: () => void }) {
  if (said === null) return (
    <div className="mt-3 flex text-sm">
      {shown
        ? <button type="button" aria-current="true" onClick={onPress} className="link min-h-9 !text-fg-muted">{name}</button>
        : <Button variant="secondary" size="sm" onClick={onPress}>{name}<ArrowRightIcon /></Button>}
    </div>
  );
  return (
    <div className="group relative mt-1 flex min-h-10 flex-wrap items-center justify-between gap-x-3 gap-y-0.5 py-1 text-sm">
      <p className="min-w-0 text-pretty tabular-nums text-fg-muted">{said}</p>
      <button type="button" aria-current={(kept && shown) || undefined} onClick={onPress} className={cn("link shrink-0 after:absolute after:inset-0 after:rounded-sm", shown && "!text-fg-muted")}>
        {!kept ? "Why?" : name}
      </button>
    </div>
  );
}

/** Before a question: what this room does, and your files to choose from. The box to ask in is under it. */
export function Start() {
  const { library, libraryError, setLookIn } = useAsk();
  const known = library ? library.length > 0 : !libraryError;
  return (
    <div className="ask-scroll px-4 pb-6 pt-8 sm:px-8 sm:pt-[3.25rem]">
      <div className={COLUMN}>
        <h1 id={HEADING_ID} tabIndex={-1} className={START_TITLE}>What would you like to know?</h1>
        <p className="mt-3 max-w-[56ch] text-[1.0625rem] leading-[1.625rem] text-fg-muted"><Helped text="The answer comes only from your files, and shows the passages it rests on." words={["chunk"]} /></p>
        <SampleQuestions />
        <GuideStrip className="mt-6" />
        {known && (
          <section aria-labelledby="your-files" className="mt-8">
            <div className="flex items-baseline justify-between gap-4 border-b-[3px] border-accent pb-2">
              <h2 id="your-files" className="font-display text-xl">Your files</h2>
              {library && <SeeAll n={library.length} />}
            </div>
            {!library && <div className="pt-5"><Waiting label="Loading your files" /></div>}
            <ul>
              {library?.slice(0, 5).map((d) => (
                <li key={d.doc_id} className="border-b border-border">
                  <button
                    type="button" onClick={() => { setLookIn(d.doc_id); document.getElementById(QUESTION_ID)?.focus(); }}
                    className="group flex min-h-[3.25rem] w-full items-center gap-4 py-2.5 text-start"
                  >
                    <span className="min-w-0 flex-1 break-words font-display text-[1.1875rem] italic leading-[1.625rem] underline decoration-accent/50 decoration-1 underline-offset-4 group-hover:text-accent-text group-hover:decoration-accent"><span className="sr-only">Ask about </span><FileName name={d.document_name} /></span>
                    <span className="shrink-0 text-sm tabular-nums text-fg-muted">{fileKind(d.document_name)}, {plural(d.chunk_count, "passage")}</span>
                    <ArrowRightIcon className="shrink-0 text-accent" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

/** Where the sample is among the files: questions it answers, each one press away. Only while it would be looked in. */
function SampleQuestions() {
  const { library, lookIn, ask } = useAsk();
  const sample = library?.find((d) => d.document_name === SAMPLE.name);
  if (!sample || (lookIn !== null && lookIn !== sample.doc_id)) return null;
  return (
    <section aria-labelledby="sample-questions" className="mt-8">
      <h2 id="sample-questions" className="font-display text-xl">Try a question about the sample</h2>
      <ul className="mt-3 flex flex-col items-start gap-2.5">
        {SAMPLE.questions.map((question) => (
          <li key={question}><Button variant="secondary" size="sm" className="!shrink !whitespace-normal py-2 text-start" onClick={() => ask(question)}>{question}<ArrowRightIcon className="shrink-0 text-accent" /></Button></li>
        ))}
      </ul>
    </section>
  );
}

export const SeeAll = ({ n }: { n: number }) => <Link href="/files" className="link relative text-sm before:absolute before:-inset-x-2 before:-inset-y-2.5">See all {n}</Link>;

/** Nothing to ask yet: how to add something. A server that could not open its stored files has an empty list too, and says so here. */
export function NoFiles() {
  const { library, refreshLibrary, draft } = useAsk();
  const { status, error, retry } = useStatus(library);
  const problem = status?.library_problem;
  // Chosen and not in yet: nobody is asked for a first file a second time.
  const coming = useBatches(useOptionalUploads()).filter((b) => b.status === "waiting" || b.status === "sending" || b.status === "reading").reduce((n, b) => n + b.names.length, 0);
  return (
    <div className="ask-scroll px-4 pb-10 pt-8 sm:px-8 sm:pt-[3.25rem]">
      <div className={cn(COLUMN, "max-w-[38rem]")}>
        <h1 id={HEADING_ID} tabIndex={-1} className={START_TITLE}>{problem ? "Nothing can be asked right now." : !coming ? "Add your first file." : coming === 1 ? "Your file is being added." : "Your files are being added."}</h1>
        {problem ? <LibraryProblem problem={problem} className="mt-6" /> : (
          <>
            <p className="mb-6 mt-3 max-w-[56ch] text-[1.0625rem] leading-[1.625rem] text-fg-muted">{coming ? "You can ask as soon as it is in." : "Then ask a question about it, and see which passages the answer comes from."}</p>
            {draft.trim() && <p className="-mt-3 mb-6 max-w-[56ch] text-pretty break-words">Your question waits until then: <q dir="auto" className="font-display text-lg italic">{draft}</q></p>}
            <ErrorBox
              title="The library could not be checked, so files may be missing here" error={error} className="mb-6"
              onRetry={() => {
                retry();
                focusHeading(); // the button goes, and the focus with it
              }}
            />
            <IngestForm onAdded={refreshLibrary} below={<SampleFile />} />
            <GuideStrip className="mt-8" />
          </>
        )}
      </div>
    </div>
  );
}
