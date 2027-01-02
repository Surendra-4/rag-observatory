"use client";

import * as React from "react";
import Link from "next/link";
import { indexName } from "@/components/charts/indexKinds";
import { buttonClass } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { recipeFor, suggestedParams } from "@/lib/lab/recipes";
import { BuildButton, HowFar, PageWillWait, WhatItDid } from "./Building";
import { useBuilds } from "./Builds";
import { useDropped, useLabRoom } from "./room";
import { goToKinds } from "./RoomSection";
import { inALine } from "./Settings";

/** The simplest kind there is to build, and the one the lab guide begins with. */
const FIRST = "ivf";

/**
 * The one main action of the room, at its top. With nothing built it builds a first index at once, as is suggested for
 * these passages, and says here how far that is. From then on it opens the kinds, to choose the next one from. It is the
 * same button throughout, so the keyboard keeps its place.
 */
export function MainAction() {
  const { status, data, indexes, building, retry } = useLabRoom();
  const { dropped } = useDropped();
  const { start, going, error, built } = useBuilds().asked("top");
  if (status === "empty") return <Link href="/files" className={buttonClass()}>Add a file</Link>;

  const first = !indexes.length && !dropped.length && (!building || !!going);
  const [words, press] = status === "failed" ? ["Read your passages again", retry]
    : first ? [`Build ${indexName(FIRST)}`, () => start({ kind: FIRST })]
      : ["Choose a kind to build", goToKinds];
  const { count = 0, dim = 0 } = data?.vectors ?? {};
  const settings = status === "ready" && first && !going && suggestedParams(recipeFor(FIRST), count, dim);
  return (
    <div className="min-w-0 max-w-[26rem] flex-1">
      <BuildButton main loading={status === "loading"} going={going} onBuild={press}>{words}</BuildButton>
      {/* As tall as a build under way, the tallest it holds most of the time, so that nothing under it moves when that comes or goes. */}
      <div className="mt-3 min-h-8">
        <HowFar going={going} />
        {settings && (
          <>
            {/* For whoever does not know the word on the button. */}
            <p className="text-sm">{indexName(FIRST)} sorts your passages into groups by meaning, called cells, so a search reads only the nearest ones.</p>
            <p className="text-sm text-fg-muted">{inALine({ kind: FIRST, count, dim, settings })}</p>
            <PageWillWait choices={[{ kind: FIRST, settings }]} />
          </>
        )}
        {built && !building && <WhatItDid />}
        <ErrorBox className="mt-3" title="It could not be built" error={error} />
      </div>
    </div>
  );
}
