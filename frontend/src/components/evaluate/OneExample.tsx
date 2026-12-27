"use client";

import * as React from "react";
import { Figure } from "@/components/ui/Figure";
import { rowsOf } from "@/lib/evaluate/order";
import { holds } from "@/lib/evaluate/marks";
import { goTo } from "./RoomPart";
import { Marks } from "./Marks";
import { Squares } from "./Squares";
import { useExample } from "./useExample";

/** The question of the example that shows most: one mark found, one further down, one cut apart. */
const SHOWN = "sleep";

/** What a test question is, shown on one: the question, the words of the files that answer it, and where a search found them. */
export function OneExample() {
  const { answer } = useExample(true);
  const row = answer && rowsOf(answer).find(({ question }) => question.id === SHOWN);
  if (!answer || !row) return null;
  const { question, result } = row;
  const { k } = answer.entry;
  return (
    <Figure
      className="mt-12"
      caption={<>A test question about a text on the home page, and what a search made of it: {result.found.slice(0, k).filter((passage) => question.marks.some((mark) => holds(passage, mark))).length} of its first {k} passages are right. <button type="button" onClick={() => goTo("results")} className="link relative not-italic before:absolute before:-inset-x-2 before:-inset-y-2">See the whole example</button></>}
    >
      <div className="border-b border-t border-b-border border-t-accent py-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-x-8 gap-y-2">
          <p className="min-w-0 break-words font-display text-[1.3125rem] italic leading-snug">{question.question}</p>
          <Squares squares={result.found.slice(0, k).map((passage, i) => ({ label: String(i + 1), on: question.marks.some((mark) => holds(passage, mark)) }))} are={`The first ${k} passages that were found, a right one filled`} />
        </div>
        <Marks question={question} result={result} k={k} nameOf={(mark) => Object.entries(answer.texts).find(([key]) => key.startsWith(`${mark.doc_id}:`))?.[1].document_name} />
      </div>
    </Figure>
  );
}
