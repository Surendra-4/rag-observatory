"use client";

import * as React from "react";
import type { Lab } from "@/lib/lab/client";
import type { Settings } from "@/lib/lab/parts";
import { placeOnMap } from "@/lib/lab/pca";
import type { Anatomy, SearchResult } from "@/lib/lab/types";
import { planOf } from "../plan";
import { useLabRoom, type RoomIndex } from "../room";
import type { Cells, Searched } from "./found";

/** A question with its vector. */
export type Question = { text: string; vector: Float32Array };

/** What came of a question: in the exact scan, and in the index it was tried in, if there is one. */
export type Tried = { question: Question; own: Searched | null; exact: SearchResult };

/**
 * Asks a question in an index and in the exact scan, again whenever something about it changes, and puts it on the map.
 * One that somebody took off stays off, whatever index is shown then, until `putOnMap` or the next question.
 */
export function useTried(question: Question | null, index: RoomIndex | null, settings: Settings, k: number): { tried: Tried | null; error: Error | null; putOnMap: () => void } {
  const { lab, exact, projection, shown, show } = useLabRoom();
  const [tried, setTried] = React.useState<Tried | null>(null);
  const [error, setError] = React.useState<Error | null>(null);
  const ask = React.useEffectEvent((lab: Lab, exactId: string, { vector }: Question) => Promise.all([
    index && searched(lab, index, settings, vector, k),
    lab.search(exactId, vector, k),
  ]));
  const indexId = index?.id;
  const exactId = exact?.id;
  // By their values: a benchmark makes a new object of the same index, and that is no reason to ask again.
  const asSet = JSON.stringify(settings);
  React.useEffect(() => {
    if (!question || !lab || !exactId) return;
    let wanted = true;
    ask(lab, exactId, question).then(
      ([own, found]) => { if (wanted) { setTried({ question, own, exact: found }); setError(null); } },
      // An index that was removed meanwhile is no failure: another takes its place, and is asked.
      (problem: Error) => { if (wanted && problem.name !== "AbortError") setError(problem); },
    );
    return () => { wanted = false; };
  }, [question, lab, exactId, indexId, asSet, k]);

  const putOnMap = React.useCallback(() => {
    if (!tried || !projection) return;
    const { question: { text, vector }, own, exact: { hits: truth } } = tried;
    show({
      question: { text, at: placeOnMap(projection, vector), found: own ? own.result.hits : truth, truth, steps: own?.result.steps },
      indexId: own ? own.index.id : null,
    });
  }, [tried, projection, show]);

  const takenOff = React.useRef(false);
  const before = React.useRef(shown);
  React.useEffect(() => { takenOff.current = false; }, [question]);
  React.useEffect(() => {
    // Another index takes the question off the map as well, only to have it back with what that one finds.
    if (before.current.question && !shown.question && before.current.indexId === shown.indexId) takenOff.current = true;
    before.current = shown;
  }, [shown]);
  // The map may be drawn only after the first question was answered.
  React.useEffect(() => { if (!takenOff.current) putOnMap(); }, [putOnMap]);

  const putBack = () => {
    takenOff.current = false;
    putOnMap();
  };
  return { tried, error, putOnMap: putBack };
}

async function searched(lab: Lab, index: RoomIndex, settings: Settings, vector: Float32Array, k: number): Promise<Searched> {
  const [result, anatomy] = await Promise.all([
    lab.search(index.id, vector, k, { ...settings, explain: true }),
    planOf(index)?.sort ? lab.anatomy(index.id) : null,
  ]);
  return { index, result, cells: anatomy && cellsOf(anatomy) };
}

const cellsOf = (anatomy: Anatomy): Cells | null => (anatomy.kind === "composed" ? anatomy.cells : "cellOf" in anatomy ? anatomy : null);
