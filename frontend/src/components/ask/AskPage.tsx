"use client";

import * as React from "react";
import Link from "next/link";
import { SourcePanel, type PassageFocus } from "@/components/citations/SourcePanel";
import { FileCard } from "@/components/files/FileCard";
import { FileCover, fileKind, fileTitle } from "@/components/files/FileCover";
import { IngestForm } from "@/components/ingest/IngestForm";
import { AppSearch } from "@/components/search/AppSearch";
import { AnswerCard, STOPS_EARLY } from "./AnswerCard";
import { ConversationList } from "./ConversationList";
import { HEADING_ID } from "./heading";
import { InterruptedCard } from "./InterruptedCard";
import { ChevronIcon } from "@/components/ui/icons";
import { COUNTS, useAsk, type EarlierTurn, type Mode } from "@/lib/ask/AskContext";
import { citedPassages, withoutCitations } from "@/lib/utils/citations";
import { cn } from "@/lib/utils/cn";
import { referenceFor } from "@/lib/utils/evidence";

const MODES: Array<[Mode, string]> = [["answer", "Answer"], ["passages", "Passages only"]];

/** Before a question: one big search bar and your files. After: the answer, and where it says so. */
export function AskPage() {
  const ctx = useAsk();
  const { asked, library } = ctx;
  const [focus, setFocus] = React.useState<PassageFocus | null>(null);
  React.useEffect(() => setFocus(null), [asked?.question]);

  if (!asked) {
    const listed = ctx.conversations.length > 0 || ctx.syncProblem;
    if (library?.length === 0) {
      return (
        <div className="mx-auto max-w-[40rem] py-16 sm:py-24">
          <h1 id={HEADING_ID} tabIndex={-1} className="text-[2.5rem] font-extrabold leading-tight tracking-[-0.035em] sm:text-5xl">Add your first file.</h1>
          <p className="mb-8 mt-3 text-xl text-fg-muted">Then ask it anything.</p>
          <IngestForm onAdded={ctx.refreshLibrary} />
          {listed && <div className="mt-16"><ConversationList /></div>}
        </div>
      );
    }
    return (
      <div className="pb-8">
        <div className="mx-auto max-w-[52rem] pb-14 pt-12 text-center sm:pt-20">
          <h1 id={HEADING_ID} tabIndex={-1} className="text-[2.5rem] font-extrabold leading-[1.05] tracking-[-0.035em] sm:text-[3.5rem]">What would you like to know?</h1>
          <div className="mt-8 text-left"><AppSearch size="hero" autoFocus id="start-question" /></div>
          <ModeSwitch className="mt-5 justify-center" />
        </div>
        {listed && <div className="mx-auto mb-16 max-w-[52rem]"><ConversationList /></div>}
        {library && <FilesRow />}
      </div>
    );
  }

  const passagesMode = asked.mode === "passages";
  const sources = passagesMode ? ctx.passages.results ?? [] : ctx.answer.sources;
  const busy = ctx.busy;
  // An answer that failed partway is not shown, so it must not choose what gets marked either.
  const written = ctx.answer.state === "error" ? "" : ctx.answer.answer;
  const reference = passagesMode ? asked.question : referenceFor(asked.question, withoutCitations(written), sources);
  const used = new Set(sources.map((s) => s.doc_id));
  return (
    <div className="grid grid-cols-1 gap-x-12 gap-y-10 pt-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="min-w-0 space-y-8">
        <ModeSwitch />
        {ctx.thread.length > 0 && (
          <section aria-label="Earlier in this conversation" className="space-y-2">
            {ctx.thread.map((turn, i) => <Earlier key={i} turn={turn} />)}
          </section>
        )}
        {ctx.unfinished ? <InterruptedCard /> : <AnswerCard files={used.size} onCite={(passage) => setFocus({ passage, at: Date.now() })} />}
        {(sources.length > 0 || busy) && (
          <section aria-labelledby="sources">
            <h2 id="sources" className="mb-4 text-xl font-extrabold tracking-[-0.01em]">{passagesMode ? "Passages" : "Where it says so"}</h2>
            {busy ? (
              <div className="grid gap-4 sm:grid-cols-2"><div className="waiting h-64 rounded-card" /><div className="waiting h-64 rounded-card" /></div>
            ) : (
              <SourcePanel
                key={asked.question} sources={sources} showAll={passagesMode} reference={reference} focus={focus}
                cited={passagesMode ? undefined : citedPassages(written, sources.length)}
              />
            )}
          </section>
        )}
      </div>
      <aside className="space-y-10">
        {library && library.length > 0 && (
          <section aria-labelledby="looked">
            <div className="mb-3 flex items-baseline justify-between">
              <h2 id="looked" className="text-lg font-extrabold">Files it looked in</h2>
              <Link href="/library" className="text-sm font-semibold text-fg-muted underline-offset-4 hover:underline">See all {library.length}</Link>
            </div>
            <ul className="space-y-1">
              {ctx.fileGone && <GoneFile name={ctx.conversation?.lookIn?.name} />}
              {(asked.lookIn ? library.filter((d) => d.doc_id === asked.lookIn) : [...library].sort((a, b) => Number(used.has(b.doc_id)) - Number(used.has(a.doc_id))).slice(0, 6)).map((d) => (
                <li key={d.doc_id} className={cn("flex items-center gap-3 rounded-card p-2", used.has(d.doc_id) && "bg-surface-raised")}>
                  <span className="w-14 shrink-0 overflow-hidden rounded-lg"><FileCover name={d.document_name} /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-bold"><bdi dir="auto">{fileTitle(d.document_name)}</bdi></span>
                    <span className="text-sm text-fg-muted">{fileKind(d.document_name).label}</span>
                  </span>
                  {used.has(d.doc_id) && <span className="shrink-0 rounded-full bg-accent-soft px-2.5 py-0.5 text-sm font-bold text-accent-text">Used</span>}
                </li>
              ))}
            </ul>
          </section>
        )}
        <ConversationList beside />
      </aside>
    </div>
  );
}

