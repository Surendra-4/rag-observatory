"use client";

import * as React from "react";
import { FilesProblem } from "@/components/files/FilesProblem";
import { useLookIn } from "@/components/search/AppSearch";
import { ArrowUpIcon, ChevronIcon, StopIcon } from "@/components/ui/icons";
import { SegmentedControl, type Segment } from "@/components/ui/SegmentedControl";
import { COUNTS, useAsk, type Mode } from "@/lib/ask/AskContext";
import { roomFor } from "@/lib/ask/question";
import { cn } from "@/lib/utils/cn";
import { composing } from "@/lib/utils/composing";
import { isWritten } from "./AnswerCard";
import { QUESTION_ID } from "./heading";
import { Picked } from "./Picked";
import { PipelineChoice, PipelineNote } from "./PipelineChoice";
import { Elsewhere } from "./Side";
import { Length } from "./Length";

const MODES: Array<Segment<Mode>> = [{ value: "answer", label: "Answer" }, { value: "passages", label: "Passages only" }];

const LENGTH_ID = "start-question-length";

/**
 * The box at the foot of the conversation, and what the next question goes by. After an answer it takes a follow-up, which is
 * read in the light of the answers so far. Everywhere else, and for a search, it starts a new conversation. `lookIn`: with the
 * choice of files, where the column that has it is out of sight.
 */
