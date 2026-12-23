"use client";

import * as React from "react";
import Link from "next/link";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { ArrowUpIcon, CopyIcon, FileIcon } from "@/components/ui/icons";
import { fileTitle } from "@/components/files/FileCover";
import type { RetrievalResult } from "@/lib/api";
import { useAsk } from "@/lib/ask/AskContext";
import { useAuth } from "@/lib/auth/AuthContext";
import type { CutShort } from "@/lib/hooks/useStreamingAsk";
import { HEADING_ID } from "./heading";
import { splitCitations } from "@/lib/utils/citations";
import { isGone } from "@/lib/utils/evidence";
import { formatLatencyMs, plural } from "@/lib/utils/format";

/** Said under an answer that stops early: its words alone read as if they were all of it. */
export const STOPS_EARLY: Record<CutShort, string> = {
  room: "The model ran out of room, so this answer stops early.",
  stopped: "This answer was stopped before it was finished.",
};

/** dir="auto" lets Arabic and Hebrew read the right way round. */
export function AnswerText({ children, long }: { children: React.ReactNode; long?: boolean }) {
  return <div dir="auto" className={long ? "whitespace-pre-wrap break-words text-[1.3125rem] font-medium leading-relaxed" : "whitespace-pre-wrap break-words text-[1.75rem] font-bold leading-[1.25] tracking-[-0.02em]"}>{children}</div>;
}

/** The answer with each "[1]" turned into a button that shows passage 1. */
export function CitedAnswer({ answer, sources, onCite }: { answer: string; sources: RetrievalResult[]; onCite?: (passage: number) => void }) {
  const from = (passage: RetrievalResult) => (isGone(passage) ? "no longer in your files" : `from ${fileTitle(passage.document_name)}`);
  return (
    <AnswerText long={answer.length > 140}>
      {splitCitations(answer, sources.length).map((part, i) => typeof part === "string" ? part : (
        <button
          key={i} type="button" onClick={() => onCite?.(part)}
          aria-label={`Passage ${part}, ${from(sources[part - 1])}`} title={isGone(sources[part - 1]) ? undefined : fileTitle(sources[part - 1].document_name)}
          className="ml-1 inline-flex h-6 min-w-6 -translate-y-[0.12em] items-center justify-center rounded-full bg-accent-soft px-1.5 align-middle text-[0.8125rem] font-bold leading-none tracking-normal text-accent-text transition-colors hover:bg-accent-text hover:text-accent-soft"
        >
          {part}
        </button>
      ))}
    </AnswerText>
  );
}

export function AnswerCard({ files, onCite }: { files: number; onCite?: (passage: number) => void }) {
  const { asked, answer, passages, library, clear, conversation, fileGone } = useAsk();
  const [copied, setCopied] = React.useState(false);
  React.useEffect(() => setCopied(false), [asked?.question]);
  if (!asked) return null;
  // A file deleted since is still named, from what was saved with the conversation.
  const onlyIn = asked.lookIn && (library?.find((d) => d.doc_id === asked.lookIn)?.document_name ?? conversation?.lookIn?.name);
  const tag = onlyIn ? `Looked in ${fileTitle(onlyIn)} only` : files ? `Found in ${plural(files, "file")}` : null;
  // A follow-up such as "and for pets?" is searched for in a fuller wording.
  const searchedFor = answer.searchQuery && answer.searchQuery.trim().toLowerCase() !== asked.question.trim().toLowerCase() ? answer.searchQuery : null;

  let body: React.ReactNode;
  if (asked.mode === "passages") {
    body = passages.busy ? <Thinking text="Looking through your files" />
      : passages.error ? <ErrorBox error={passages.error} />
      : <AnswerText>{passages.results?.length ? `${plural(passages.results.length, "passage")} matched.` : "Nothing matched. Try other words."}</AnswerText>;
  } else if (answer.state === "error") {
    body = <Problem message={answer.errorMessage ?? ""} found={answer.sources.length} />;
  } else if (answer.answer) {
    body = <CitedAnswer answer={answer.answer} sources={answer.sources} onCite={onCite} />;
  } else if (answer.state === "streaming") {
    body = <Thinking text={answer.sources.length ? "Writing the answer" : "Looking through your files"} />;
  } else {
    body = <p className="text-xl text-fg-muted">Stopped.</p>;
  }

  const done = asked.mode === "answer" && answer.state === "done" && !!answer.answer;
  return (
    <section aria-live="polite" className="rounded-panel border border-border bg-surface p-6 shadow-card sm:p-8">
      <h1 id={HEADING_ID} tabIndex={-1} dir="auto" className="text-lg text-fg-muted">{asked.question}</h1>
      {searchedFor && <p dir="auto" className="mt-1 text-sm text-fg-muted">Searched for “{searchedFor}”</p>}
      {tag ? <p className="my-4 inline-flex items-center gap-2 rounded-full bg-accent-soft px-3 py-1 text-sm font-bold text-accent-text"><FileIcon />{tag}</p> : <div className="h-4" />}
      {body}
      {done && answer.cutShort && (
        <p className="mt-4 text-fg-muted">{STOPS_EARLY[answer.cutShort]}{answer.cutShort === "room" && !fileGone && " Ask about the part you still need."}</p>
      )}
      {done && (fileGone
        ? <p className="mt-6 text-fg-muted">The file it looked in has been deleted, so it can’t be followed up.</p>
        : <FollowUp />)}
      <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-border pt-5">
        {answer.state === "streaming" && <button type="button" className="chip" onClick={answer.cancel}>Stop</button>}
        {done && (
          <button type="button" className="chip" onClick={() => { void navigator.clipboard?.writeText(answer.answer); setCopied(true); }}>
            <CopyIcon />{copied ? "Copied" : "Copy"}
          </button>
        )}
        {answer.state !== "streaming" && !passages.busy && <button type="button" className="chip" onClick={clear}>New question</button>}
        {answer.metrics && answer.state !== "streaming" && asked.mode === "answer" && (
          <p className="ml-auto text-sm text-fg-muted" title="Total, finding passages, writing the answer">
            {formatLatencyMs(answer.metrics.total_time_ms)} · found {plural(answer.metrics.num_context_docs, "passage")} in {formatLatencyMs(answer.metrics.retrieval_time_ms)} · wrote in {formatLatencyMs(answer.metrics.generation_time_ms)}
          </p>
        )}
      </div>
    </section>
  );
}

