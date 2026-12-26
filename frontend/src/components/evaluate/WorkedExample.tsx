"use client";

import * as React from "react";
import type { Worked } from "@/lib/evaluate/worked";
import { written } from "@/lib/evaluate/values";
import { wordsOf } from "@/lib/evaluate/words";
import { Squares } from "./Squares";

/** A value of one question: a metric that is only yes or no there says so. */
export function ofOne(id: string, value: number): string {
  const { unit, yesOrNo } = wordsOf(id);
  return yesOrNo && (value === 0 || value === 1) ? (value ? "yes" : "no") : written(unit, value);
}

/** How a metric comes to its number: what there is to count, the sum, and what it comes to. */
export function WorkedExample({ id, worked }: { id: string; worked: Worked }) {
  const { question, squares, squaresAre, said, sum, value } = worked;
  const { unit, yesOrNo } = wordsOf(id);
  // Of all questions together it is a share, even where one alone is yes or no.
  const result = yesOrNo && sum === null ? ofOne(id, value) : written(unit, value);
  return (
    <div className="min-w-0 space-y-2">
      {question !== null && <p className="break-words font-display text-[1.0625rem] italic leading-snug"><bdi dir="auto">{question}</bdi></p>}
      <Squares squares={squares} are={squaresAre} />
      {said && <p className="break-words text-[0.9375rem] leading-normal">{said}</p>}
      <p className="text-[0.9375rem] leading-normal tabular-nums">
        {sum !== null && <><span className="break-words">{sum}</span> = </>}
        <span className="whitespace-nowrap rounded-[2px] bg-marker px-1 py-0.5 font-semibold text-marker-fg">{result}</span>
      </p>
    </div>
  );
}
