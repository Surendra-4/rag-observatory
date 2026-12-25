"use client";

import * as React from "react";
import { LoadingMap } from "@/components/lab/map/Blank";
import type { MapHit } from "@/components/lab/PassageMap";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { TermPill } from "@/components/ui/Term";
import { StepPart } from "@/components/ui/Thread";
import { unpack, type PassageVectors } from "@/lib/api/lab";
import type { MeaningSearchStep, RankedList } from "@/lib/api/steps";
import { useAsk } from "@/lib/ask/AskContext";
import { useLabVectors } from "@/lib/hooks/useLabVectors";
import { placeOnMap } from "@/lib/lab/pca";
import { mapShows } from "@/lib/learn/indexes";
import { termOf } from "@/lib/learn/terms";
import { formatNumber } from "@/lib/utils/format";
import { useDrawnMap, type DrawnMap } from "./useDrawnMap";

/** As large as the map that comes in its place. */
export const FRAME = "aspect-[4/5] max-h-[min(44rem,78vh)] min-h-[20rem] [@container(min-width:34rem)]:aspect-[16/10]";

/** Two passages differ in one direction only, and a map has two. */
const FEWEST = 3;

/**
 * Meaning search as a drawing: the person's passages as dots, where the question landed among them, and what was found,
 * with the numbers of the list above it. `list` is what one wording found.
 */
export function QuestionMap({ step, list }: { step: MeaningSearchStep; list: RankedList }) {
  const lookIn = useAsk().asked?.lookIn ?? null;
  const { status, data, progress: { done, total }, error, reload } = useLabVectors();
  const rows = React.useMemo(() => new Map(data?.passages.map(({ chunk_id }, row) => [chunk_id, row])), [data]);
  const found = React.useMemo(() => list.passages.map(({ chunk_id, score }) => ({ id: rows.get(chunk_id) ?? -1, score })), [rows, list]);
  const why = data && whyNot(step, data, found);
  const { map, error: notDrawn, retry } = useDrawnMap(why ? null : data);
  const place = React.useRef<HTMLDivElement>(null);
  const again = (tryAgain: () => void) => () => {
    place.current?.focus({ preventScroll: true }); // the button goes, and what comes next is here
    tryAgain();
  };

  let body: React.ReactNode;
  if (data && map) body = <Drawn map={map} data={data} step={step} list={list} found={found} lookIn={lookIn} />;
  else if (notDrawn) body = <ErrorBox title="The map could not be drawn" error={notDrawn} onRetry={again(retry)} />;
  // The passages from before a change of files do, where they hold all that was found.
  else if (data && !why) body = <LoadingMap words="Placing your passages on the map" className={FRAME} />;
  else if (status === "failed") body = <ErrorBox title="Your passages could not be loaded" error={error} onRetry={again(reload)} />;
  else if (status === "ready") body = <p className="max-w-[50ch] text-fg-muted">{why}</p>;
  else body = <LoadingMap words={total ? `Reading your passages: ${formatNumber(done)} of ${formatNumber(total)}` : "Reading your passages"} className={FRAME} />;
  return (
    <StepPart title="On the map of your passages" aside={<TermPill {...termOf("map")} />}>
      <div ref={place} tabIndex={-1} className="[container-type:inline-size] focus:outline-none">{body}</div>
    </StepPart>
  );
}

/** Why there is no map, in words. */
function whyNot({ question_vector: question }: MeaningSearchStep, { model, vectors: { count, dim }, leftOut }: PassageVectors, found: readonly MapHit[]): string | null {
  if (!question) return "This question came without its vector, so nobody can say where it belongs on the map.";
  if (question.model !== model || question.dimension !== dim) return "Your question and your passages have vectors from two different models, and those cannot be compared. Load the page again and ask once more.";
  if (found.some(({ id }) => id < 0)) return "Your files have changed since you asked, and not all that was found is still there. Ask again to see it on the map.";
  return count < FEWEST ? `A map takes at least ${FEWEST} passages${leftOut ? " with vectors from the model in use" : ""}, and you have ${count}.` : null;
}

/** Not made again for every word of an answer that is being written. */
const Drawn = React.memo(function Drawn({ map: { PassageMap, projection }, data, step: { question_vector, lists }, list, found, lookIn }: {
  map: DrawnMap;
  data: PassageVectors;
  step: MeaningSearchStep;
  list: RankedList;
  found: readonly MapHit[];
  lookIn: string | null;
}) {
  const question = list === lists[0] ? question_vector : null;
  return (
    <>
      <PassageMap
        points={projection.points} passages={data.passages} startWith={lookIn ? [lookIn] : undefined} found={found} list={false} closeUp
        question={question ? { ...placeOnMap(projection, unpack(question, 1).data), text: question.text } : null}
      />
      <p className="mt-3 max-w-[60ch] text-pretty text-sm text-fg-muted">
        {!question && "Only your question came with its vector, so this wording has no dot of its own. "}
        {mapShows(projection.explained)}
      </p>
    </>
  );
});