/** Keep the conversation going: the next question is read in the light of the answers so far. */
function FollowUp() {
  const { followUp, busy } = useAsk();
  const [text, setText] = React.useState("");
  return (
    <form
      onSubmit={(e) => { e.preventDefault(); if (text.trim()) { followUp(text); setText(""); } }}
      className="mt-6 flex items-center gap-2 rounded-full bg-sunken py-1.5 pl-5 pr-1.5 focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-fg"
    >
      <label htmlFor="follow-up" className="sr-only">Ask a follow-up</label>
      <input
        id="follow-up" value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask a follow-up" dir="auto" autoComplete="off" enterKeyHint="send"
        className="min-w-0 flex-1 bg-transparent py-2 text-base text-fg placeholder:text-fg-muted focus:outline-none"
      />
      <button type="submit" disabled={busy || !text.trim()} aria-label="Ask the follow-up" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-ink text-ink-fg transition-opacity disabled:opacity-40">
        <ArrowUpIcon />
      </button>
    </form>
  );
}

function Thinking({ text }: { text: string }) {
  return (
    <div role="status" className="space-y-3">
      <p className="text-xl text-fg-muted">{text}</p>
      <div className="waiting h-4 w-11/12" /><div className="waiting h-4 w-8/12" />
    </div>
  );
}

/** Search can succeed when the chat model fails, so say which part worked and what to do. */
function Problem({ message, found }: { message: string; found: number }) {
  const isAdmin = useAuth().user?.is_admin;
  const notSetUp = /no chat model is set up/i.test(message);
  // Only Ollama's own "not reachable": a hosted provider that cannot be reached, or
  // that stopped partway, says so in its own words, and those must not be hidden.
  const localModelDown = /ollama not reachable/i.test(message);
  return (
    <div role="alert" className="space-y-2">
      <p className="text-[1.5rem] font-bold leading-tight tracking-[-0.02em]">{notSetUp ? "Written answers aren’t switched on yet." : "The answer couldn’t be written."}</p>
      {found > 0 && <p className="text-lg">The closest passage is below.</p>}
      {localModelDown && (isAdmin
        ? <p>Start Ollama with <code className="font-mono">ollama serve</code>, or choose another model.</p>
        : <p className="text-fg-muted">The chat model on this server isn’t running. Whoever runs the server can start it.</p>)}
      {!notSetUp && !localModelDown && message && <p className="break-words text-fg-muted">{message}</p>}
      {isAdmin ? <Link href="/settings" className="link inline-block">Choose a chat model</Link> : notSetUp && <p className="text-fg-muted">The admin can switch them on in Settings.</p>}
    </div>
  );
}
