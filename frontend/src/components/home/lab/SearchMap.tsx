"use client";

import * as React from "react";
import { PassageMap } from "@/components/lab/PassageMap";
import { placeOnMap, type Projection } from "@/lib/lab/pca";
import { mapShows } from "@/lib/learn/indexes";
import type { Answered } from "../answered";
import { PASSAGES, QUESTIONS, rowOf } from "./example";

export { placeExample } from "./example";

/** Meaning search on the example as a drawing: where the question landed among the passages, and what was found. */
export function SearchMap({ asked: { id, steps }, projection }: { asked: Answered; projection: Projection }) {
  const [list] = steps.meaning_search.lists;
  const found = React.useMemo(() => list.passages.map(({ chunk_id, score }) => ({ id: rowOf(chunk_id), score })), [list]);
  const question = React.useMemo(() => {
    const one = QUESTIONS.find((candidate) => candidate.id === id);
    return one ? { ...placeOnMap(projection, one.vector), text: one.question } : null;
  }, [id, projection]);
  return (
    <>
      <PassageMap
        label="Map of this search" points={projection.points} passages={PASSAGES} found={found} list={false} closeUp
        question={question} questionName="the example question"
      />
      <p className="mt-3 max-w-[60ch] text-pretty text-sm text-fg-muted">{mapShows(projection.explained)}</p>
    </>
  );
}