/** The file a saved conversation looked in, after it was deleted. */
function GoneFile({ name }: { name: string | null | undefined }) {
  return (
    <li className="flex items-center gap-3 rounded-card p-2">
      <span className="w-14 shrink-0 overflow-hidden rounded-lg"><FileCover name={name} /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-bold"><bdi dir="auto">{fileTitle(name)}</bdi></span>
        <span className="text-sm text-fg-muted">No longer in your files</span>
      </span>
    </li>
  );
}

/** A question already answered in this conversation: there to glance back at, out of the way otherwise. */
function Earlier({ turn }: { turn: EarlierTurn }) {
  const [open, setOpen] = React.useState(false);
  return (
    <div className="rounded-card bg-surface-raised px-5 py-4">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-start justify-between gap-4 rounded text-left">
        <span dir="auto" className="font-bold">{turn.question}</span>
        <ChevronIcon className={cn("mt-1 text-fg-muted transition-transform", open && "rotate-180")} />
      </button>
      <p dir="auto" className={cn("mt-1 whitespace-pre-wrap break-words text-fg-muted", !open && "line-clamp-2")}>{withoutCitations(turn.answer)}</p>
      {turn.cutShort && <p className="mt-1 text-sm text-fg-muted">{STOPS_EARLY[turn.cutShort]}</p>}
    </div>
  );
}

/** Answer or passages only, and how many passages. */
function ModeSwitch({ className }: { className?: string }) {
  const { mode, setMode, counts, setCount, busy } = useAsk();
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      <div role="radiogroup" aria-label="What to show" className="flex gap-2">
        {MODES.map(([id, label]) => (
          <button key={id} type="button" role="radio" aria-checked={mode === id} aria-pressed={mode === id} disabled={busy} onClick={() => setMode(id)} className="chip">{label}</button>
        ))}
      </div>
      <label className="chip cursor-pointer pr-2 font-semibold">
        {mode === "answer" ? "Passages to read" : "Passages to show"}
        <select
          value={counts[mode]} disabled={busy} onChange={(e) => setCount(mode, Number(e.target.value))}
          className="cursor-pointer rounded-full bg-sunken px-2.5 py-1 font-bold focus:outline-none"
        >
          {COUNTS[mode].map((n) => <option key={n}>{n}</option>)}
        </select>
      </label>
    </div>
  );
}

function FilesRow() {
  const { library, setLookIn } = useAsk();
  const files = library ?? [];
  return (
    <section aria-labelledby="your-files">
      <div className="mb-5 flex items-baseline justify-between">
        <h2 id="your-files" className="text-2xl font-extrabold tracking-[-0.02em]">Your files</h2>
        <Link href="/library" className="font-semibold underline-offset-4 hover:underline">See all {files.length}</Link>
      </div>
      <div className="grid grid-cols-2 gap-6 md:grid-cols-4">
        {files.slice(0, 4).map((d) => (
          <FileCard key={d.doc_id} name={d.document_name} onAsk={() => { setLookIn(d.doc_id); document.getElementById("start-question")?.focus(); }} />
        ))}
      </div>
    </section>
  );
}


