"use client";

import * as React from "react";
import { Checkbox } from "@/components/ui/Checkbox";
import { Button } from "@/components/ui/Button";
import { Field, Input, Textarea } from "@/components/ui/Input";
import { IconButton } from "@/components/ui/IconButton";
import { TrashIcon } from "@/components/ui/icons";
import { Select } from "@/components/ui/Select";
import { FileName } from "@/components/files/FileName";
import { fileTitle } from "@/components/files/kinds";
import { evaluateApi, type DocumentSummary } from "@/lib/api";
import type { Mark, TestQuestion } from "@/lib/api/evaluate";
import { ANSWER_CHARS, LONG_QUOTE, MOST_MARKS, QUESTION_CHARS, QUOTE_CHARS, tidy } from "@/lib/evaluate/sentences";
import { asError } from "@/lib/utils/asError";
import { composing } from "@/lib/utils/composing";
import { formatPlace, plural } from "@/lib/utils/format";
import { DEGREES } from "./Marks";
import { PickWords } from "./PickWords";

type Places = Awaited<ReturnType<typeof evaluateApi.findQuote>>["places"];

/** A quote as it is being worked on: with where the server found it, once that is known. */
export interface DraftMark { mark: Mark; places: Places | null; error: string | null }

/** A question that is being written. It outlasts closing its sheet. */
export interface Draft {
  question: string;
  answer: string;
  notInFiles: boolean;
  /** The file that is open to mark words in. */
  file: string | null;
  marks: DraftMark[];
}

export const EMPTY: Draft = { question: "", answer: "", notInFiles: false, file: null, marks: [] };
export const draftOf = ({ question, answer, not_in_files, marks }: TestQuestion): Draft =>
  ({ question, answer: answer ?? "", notInFiles: !!not_in_files, file: marks[0]?.doc_id ?? null, marks: marks.map((mark) => ({ mark, places: null, error: null })) });
/** Whether something would be lost with it. */
export const isEmpty = ({ question, answer, notInFiles, marks }: Draft): boolean => !question.trim() && !answer.trim() && !notInFiles && !marks.length;

/** What keeps it from being saved. Null: nothing. */
export function lacks({ question, notInFiles, marks, answer }: Draft): string | null {
  if (!question.trim()) return "Write the question first.";
  if (!notInFiles && !marks.length && !answer.trim()) return "Mark the words that answer it, write the right answer, or say that your files do not answer it.";
  if (!notInFiles && marks.some(({ places }) => places?.length === 0)) return "One of the quotes is not in its file. Take it away, or mark the words in the text.";
  return null;
}

export const questionOf = (id: string, { question, answer, notInFiles, marks }: Draft): TestQuestion =>
  ({ id, question: question.trim(), answer: answer.trim() || null, not_in_files: notInFiles, marks: notInFiles ? [] : marks.map(({ mark }) => mark) });

const samePlace = (a: Mark, b: Mark) => a.doc_id === b.doc_id && tidy(a.quote) === tidy(b.quote);

export function QuestionForm({ draft, onDraft, files, firstField, noQuestion }: {
  draft: Draft;
  /** The id of what says that the question is missing, where that is what keeps it from being saved. */
  noQuestion?: string | false;
  onDraft: (change: (draft: Draft) => Draft) => void;
  files: readonly DocumentSummary[];
  firstField: React.RefObject<HTMLSelectElement | null>;
}) {
  const own = React.useId();
  const { question, answer, notInFiles, marks } = draft;
  const file = draft.file !== null && files.some(({ doc_id }) => doc_id === draft.file) ? draft.file : files[0]?.doc_id ?? null;
  const full = marks.length >= MOST_MARKS;

  const change = (mark: Mark, to: Partial<DraftMark>) => onDraft((now) => ({ ...now, marks: now.marks.map((one) => (samePlace(one.mark, mark) ? { ...one, ...to } : one)) }));
  /** Marks the words, and has the server say where they stand. Words that are marked already are taken away again. */
  const toggle = (docId: string, quote: string) => {
    const mark: Mark = { doc_id: docId, quote: quote.slice(0, QUOTE_CHARS), degree: 3 };
    if (marks.some((one) => samePlace(one.mark, mark))) return onDraft((now) => ({ ...now, marks: now.marks.filter((one) => !samePlace(one.mark, mark)) }));
    onDraft((now) => ({ ...now, file: docId, marks: [...now.marks, { mark, places: null, error: null }] }));
    evaluateApi.findQuote(docId, mark.quote).then(
      ({ places }) => change(mark, { places, mark: { ...mark, start: places[0]?.start ?? null, end: places[0]?.end ?? null } }),
      (e) => change(mark, { error: asError(e).message }), // it is looked up again when the question is saved
    );
  };

  return (
    <div className="space-y-7">
      <Field label="Question" htmlFor={`${own}-question`} wrongAs={noQuestion}>
        <Textarea id={`${own}-question`} dir="auto" rows={2} maxLength={QUESTION_CHARS} value={question} onChange={(e) => { const { value } = e.target; onDraft((now) => ({ ...now, question: value })); }} />
      </Field>
      <Checkbox checked={notInFiles} onChange={(on) => onDraft((now) => ({ ...now, notInFiles: on }))} label="My files do not answer this" description="Then the right thing is to say so, and there is nothing to mark." />
      {!notInFiles && (
        <div>
          <Field label="The words that answer it" htmlFor={`${own}-file`} hint="Press a sentence to mark it. One sentence at most: small passages cut a long quote apart, and then no search can find it whole.">
            <Select ref={firstField} id={`${own}-file`} value={file ?? ""} onChange={(e) => { const { value } = e.target; onDraft((now) => ({ ...now, file: value })); }} options={files.map(({ doc_id, document_name }) => ({ value: doc_id, label: fileTitle(document_name) }))} />
          </Field>
          {file !== null && (
            <div className="mt-4">
              <PickWords docId={file} full={full} marked={marks.filter(({ mark }) => mark.doc_id === file).map(({ mark }) => tidy(mark.quote))} onMark={(quote) => toggle(file, quote)} />
              <TypeWords disabled={full} onAdd={(quote) => toggle(file, quote)} />
            </div>
          )}
          <h3 className="mt-6 font-semibold">{marks.length ? plural(marks.length, "quote") : "No words marked yet"}</h3>
          {full && <p className="text-sm text-fg-muted">A question can have up to {MOST_MARKS}.</p>}
          <ul className="mt-2 divide-y divide-border border-y border-border empty:hidden">
            {marks.map((one, i) => (
              <Quote
                key={`${one.mark.doc_id} ${one.mark.quote}`} n={i + 1} draft={one} name={files.find(({ doc_id }) => doc_id === one.mark.doc_id)?.document_name}
                onMark={(to) => change(one.mark, { mark: { ...one.mark, ...to } })} onTakeAway={() => toggle(one.mark.doc_id, one.mark.quote)}
              />
            ))}
          </ul>
        </div>
      )}
      <Field label="Right answer" htmlFor={`${own}-answer`} aside={<span className="text-sm text-fg-muted">if there is one to compare with</span>} hint="Only the metrics of the answer look at it. Write what the answer has to say, and no more.">
        <Textarea id={`${own}-answer`} dir="auto" rows={2} maxLength={ANSWER_CHARS} value={answer} onChange={(e) => { const { value } = e.target; onDraft((now) => ({ ...now, answer: value })); }} />
      </Field>
    </div>
  );
}

