"use client";

import Link from "next/link";
import { flushSync } from "react-dom";
import { FileName } from "@/components/files/FileName";
import { useLookIn } from "@/components/search/AppSearch";
import { Button } from "@/components/ui/Button";
import { PlusIcon } from "@/components/ui/icons";
import { useAsk } from "@/lib/ask/AskContext";
import { cn } from "@/lib/utils/cn";
import { plural } from "@/lib/utils/format";
import { ConversationList } from "./ConversationList";
import { QUESTION_ID } from "./heading";
import { Passages } from "@/components/learn/words";

/** Leaves the conversation on screen, which stays in the list, for the box where the next one starts. */
export function NewQuestion({ onPressed, className }: { onPressed?: () => void; className?: string }) {
  const { clear, busy } = useAsk();
  const startOver = () => {
    flushSync(() => { clear(); onPressed?.(); });
    document.getElementById(QUESTION_ID)?.focus();
  };
  return (
    <Button variant="secondary" onClick={startOver} disabled={busy} className={className}><PlusIcon />New question</Button>
  );
}

/** The left column: a new question, the conversations kept with the account, and what is searched. */
export function Side({ onDone }: { onDone?: () => void }) {
  const { asked, library } = useAsk();
  const nothingToAsk = !asked && library?.length === 0;
  return (
    <>
      {!nothingToAsk && <NewQuestion onPressed={onDone} className="mx-5 mt-[1.125rem]" />}
      <ConversationList onOpened={onDone} />
      {!nothingToAsk && <Library />}
    </>
  );
}

/** Said beside "Look in" where the conversation on screen, and a follow-up in it, looks somewhere else. */
export function Elsewhere({ className }: { className?: string }) {
  const { conversation, fileGone, lookIn } = useAsk();
  if (!conversation || fileGone || (conversation.lookIn?.id ?? null) === lookIn) return null;
  return <p className={cn("leading-snug", className)}>For your next new question. This conversation looks in {conversation.lookIn ? <FileName name={conversation.lookIn.name} /> : "all files"}.</p>;
}

/** Which files the next new question looks in, and the way to another choice. A conversation keeps to its own. */
function Library() {
  const { library, busy } = useAsk();
  const { value, options, choose } = useLookIn();
  const one = library?.find((d) => d.doc_id === value);
  const passages = (one ? [one] : library ?? []).reduce((sum, d) => sum + d.chunk_count, 0);
  return (
    <div className="mx-5 mt-auto shrink-0 border-t border-border pb-5 pt-3.5 text-sm text-fg-muted">
      <p>Look in</p>
      <div className="relative flex items-baseline justify-between gap-3 rounded text-[0.96875rem] focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent">
        <strong className="min-w-0 truncate font-semibold text-fg">{one ? <FileName name={one.document_name} oneLine /> : options.find((o) => o.value === value)?.label}</strong>
        <span aria-hidden="true" className="link">Change</span>
        {/* The real control, laid over the line so that the browser's own picker opens. */}
        <select aria-label="Look in" value={value} disabled={busy} onChange={(e) => choose(e.target.value)} className="absolute -inset-y-2.5 inset-x-0 w-full cursor-pointer text-base opacity-0 disabled:cursor-not-allowed">
          {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </div>
      {library && <p className="tabular-nums">{one ? <Passages n={passages} /> : <><Link href="/files" className="underline underline-offset-4 hover:text-fg">{plural(library.length, "file")}</Link>, <Passages n={passages} /></>}</p>}
      <Elsewhere className="mt-1.5" />
    </div>
  );
}
