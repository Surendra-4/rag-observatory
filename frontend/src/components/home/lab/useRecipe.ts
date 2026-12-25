"use client";

import * as React from "react";
import type { MapHit, MapIndex } from "@/components/lab/PassageMap";
import { pause } from "@/lib/lab/bench";
import type { LabIndex } from "@/lib/lab/client";
import { recipeFor, suggestedParams } from "@/lib/lab/recipes";
import type { Anatomy } from "@/lib/lab/types";
import type { SettingKey } from "@/lib/learn/indexes";
import { COUNT, DIM, K, type Example, type Question } from "./example";
import { tally, time, type Tally, type Timed } from "./measure";

export type Kind = "ivf" | "hnsw";

/** A setting as it is offered here: in the range where it makes a difference among a few hundred passages. */
type Offer = { setting: SettingKey; min: number; max: number; step: number };

/** For each recipe one setting to build with and one to search with. Both searches start with the least they can do, so there is something to gain. */
const OFFERS: Readonly<Record<Kind, { build: Offer; first: number; search: Offer }>> = {
  ivf: {
    build: { setting: "nlist", min: 4, max: 32, step: 1 },
    first: suggestedParams(recipeFor("ivf"), COUNT, DIM).nlist,
    search: { setting: "nprobe", min: 1, max: 32, step: 1 },
  },
  hnsw: {
    build: { setting: "M", min: 2, max: 16, step: 1 },
    first: 4,
    search: { setting: "efSearch", min: K, max: 60, step: 5 },
  },
};

type Standing = { index: LabIndex; anatomy: Anatomy };

/** What the map shows of an index: how it searched for a question. */
export type Picture = { question: Question; found: readonly MapHit[]; index: MapIndex };

/** `timed`: whether `time` belongs to the settings the rest was measured with, or is still the one from before. */
export type Result = Tally & { time: Timed | null; timed: boolean };

/** A slider that is being dragged is not worth timing a search at every stop. */
const LET_GO_MS = 150;

/** One recipe on the bench: its two settings, the index that was built with them, and what was measured of it. */
export function useRecipe(example: Example, kind: Kind, question: Question) {
  const { lab } = example;
  const { build: before, first, search: after } = OFFERS[kind];
  const [toBuild, setToBuild] = React.useState(first);
  const [toSearch, setToSearch] = React.useState(after.min);
  const [standing, setStanding] = React.useState<Standing | null>(null);
  const [progress, setProgress] = React.useState<number | null>(null);
  const [picture, setPicture] = React.useState<Picture | null>(null);
  const [result, setResult] = React.useState<Result | null>(null);
  const [error, setError] = React.useState<Error | null>(null);

  // An index cannot search more cells than it has.
  const most = kind === "ivf" ? standing?.index.params.nlist ?? toBuild : after.max;
  const searched = Math.min(toSearch, most);
  const settings = React.useMemo(() => ({ [after.setting]: searched }), [after, searched]);

  const build = async () => {
    setError(null);
    setProgress(0);
    try {
      const index = await lab.build({ kind, params: { [before.setting]: toBuild } }, { onProgress: setProgress });
      setStanding({ index, anatomy: await lab.anatomy(index.id) });
    } catch (error) {
      setError(error as Error);
    } finally {
      setProgress(null);
    }
  };

  React.useEffect(() => {
    if (!standing) return;
    let wanted = true;
    lab.search(standing.index.id, question.vector, K, { ...settings, explain: true }).then(
      ({ hits, steps }) => { if (wanted) setPicture({ question, found: hits, index: { anatomy: standing.anatomy, steps } }); },
      (error: Error) => { if (wanted) setError(error); },
    );
    return () => { wanted = false; };
  }, [lab, standing, question, settings]);

  React.useEffect(() => {
    if (!standing) return;
    const { id } = standing.index;
    const stop = new AbortController();
    const measure = async () => {
      const found = await tally(example, id, settings);
      if (stop.signal.aborted) return;
      setResult((last) => ({ ...found, time: last?.time ?? null, timed: false }));
      await pause(LET_GO_MS);
      setResult({ ...found, time: await time(example, id, settings, stop.signal), timed: true });
    };
    measure().catch((error: Error) => { if (!stop.signal.aborted) setError(error); });
    return () => stop.abort();
  }, [example, standing, settings]);

  // Last, so that nothing above still waits for an index when it goes.
  React.useEffect(() => () => { if (standing) lab.drop(standing.index.id); }, [lab, standing]);

  return {
    kind,
    index: standing?.index ?? null,
    /** How far a build is, from 0 to 1. Null if none is going on. */
    progress,
    picture,
    result,
    error,
    build,
    building: { ...before, value: toBuild, onChange: setToBuild },
    searching: { ...after, max: most, value: searched, onChange: setToSearch },
  };
}

export type Recipe = ReturnType<typeof useRecipe>;
