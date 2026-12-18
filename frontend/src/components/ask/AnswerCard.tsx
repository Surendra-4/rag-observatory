"use client";

import * as React from "react";
import Link from "next/link";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { CopyIcon, FileIcon } from "@/components/ui/icons";
import { fileTitle } from "@/components/files/FileCover";
import { useAsk } from "@/lib/ask/AskContext";
import { useAuth } from "@/lib/auth/AuthContext";
import { formatLatencyMs, plural } from "@/lib/utils/format";

/** dir="auto" lets Arabic and Hebrew read the right way round. */
export function AnswerText({ children, long }: { children: React.ReactNode; long?: boolean }) {
  return <div dir="auto" className={long ? "whitespace-pre-wrap break-words text-[1.3125rem] font-medium leading-relaxed" : "whitespace-pre-wrap break-words text-[1.75rem] font-bold leading-[1.25] tracking-[-0.02em]"}>{children}</div>;
}

export function AnswerCard({ files }: { files: number }) {
  const { asked, answer, passages, library, clear } = useAsk();
  const [copied, setCopied] = React.useState(false);
  if (!asked) return null;
  const onlyIn = asked.lookIn && library?.find((d) => d.doc_id === asked.lookIn)?.document_name;
  const tag = onlyIn ? `Looked in ${fileTitle(onlyIn)} only` : files ? `Found in ${plural(files, "file")}` : null;

  let body: React.ReactNode;
  if (asked.mode === "passages") {
    body = passages.busy ? <Thinking text="Looking through your files" />
      : passages.error ? <ErrorBox error={passages.error} />
      : <AnswerText>{passages.results?.length ? `${plural(passages.results.length, "passage")} matched.` : "Nothing matched. Try other words."}</AnswerText>;
  } else if (answer.state === "error") {
    body = <Problem message={answer.errorMessage ?? ""} found={answer.sources.length} />;
  } else if (answer.answer) {
    body = <AnswerText long={answer.answer.length > 140}>{answer.answer}</AnswerText>;
  } else if (answer.state === "streaming") {
    body = <Thinking text={answer.sources.length ? "Writing the answer" : "Looking through your files"} />;
  } else {
    body = <p className="text-xl text-fg-muted">Stopped.</p>;
  }

  const done = asked.mode === "answer" && answer.state === "done" && !!answer.answer;
  return (
    <section aria-live="polite" className="rounded-panel border border-border bg-surface p-6 shadow-card sm:p-8">
      <h1 dir="auto" className="mb-4 text-lg text-fg-muted">{asked.question}</h1>
      {tag && <p className="mb-4 inline-flex items-center gap-2 rounded-full bg-accent-soft px-3 py-1 text-sm font-bold text-accent-text"><FileIcon />{tag}</p>}
      {body}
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
  const localModelDown = /11434|ollama|connection refused|unreachable|max retries/i.test(message);
  return (
    <div role="alert" className="space-y-2">
      <p className="text-[1.5rem] font-bold leading-tight tracking-[-0.02em]">{notSetUp ? "Written answers aren’t switched on yet." : "The answer couldn’t be written."}</p>
      {found > 0 && <p className="text-lg">The closest passage is below.</p>}
      {localModelDown && <p>Start Ollama with <code className="font-mono">ollama serve</code>, or choose another model.</p>}
      {!notSetUp && !localModelDown && message && <p className="break-words text-fg-muted">{message}</p>}
      {isAdmin ? <Link href="/settings" className="link inline-block">Choose a chat model</Link> : notSetUp && <p className="text-fg-muted">The admin can switch them on in Settings.</p>}
    </div>
  );
}