/** For words that are far down in a long file, or that somebody has at hand. */
function TypeWords({ disabled, onAdd }: { disabled: boolean; onAdd: (quote: string) => void }) {
  const id = React.useId();
  const [text, setText] = React.useState("");
  const add = () => { const quote = tidy(text); if (quote) { onAdd(quote); setText(""); } };
  return (
    <Field label="Or type them, as they stand in the file" htmlFor={id} className="mt-4">
      <div className="flex gap-2">
        <Input id={id} dir="auto" value={text} disabled={disabled} maxLength={QUOTE_CHARS} autoComplete="off" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !composing(e)) { e.preventDefault(); add(); } }} />
        <Button variant="secondary" disabled={disabled || !text.trim()} onClick={add}>Mark</Button>
      </div>
    </Field>
  );
}

/** One quote: how much it helps, where it stands if it stands there more than once, and a way to take it away. */
function Quote({ n, draft: { mark, places, error }, name, onMark, onTakeAway }: { n: number; draft: DraftMark; name: string | null | undefined; onMark: (to: Partial<Mark>) => void; onTakeAway: () => void }) {
  const id = React.useId();
  const several = places !== null && places.length > 1;
  return (
    <li className="py-3">
      <div className="flex items-start justify-between gap-3">
        <p dir="auto" className="min-w-0 break-words text-[0.9375rem] leading-relaxed"><mark className="box-decoration-clone rounded-[2px] px-[0.15em] py-[0.05em]">{mark.quote}</mark></p>
        <IconButton label={`Take away quote ${n}`} onClick={onTakeAway} className="-my-1.5"><TrashIcon /></IconButton>
      </div>
      <p className="mt-0.5 text-sm text-fg-muted"><cite className="font-display text-[0.9375rem] italic"><FileName name={name} /></cite>{mark.quote.length > LONG_QUOTE && " · This one is long. The longer a quote is, the more often it is cut apart."}</p>
      {places?.length === 0 && <p role="alert" className="mt-1 text-sm font-medium text-danger">These words are not in the file as they stand here.</p>}
      {error && <p className="mt-1 text-sm text-fg-muted">Where it stands could not be looked up: {error}</p>}
      <div className="mt-2 flex flex-wrap gap-x-5 gap-y-3">
        <div className="flex items-center gap-2.5">
          <label htmlFor={`${id}-degree`} className="text-sm text-fg-muted">How much it helps</label>
          <Select id={`${id}-degree`} className="!w-auto !py-1.5 text-sm" value={mark.degree ?? 3} onChange={(e) => onMark({ degree: Number(e.target.value) as 1 | 2 | 3 })} options={[3, 2, 1].map((degree) => ({ value: degree, label: DEGREES[degree] }))} />
        </div>
        {several && (
          <div className="flex items-center gap-2.5">
            <label htmlFor={`${id}-place`} className="text-sm text-fg-muted">It stands there {places.length} times</label>
            <Select
              id={`${id}-place`} className="!w-auto !py-1.5 text-sm" value={mark.start ?? places[0].start}
              onChange={(e) => { const at = places.find(({ start }) => start === Number(e.target.value))!; onMark({ start: at.start, end: at.end }); }}
              options={places.map(({ start, page }, i) => ({ value: start, label: `the ${formatPlace(i + 1)}${page === null ? "" : `, on page ${page}`}` }))}
            />
          </div>
        )}
      </div>
    </li>
  );
}
