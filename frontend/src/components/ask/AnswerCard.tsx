"use client";

import * as React from "react";
import Link from "next/link";
import { CopyButton } from "@/components/ui/CodeBlock";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { ProblemIcon } from "@/components/ui/icons";
import { Popover } from "@/components/ui/Popover";
import { RefMark } from "@/components/ui/Reference";
import { Facts } from "@/components/ui/Section";
import { useLong } from "@/components/ui/useLong";
import { fileTitle } from "@/components/files/kinds";
import type { AskMetrics, RetrievalResult } from "@/lib/api";
import type { AnswerStep } from "@/lib/api/steps";
import type { SetupReason } from "@/lib/api/study";
import { useAsk } from "@/lib/ask/AskContext";
import { useAuth } from "@/lib/auth/AuthContext";
import { useSetup } from "@/lib/hooks/useSetup";
import type { CutShort } from "@/lib/hooks/useStreamingAsk";
import { splitCitations } from "@/lib/utils/citations";
import { cn } from "@/lib/utils/cn";
import { isGone, whyGone } from "@/lib/utils/evidence";
import { formatNumber, formatTime, plural } from "@/lib/utils/format";
import { AskAgain } from "./Interrupted";
import { Through } from "./PipelineChoice";
import { Spent } from "./Spent";
import { Unmade } from "./steps/ofAPipeline";
import { notMadeOf } from "./steps/throughAPipeline";
import { WaitsItsTurn } from "./WaitsItsTurn";

/** Said under an answer that stops early: its words alone read as if they were all of it. */
export const STOPS_EARLY: Record<CutShort, string> = {
  room: "The model ran out of room, so this answer stops early.",
  stopped: "This answer was stopped before it was finished.",
};

/** dir="auto" lets Arabic and Hebrew read the right way round. */
export function AnswerText({ children }: { children: React.ReactNode }) {
  return <div dir="auto" className="max-w-[42rem] whitespace-pre-wrap text-pretty break-words text-[1.0625rem] leading-7">{children}</div>;
}

