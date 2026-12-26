"use client";

import * as React from "react";
import { FileName } from "@/components/files/FileName";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/ui/Toast";
import type { Mark, TestQuestion } from "@/lib/api/evaluate";
import { useAsk } from "@/lib/ask/AskContext";
import { newId } from "@/lib/ask/conversations";
import { questionsAsked, wordsCited, type Asked } from "@/lib/evaluate/asked";
import { room } from "@/lib/evaluate/room";
import { ANSWER_CHARS } from "@/lib/evaluate/sentences";
import { withoutCitations } from "@/lib/utils/citations";
import { formatWhen, plural } from "@/lib/utils/format";
import { NotSaved } from "./NotSaved";
import { useRoom } from "./useRoom";

/** What is taken of a question that was asked: which of its quotes, and whether the answer it got is the right one. */
interface Taken { quotes: ReadonlySet<number>; answer: boolean }

/** Questions from Ask, to choose from. Nothing is taken that is not ticked, and an answer is no right answer until the person says so. */
export function AskedForm({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { saving, open: set } = useRoom();
  const { conversations } = useAsk();
  const say = useToast();
  const [taken, setTaken] = React.useState<ReadonlyMap<string, Taken>>(new Map());
  const asked = React.useMemo(() => (open ? questionsAsked(conversations).map((one) => ({ ...one, words: wordsCited(one) })) : []), [open, conversations]);
  const have = new Set(set.answer?.questions.map(({ question }) => question.trim().toLowerCase()));
  const chosen = asked.filter(({ id }) => taken.has(id));

  const take = (id: string, to: Taken | null) => setTaken((all) => { const next = new Map(all); if (to) next.set(id, to); else next.delete(id); return next; });
  const done = () => { say(`${plural(chosen.length, "question")} added`); setTaken(new Map()); onClose(); };
  const save = async () => {
    const questions = chosen.map(({ id, question, answer, words }): TestQuestion => {
      const { quotes, answer: right } = taken.get(id)!;
      return { id: newId(), question, answer: right ? withoutCitations(answer).trim().slice(0, ANSWER_CHARS) : null, not_in_files: false, marks: words.filter((_, i) => quotes.has(i)).map(({ doc_id, quote }): Mark => ({ doc_id, quote, degree: 3 })) };
    });
    if (await room.addQuestions(questions, "asked_before")) done();
  };
  return (
    <Sheet
      open={open} onClose={onClose} title="Questions you have asked" description="Tick the ones to measure with, and the words that really answer them."
      footer={asked.length > 0 && <><NotSaved onSaved={done} /><Button loading={saving} disabled={!chosen.length} onClick={() => void save()}>{chosen.length ? `Take ${plural(chosen.length, "question")}` : "Take them"}</Button></>}
    >
      {asked.length ? (
        <ul className="-mt-3 divide-y divide-border">
          {asked.map((one) => <One key={one.id} asked={one} there={have.has(one.question.toLowerCase())} taken={taken.get(one.id) ?? null} onTake={(to) => take(one.id, to)} />)}
        </ul>
      ) : <p className="text-fg-muted">You have not asked anything yet that was answered.</p>}
    </Sheet>
  );
}

function One({ asked: { question, at, answer, cited, words }, there, taken, onTake }: {
  asked: Asked & { words: ReturnType<typeof wordsCited> };
  /** The test set has this question already. */
  there: boolean;
  taken: Taken | null;
  onTake: (to: Taken | null) => void;
}) {
  return (
    <li className="py-4">
      <Checkbox
        checked={!!taken} disabled={there} onChange={(on) => onTake(on ? { quotes: new Set(words.map((_, i) => i)), answer: false } : null)}
        label={<bdi dir="auto" className="font-display text-[1.125rem] italic leading-snug">{question}</bdi>}
        description={there ? "It is in your test set already." : `Asked ${formatWhen(at / 1000)}${words.length ? "" : `. ${cited.length ? "No sentence in the passages it cites stands out" : "Its answer cites no passage that is still at hand"}, so you mark the words afterwards.`}`}
      />
      {taken && (
        <div className="ms-8 mt-3 space-y-3">
          {words.map(({ quote, document_name }, i) => (
            <Checkbox
              key={i} checked={taken.quotes.has(i)} onChange={(on) => { const quotes = new Set(taken.quotes); if (on) quotes.add(i); else quotes.delete(i); onTake({ ...taken, quotes }); }}
              label={<span dir="auto" className="text-[0.9375rem]"><mark className="box-decoration-clone rounded-[2px] px-[0.15em] py-[0.05em]">{quote}</mark></span>} description={<cite className="font-display italic"><FileName name={document_name} /></cite>}
            />
          ))}
          <Checkbox checked={taken.answer} onChange={(on) => onTake({ ...taken, answer: on })} label={<span className="text-[0.9375rem]">The answer it got is right: keep it as the right answer</span>} description={<span className="line-clamp-3">{withoutCitations(answer)}</span>} />
        </div>
      )}
    </li>
  );
}
