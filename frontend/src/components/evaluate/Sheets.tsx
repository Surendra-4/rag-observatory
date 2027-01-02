"use client";

import * as React from "react";
import Link from "next/link";
import { Button, buttonClass } from "@/components/ui/Button";
import { FormError } from "@/components/ui/FormError";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import type { TestQuestion } from "@/lib/api/evaluate";
import { useAsk } from "@/lib/ask/AskContext";
import { newId } from "@/lib/ask/conversations";
import { room, type Way } from "@/lib/evaluate/room";
import { AskedForm } from "./AskedForm";
import { ImportForm } from "./ImportForm";
import { NotSaved } from "./NotSaved";
import { draftOf, EMPTY, isEmpty, lacks, QuestionForm, questionOf, type Draft } from "./QuestionForm";
import { useRoom } from "./useRoom";

/** Which sheet is open, and with "by_hand" which question is changed in it. */
export type Opened = { way: Exclude<Way, "suggested">; question?: TestQuestion };

/** The sheets in which test questions are made. Each is a task of its own; the room behind it stays as it was. */
export function Sheets({ opened, onClose }: { opened: Opened | null; onClose: () => void }) {
  const close = () => { room.settle(); onClose(); };
  return (
    <>
      <QuestionSheet open={opened?.way === "by_hand"} question={opened?.question ?? null} onClose={close} />
      <AskedForm open={opened?.way === "asked_before"} onClose={close} />
      <ImportForm open={opened?.way === "imported"} onClose={close} />
    </>
  );
}

function QuestionSheet({ open, question, onClose }: { open: boolean; question: TestQuestion | null; onClose: () => void }) {
  const { saving } = useRoom();
  const { library } = useAsk();
  const say = useToast();
  /** What was begun and not saved, by the id of the question, or "new". It is here again when the sheet is opened again. */
  const [drafts, setDrafts] = React.useState<Readonly<Record<string, Draft>>>({});
  const [refusal, setRefusal] = React.useState<string | null>(null);
  const top = React.useRef<HTMLDivElement>(null);
  const firstField = React.useRef<HTMLSelectElement>(null);
  const key = question?.id ?? "new";
  const draft = drafts[key] ?? (question ? draftOf(question) : EMPTY);
  const change = (to: (draft: Draft) => Draft) => { setRefusal(null); setDrafts((all) => ({ ...all, [key]: to(all[key] ?? (question ? draftOf(question) : EMPTY)) })); };
  const forget = () => setDrafts(({ [key]: _, ...others }) => others);
  const files = library ?? [];

  const done = (another: boolean) => {
    forget();
    say(question ? "Question changed" : "Question saved");
    // The next one is mostly about the same file.
    if (another) { setDrafts((all) => ({ ...all, new: { ...EMPTY, file: draft.file } })); top.current?.querySelector("textarea")?.focus(); } else onClose();
  };
  const save = async (another: boolean) => {
    const missing = lacks(draft);
    if (missing) return setRefusal(missing);
    if (await room.keepQuestion(questionOf(question?.id ?? newId(), draft), question ? undefined : "by_hand")) done(another);
  };

  return (
    <Sheet
      open={open} onClose={onClose} title={question ? "Change this question" : "A test question"} description="A question whose answer you know, and the words that hold it."
      footer={files.length > 0 && (
        <>
          <NotSaved onSaved={() => done(false)} />
          {refusal && <div className="mb-4"><FormError id="question-refusal">{refusal}</FormError></div>}
          <div className="flex flex-wrap items-center gap-3">
            <Button loading={saving} onClick={() => void save(false)}>Save question</Button>
            {!question && <Button variant="secondary" disabled={saving} onClick={() => void save(true)}>Save and write another</Button>}
            {!isEmpty(draft) && drafts[key] && <Button variant="ghost" disabled={saving} onClick={() => { forget(); setRefusal(null); }}>{question ? "Take back my changes" : "Start over"}</Button>}
          </div>
        </>
      )}
    >
      {open && (files.length ? <div ref={top}><QuestionForm draft={draft} onDraft={change} files={files} firstField={firstField} noQuestion={!!refusal && !draft.question.trim() && "question-refusal"} /></div> : <NoFiles />)}
    </Sheet>
  );
}

/** A test question is about a file. */
export const NoFiles = () => (
  <div>
    <p className="max-w-[50ch] text-pretty">A test question is about your own files, and you have none yet.</p>
    <Link href="/files" className={buttonClass({}, "mt-5")}>Add a file</Link>
  </div>
);