/** Where the last sentence of a stretch of an answer begins: it is the one that the number after it belongs to. */
function lastSentence(text: string): number {
  const before = [...text.matchAll(/[.!?…]["”’)]?\s+(?=\S)/g)].at(-1);
  return before ? before.index + before[0].length : text.search(/\S/);
}

/** The answer with each "[1]" turned into a small number that shows passage 1. What `lit` is cited for is marked. */
export function CitedAnswer({ answer, sources, onCite, lit }: { answer: string; sources: RetrievalResult[]; onCite?: (passage: number) => void; lit?: number | null }) {
  const from = (passage: RetrievalResult) => (isGone(passage) ? whyGone(passage).toLowerCase() : `from ${fileTitle(passage.document_name)}`);
  const parts = splitCitations(answer, sources.length);
  /** Whether the words at `i` are followed by the number that is lit, alone or among others. */
  const backs = (i: number): boolean => {
    if (!lit) return false;
    for (let next = i + 1; typeof parts[next] === "number"; next++) if (parts[next] === lit) return true;
    return false;
  };
  return (
    <AnswerText>
      {parts.map((part, i) => {
        if (typeof part === "string") {
          const at = backs(i) ? lastSentence(part) : -1;
          return at < 0 ? part : <React.Fragment key={i}>{part.slice(0, at)}<span className="rounded-[0.1875rem] bg-marker text-marker-fg [box-decoration-break:clone]">{part.slice(at)}</span></React.Fragment>;
        }
        return <RefMark key={i} sup n={part} lit={lit === part} onClick={() => onCite?.(part)} label={`Passage ${part}, ${from(sources[part - 1])}`} className={typeof parts[i - 1] === "number" ? "!ms-1" : undefined} />;
      })}
    </AnswerText>
  );
}

/** The server says by the second how long it is, and the wait can be another. */
const waiting = (seconds: number): string => `Waiting for the chat model, ${seconds >= 1 ? `about ${formatNumber(Math.round(seconds))} s` : "a moment"}`;

/** The answer to the last question, whatever became of it: being written, written, stopped, failed. */
export function AnswerBody({ onCite, lit }: { onCite: (passage: number) => void; lit: number | null }) {
  const { asked, answer, passages } = useAsk();
  if (!asked) return null;
  if (asked.mode === "passages") {
    if (passages.busy) return <Thinking text="Looking through your files" />;
    if (passages.error) return <ErrorBox title="Your files could not be searched" error={passages.error} />;
    return <AnswerText>{passages.results?.length ? `${plural(passages.results.length, "passage")} matched.` : "Nothing matched. Try other words."}</AnswerText>;
  }
  if (answer.state === "error") return <Problem message={answer.errorMessage ?? ""} found={answer.sources.length} step={answer.steps?.answer} />;
  if (answer.asksAgainAt) return <WaitsItsTurn at={answer.asksAgainAt} />;
  if (answer.answer) return <CitedAnswer answer={answer.answer} sources={answer.sources} onCite={onCite} lit={lit} />;
  if (answer.state === "streaming") return <Thinking stops text={answer.waitsFor != null ? waiting(answer.waitsFor) : answer.sources.length ? "Writing the answer" : "Looking through your files"} />;
  return <p className="text-[1.0625rem] text-fg-muted">{answer.cutOff ? "The connection broke before the answer began." : "Stopped."}</p>;
}

/** Under the answer: that it stops early, that it is not kept, that nothing more can be asked of its file, or the way to ask again. */
export function AnswerNotes() {
  const { asked, answer, passages, busy, thread, fileGone, onlyHere } = useAsk();
  if (!asked || busy) return null;
  const done = isWritten({ asked, answer });
  return (
    <div className="mt-3 max-w-[42rem] space-y-3 text-[0.9375rem] leading-[1.4375rem] text-fg-muted empty:hidden">
      {/* It failed, or was stopped before its first word. A search that found nothing did what it could. */}
      {!done && !passages.results && <AskAgain turn={thread.length} />}
      {done && answer.cutShort && <p>{STOPS_EARLY[answer.cutShort]}{answer.cutShort === "room" && !fileGone && " Ask about the part you still need."}</p>}
      {onlyHere && <p>This browser could not store this conversation, and it has not reached your account yet. Until it does, it is gone when you reload or close the page.{done && " Copy the answer if you need it."}</p>}
      {done && fileGone && <p>The file it looked in has been deleted, so it can’t be followed up.</p>}
      <Unmade files={notMadeOf(asked.mode === "answer" ? answer.steps : passages.steps)} />
    </div>
  );
}

/** Whether there is an answer to read, copy and follow up. */
export const isWritten = ({ asked, answer }: Pick<ReturnType<typeof useAsk>, "asked" | "answer">): boolean => asked?.mode === "answer" && answer.state === "done" && !!answer.answer;

/** The last line of an answer: where it was found, how long that took, and its words to take along. */
export function AnswerFoot({ files }: { files: number }) {
  const { asked, answer, busy, library, conversation } = useAsk();
  if (!asked) return null;
  const done = isWritten({ asked, answer });
  // A file deleted since is still named, from what was saved with the conversation.
  const onlyIn = asked.lookIn && (library?.find((d) => d.doc_id === asked.lookIn)?.document_name ?? conversation?.lookIn?.name);
  const where = onlyIn ? `Looked in ${fileTitle(onlyIn)} only` : files ? `Found in ${plural(files, "file")}` : null;
  const took = answer.metrics && !busy && asked.mode === "answer";
  const pipeline = conversation?.turns.at(-1)?.pipeline;
  if (!where && !done && !took && (busy || !pipeline)) return null;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-fg-muted">
      {done && <CopyButton text={answer.answer} />}
      {where && <p>{where}</p>}
      <Through pipeline={pipeline} />
      {took && (done && answer.spent ? <Spent spent={answer.spent} metrics={answer.metrics!} /> : <Took metrics={answer.metrics!} written={done} />)}
    </div>
  );
}

/** How long it took. Of an answer that was not written it says only what was found: that part worked. */
function Took({ metrics, written }: { metrics: AskMetrics; written: boolean }) {
  const { total_time_ms, retrieval_time_ms, generation_time_ms, num_context_docs } = metrics;
  if (!written && !num_context_docs) return null;
  const [passages, total, finding, writing] = [plural(num_context_docs, "passage"), ...[total_time_ms, retrieval_time_ms, generation_time_ms].map(formatTime)];
  if (!written) return <p className="tabular-nums">Found {passages} in {finding}</p>;
  return (
    <p className="tabular-nums">
      <Popover
        title="How long it took"
        trigger={<button type="button" aria-label={`${total}, what these times are`} className="link relative text-fg before:absolute before:-inset-x-2 before:-inset-y-3">{total}</button>}
      >
        <Facts rows={[["Finding the passages", finding], ["Writing the answer", writing], ["In all", total]]} />
      </Popover>
      {` · found ${passages} in ${finding} · wrote in ${writing}`}
    </p>
  );
}

/** `stops`: there is a button beside the box that ends it. A line that broke without a word looks like a slow model, and only the person can tell. */
function Thinking({ text, stops }: { text: string; stops?: boolean }) {
  const long = useLong(text);
  return (
    <div className="max-w-[42rem] space-y-3">
      <p className="text-[1.0625rem] text-fg-muted">{text}</p>
      <div className="waiting h-3.5 w-11/12 !rounded-sm" /><div className="waiting h-3.5 w-8/12 !rounded-sm" />
      {long && <p className="text-sm text-fg-muted">This takes longer than usual.{stops && " You can wait, or press Stop and ask again."}</p>}
    </div>
  );
}

/**
 * What the server says of its own chat model, by the code it gives: with the steps of this answer, or else in how it is set
 * up. That is asked for again, since the model may have stopped after it was last read.
 */
function useNoModel(step: AnswerStep | undefined): SetupReason | null {
  const { setup, reload } = useSetup();
  const old = React.useRef(setup !== null);
  React.useEffect(() => { if (old.current) reload(); }, [reload]);
  if (step?.reason === "no_chat_model" || step?.reason === "chat_model_not_in_use" || step?.reason === "not_offered_here") return step.reason;
  return setup?.left_out.find((left) => left.step === "answer")?.reason ?? null;
}

/** The cause first, in the provider's own words, and then which part did work: a search can succeed when the chat model fails. */
function Problem({ message, found, step }: { message: string; found: number; step: AnswerStep | undefined }) {
  const isAdmin = useAuth().user?.is_admin;
  const why = useNoModel(step);
  const notSetUp = why === "no_chat_model";
  // Nothing went wrong, and nobody here can change it: said as calmly as that no model is set up.
  const notHere = why === "not_offered_here";
  return (
    // Why the model did not answer can come a moment later. Only that is then said, and not all of it once more.
    <div role="alert" aria-atomic={false} className="grid max-w-[42rem] grid-cols-[auto_minmax(0,1fr)] gap-x-3">
      <span aria-hidden="true" className={cn("grid h-8 place-items-center text-2xl", notSetUp || notHere ? "text-fg-muted" : "text-danger")}><ProblemIcon /></span>
      <div className="space-y-1.5 text-[1.0625rem] leading-7">
        <p className="font-display text-[1.375rem] leading-8">{notSetUp ? "Written answers aren’t switched on yet." : notHere ? "No written answer here." : "The answer couldn’t be written."}</p>
        <p className="break-words">
          {!notSetUp && message && <>{step?.ran && "The chat model did not answer. "}<span>{message}</span> </>}
          {found > 0 && <span>Your files were searched, and the {found === 1 ? "passage" : "passages"} found {found === 1 ? "is" : "are"} below.</span>}
        </p>
        {why === "not_running" && (isAdmin
          ? <p>Start Ollama with <code className="font-mono text-base">ollama serve</code>, or choose another model.</p>
          : <p>The chat model on this server isn’t running. Whoever runs the server can start it.</p>)}
        {notHere ? null : isAdmin ? <Link href="/settings" className="link inline-block">{why === "chat_model_not_in_use" ? "See why in Settings" : "Choose a chat model"}</Link> : notSetUp && <p>The admin can switch them on in Settings.</p>}
      </div>
    </div>
  );
}
