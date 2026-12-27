"use client";

import * as React from "react";
import { FileName } from "@/components/files/FileName";
import { Button } from "@/components/ui/Button";
import { ConfirmButton } from "@/components/ui/ConfirmButton";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Field, Input } from "@/components/ui/Input";
import { Waiting } from "@/components/ui/Section";
import { Select } from "@/components/ui/Select";
import type { TestQuestion } from "@/lib/api/evaluate";
import { useAsk } from "@/lib/ask/AskContext";
import { questionsAsked } from "@/lib/evaluate/asked";
import { isThere } from "@/lib/evaluate/marks";
import { room, type Way } from "@/lib/evaluate/room";
import { formatNumber, plural } from "@/lib/utils/format";
import { NotSaved } from "./NotSaved";
import { OneExample } from "./OneExample";
import { keepFocus, RoomPart } from "./RoomPart";
import { useRoom } from "./useRoom";
import { Ways, WhyShort } from "./Ways";

/** How many questions are listed until someone asks for all. */
const FIRST = 8;
/** The most characters of a name: `Name` in src/api/pipeline_schemas.py. */
const NAME_CHARS = 100;

/** The test questions there are, and the ways to more. `quiet`: what went wrong is told in a sheet that is open. */
export function TestQuestions({ onChoose, onEdit, quiet }: { onChoose: (way: Way) => void; onEdit: (question: TestQuestion) => void; quiet: boolean }) {
  const { sets, open } = useRoom();
  const { conversations, library } = useAsk();
  const asked = React.useMemo(() => questionsAsked(conversations).length, [conversations]);
  const questions = open.answer?.questions ?? [];
  const files = library?.length ?? null;
  const many = (sets.answer?.test_sets.length ?? 0) > 1;
  if (!sets.answer) return (
    <RoomPart id="test-questions">
      {sets.error ? <ErrorBox title="Your test questions did not load" error={sets.error} onRetry={() => void room.loadSets()} className="max-w-[44rem]" /> : <Coming label="Loading your test questions" />}
    </RoomPart>
  );
  const none = open.id === null || (open.answer !== null && !questions.length);
  return (
    <RoomPart
      id="test-questions"
      description={!none ? "Questions whose answers you know, with the words of your files that hold them."
        : open.answer ? <>“{open.answer.entry.name}” has no questions yet. There are three ways to make some.</> : "A question whose answer you know, and the words of a file that hold it. There are three ways to make some."}
    >
      {(many || (open.answer && !none)) && <WhichSet />}
      {open.error ? <ErrorBox title="This test set did not load" error={open.error} onRetry={() => void room.openSet(open.id!)} className="max-w-[44rem]" />
        : open.id !== null && !open.answer ? <Coming label="Loading the test set" />
          : none ? <><Ways onChoose={onChoose} asked={asked} files={files} />{!many && !open.answer && <OneExample />}</>
            : (
              <>
                <List questions={questions} onEdit={onEdit} />
                {!quiet && <div className="mt-4 empty:hidden"><NotSaved onSaved={() => {}} /></div>}
                <div className="mt-6"><Ways small onChoose={onChoose} asked={asked} files={files} /></div>
                <WhyShort className="mt-6" />
              </>
            )}
    </RoomPart>
  );
}

/** As high as most of a window: the parts under it would otherwise be in sight already, and be pushed away when the questions come. */
const Coming = ({ label }: { label: string }) => <div className="min-h-[70dvh]"><Waiting label={label} /></div>;