export function Composer({ lookIn }: { lookIn: boolean }) {
  const { asked, answer, mode, draft, setDraft, ask, followUp, busy, fileGone, conversation } = useAsk();
  const [reply, setReply] = React.useState("");
  const box = React.useRef<HTMLTextAreaElement>(null);
  const follows = isWritten({ asked, answer }) && !fileGone && mode === "answer";
  // Before the first question, what is typed is the draft that the whole site shares. Later that is the question just asked.
  const [text, setText] = asked ? [reply, setReply] : [draft, setDraft];
  const open = conversation?.id;
  React.useEffect(() => setReply(""), [open]);

  // Ready to type in when the room opens on its start, which is known a moment after: the conversation that this tab had open
  // comes back once the page is there. Later the keyboard is where the person left it.
  const starts = React.useRef(!asked);
  React.useLayoutEffect(() => { starts.current = !asked; }, [asked]);
  React.useEffect(() => {
    const frame = window.requestAnimationFrame(() => { if (starts.current) box.current?.focus({ preventScroll: true }); });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  // As high as its text, up to a few lines.
  React.useLayoutEffect(() => {
    const field = box.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${Math.min(Math.max(field.scrollHeight, 44), 148)}px`;
  }, [text]);

  const room = roomFor("question", text);
  const send = () => {
    if (busy) return;
    if (!text.trim() || room.refusal) return box.current?.focus();
    if (follows) followUp(text);
    else ask(text);
    setReply("");
  };
  // While the answer is being written, what is typed waits for it.
  const prompt = mode === "passages" ? "Search your files" : follows || busy ? "Ask a follow-up" : asked ? "Ask a new question" : "Ask your files a question";
  return (
    <form onSubmit={(e) => { e.preventDefault(); send(); }} className="shrink-0 bg-bg px-3 pb-2.5 pt-2 max-[53.6875rem]:border-t max-[53.6875rem]:border-border sm:px-8 sm:pb-4">
      <div className="mx-auto max-w-[43.5rem]">
        <FilesProblem className="mb-3" />
        <div className={cn("flex items-end gap-2 rounded border bg-surface py-[0.3125rem] pe-[0.3125rem] ps-4 transition-colors focus-within:outline focus-within:outline-1", room.refusal ? "border-danger focus-within:outline-danger" : "border-border-strong focus-within:border-accent focus-within:outline-accent hover:border-fg-muted focus-within:hover:border-accent")}>
          <label htmlFor={QUESTION_ID} className="sr-only">{follows ? "Ask a follow-up" : "Question"}</label>
          <textarea
            ref={box} id={QUESTION_ID} rows={1} value={text} onChange={(e) => setText(e.target.value)} placeholder={prompt} dir="auto" autoComplete="off" enterKeyHint="send"
            aria-invalid={!!room.refusal || undefined} aria-describedby={room.count ? LENGTH_ID : undefined}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || composing(e)) return;
              e.preventDefault();
              send();
            }}
            className="h-11 min-w-0 flex-1 resize-none bg-transparent py-[0.5625rem] text-[1.0625rem] leading-[1.625rem] text-fg placeholder:text-fg-muted focus:outline-none"
          />
          {answer.state === "streaming" ? (
            <button
              type="button" onClick={(e) => { if (e.detail < 2) answer.cancel(); }} // the second half of a double click was meant for sending
              className="flex h-11 shrink-0 items-center gap-2 rounded border border-border-strong bg-surface px-4 text-[0.9375rem] font-semibold hover:border-fg hover:bg-surface-raised"
            >
              <StopIcon />Stop
            </button>
          ) : (
            <button
              // `disabled` would take the focus of whoever pressed it, and the keyboard would start again at the top. `send` takes nothing meanwhile.
              type="submit" aria-disabled={busy || undefined} aria-label={follows ? "Ask the follow-up" : "Ask"}
              className="grid h-11 w-[2.875rem] shrink-0 place-items-center rounded bg-accent text-xl text-accent-fg transition-colors hover:bg-accent-strong active:bg-accent-strong aria-disabled:cursor-progress"
            >
              {busy ? <span aria-hidden="true" className="h-5 w-5 animate-spin rounded-full border-2 border-current border-r-transparent" /> : <ArrowUpIcon />}
            </button>
          )}
        </div>
        <Length id={LENGTH_ID} {...room} className="mt-2" />
        <GoesBy lookIn={lookIn} />
        {/* Where an answer is asked for, always: a person must know what writes it. It never comes or goes, so the box stays where it is. */}
        <p className="mt-1.5 text-center text-xs text-fg-muted">Answers are written by AI and can be wrong. Check the passages.</p>
      </div>
    </form>
  );
}

/** Answer or passages only, how many passages, and where to look. */
function GoesBy({ lookIn }: { lookIn: boolean }) {
  const { mode, setMode, counts, picked, setCount, busy, pipelines: { inUse } } = useAsk();
  const { value, options, choose } = useLookIn();
  const numbers = COUNTS[mode].map((n) => ({ value: String(n), label: String(n) }));
  // A pipeline says itself how many it sends: its own number stands among the others, and to choose it is to leave it to the pipeline.
  const sent = inUse?.pipeline.sent;
  const own = sent && (sent.characters === null ? String(sent.count) : "By length");
  const read = own === undefined ? String(counts[mode]) : picked[mode] === undefined || String(picked[mode]) === own ? "" : String(picked[mode]);
  const amounts = own === undefined ? numbers : [{ value: "", label: own }, ...numbers.filter(({ label }) => label !== own)].sort((a, b) => (Number(a.label) || 0) - (Number(b.label) || 0));
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-fg-muted">
      <SegmentedControl label="What to show" options={MODES} value={mode} onChange={setMode} disabled={busy} />
      <Choice label="Passages to read" value={read} disabled={busy} onChoose={(n) => setCount(mode, n ? Number(n) : null)} options={amounts} />
      {lookIn && <Choice label="Look in" value={value} disabled={busy} onChoose={choose} options={options} />}
      <PipelineChoice />
      <PipelineNote />
      {lookIn && <Elsewhere className="w-full" />}
    </div>
  );
}

/** A choice of a few in a line of text: its name, and what is chosen. The browser's own picker opens. */
function Choice({ label, value, options, disabled, onChoose }: { label: string; value: string | number; options: Array<{ value: string; label: string }>; disabled: boolean; onChoose: (value: string) => void }) {
  return (
    <label className={cn("relative flex min-h-9 min-w-0 [@media(pointer:coarse)]:min-h-11 cursor-pointer items-center gap-1.5 rounded transition-colors hover:text-accent-text hover:[&>span]:text-accent-text focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent", disabled && "opacity-60")}>
      {label}
      <span className="flex min-w-0 items-center gap-1 font-semibold text-fg">
        <Picked className="max-w-[10rem]" shown={options.find((option) => option.value === String(value))?.label ?? ""} value={value} disabled={disabled} onChange={(e) => onChoose(e.target.value)}>
          {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </Picked>
        <ChevronIcon className="pointer-events-none shrink-0 text-xs text-fg-muted" />
      </span>
    </label>
  );
}