/** Which test set is open, its name, and another one. */
function WhichSet() {
  const { sets, open, saving } = useRoom();
  const id = React.useId();
  const [naming, setNaming] = React.useState<"rename" | "new" | null>(null);
  const [name, setName] = React.useState("");
  const field = React.useRef<HTMLInputElement>(null);
  const start = (what: "rename" | "new") => { setNaming(what); setName(what === "rename" ? open.answer?.entry.name ?? "" : ""); };
  const back = React.useRef<HTMLButtonElement>(null);
  const wasNaming = React.useRef(false);
  React.useEffect(() => {
    if (naming) field.current?.focus();
    else if (wasNaming.current) back.current?.focus();
    wasNaming.current = naming !== null;
  }, [naming]);
  const { test_sets, most, most_questions } = sets.answer!;
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const wanted = name.trim();
    if (wanted && (naming === "new" ? await room.newSet(wanted) : await room.rename(wanted))) setNaming(null);
  };
  if (naming) return (
    <form onSubmit={(e) => void save(e)} className="mb-6 flex max-w-[44rem] flex-wrap items-end gap-3">
      <Field label={naming === "new" ? "Name of the new test set" : "Name of this test set"} htmlFor={id} className="min-w-0 flex-1 basis-64">
        <Input ref={field} id={id} dir="auto" value={name} maxLength={NAME_CHARS} autoComplete="off" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setNaming(null); }} />
      </Field>
      <Button type="submit" variant="secondary" loading={saving} disabled={!name.trim()}>Save</Button>
      <Button variant="ghost" onClick={() => setNaming(null)}>Leave it</Button>
    </form>
  );
  const entry = open.answer?.entry;
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      {test_sets.length > 1 ? (
        <Field label="Test set" htmlFor={id} className="min-w-0 flex-1 basis-64 sm:max-w-[26rem]">
          <Select id={id} value={open.id ?? ""} onChange={(e) => void room.openSet(e.target.value)} options={test_sets.map((one) => ({ value: one.id, label: `${one.name} (${plural(one.questions, "question")})` }))} />
        </Field>
      ) : <p className="min-w-0"><cite className="break-words font-display text-[1.1875rem] italic"><bdi>{entry?.name}</bdi></cite> <span className="text-fg-muted">{entry && `${formatNumber(entry.questions)} of up to ${plural(most_questions, "question")}`}</span></p>}
      <div className="flex flex-wrap gap-2">
        <Button ref={back} size="sm" variant="secondary" disabled={!entry} onClick={() => start("rename")}>Rename</Button>
        <Button size="sm" variant="secondary" disabled={test_sets.length >= most} title={test_sets.length >= most ? `You can have up to ${most}.` : undefined} onClick={() => start("new")}>New test set</Button>
        {entry && <ConfirmButton confirm={room.runsOf(entry.id) ? `Delete set and ${plural(room.runsOf(entry.id), "run")}` : "Delete set"} about={entry.name} loading={saving} onConfirm={() => void room.deleteSet(entry.id).then(() => keepFocus("test-questions"))}>Delete</ConfirmButton>}
      </div>
    </div>
  );
}

function List({ questions, onEdit }: { questions: readonly TestQuestion[]; onEdit: (question: TestQuestion) => void }) {
  const [all, setAll] = React.useState(false);
  const list = React.useRef<HTMLUListElement>(null);
  const shown = all || questions.length <= FIRST + 1 ? questions : questions.slice(0, FIRST);
  // The row is gone with its question, and the focus would be with it.
  const remove = async (id: string) => { if (await room.deleteQuestion(id)) list.current?.focus({ preventScroll: true }); };
  return (
    <>
      <ul ref={list} tabIndex={-1} aria-label="Your test questions" className="divide-y divide-border border-b border-t border-b-border border-t-accent focus:outline-none">
        {shown.map((question) => <One key={question.id} question={question} onEdit={() => onEdit(question)} onDelete={() => void remove(question.id)} />)}
      </ul>
      {shown.length < questions.length && <button type="button" onClick={() => setAll(true)} className="link relative mt-3 inline-block before:absolute before:-inset-x-2 before:-inset-y-2.5">Show all {plural(questions.length, "question")}</button>}
    </>
  );
}

function One({ question: { question, answer, not_in_files, marks }, onEdit, onDelete }: { question: TestQuestion; onEdit: () => void; onDelete: () => void }) {
  const { saving } = useRoom();
  const { library } = useAsk();
  const files = [...new Set(marks.map(({ doc_id }) => doc_id))];
  const gone = marks.filter((mark) => !isThere(mark)).length;
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 py-3.5">
      <div className="min-w-0 flex-1 basis-72">
        <h3 className="break-words font-display text-[1.125rem] font-normal italic leading-snug"><bdi dir="auto">{question}</bdi></h3>
        <p className="mt-0.5 break-words text-[0.9375rem] text-fg-muted">
          {not_in_files ? "Not in your files" : marks.length ? <>{plural(marks.length, "quote")} from {files.map((id, i) => <React.Fragment key={id}>{i > 0 && ", "}<cite className="font-display italic"><FileName name={library?.find(({ doc_id }) => doc_id === id)?.document_name ?? (library ? "a file that is gone" : null)} /></cite></React.Fragment>)}</> : "No words marked"}
          {answer && <> · Right answer: <bdi dir="auto">{answer}</bdi></>}
        </p>
        {gone > 0 && <p className="mt-0.5 text-[0.9375rem] font-medium text-warning">{gone === marks.length ? (gone === 1 ? "Its quote is" : "Its quotes are") : `${formatNumber(gone)} of them ${gone === 1 ? "is" : "are"}`} no longer in the file, and left out of every average.</p>}
      </div>
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" aria-label={`Change the question ${question}`} onClick={onEdit}>Change</Button>
        <ConfirmButton confirm="Delete it" about={question} disabled={saving} onConfirm={onDelete}>Delete</ConfirmButton>
      </div>
    </li>
  );
}
