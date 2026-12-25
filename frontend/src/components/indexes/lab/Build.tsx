"use client";

import * as React from "react";
import { indexName } from "@/components/charts/indexKinds";
import { buttonClass, Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Rule } from "@/components/ui/Rule";
import { TermPill } from "@/components/ui/Term";
import { composedFor, FAMILIES, recipeFor, suggestedParams } from "@/lib/lab/recipes";
import type { IndexKind } from "@/lib/lab/types";
import { LAB_GUIDE } from "@/lib/learn/guide";
import { FAMILY_WORDS, INDEXES } from "@/lib/learn/indexes";
import { termOf } from "@/lib/learn/terms";
import { formatNumber } from "@/lib/utils/format";
import { BuildButton, HowFar, PageWillWait, WhatItDid, WorkerProblem } from "./Building";
import { useBuilds } from "./Builds";
import { RecipeRow } from "./RecipeRow";
import { CHANGED, useDropped, useLabRoom } from "./room";
import { keepPlace, KINDS, RoomSection } from "./RoomSection";
import { inALine } from "./Settings";

/** What to do next beside a picture of the passages, and the ways to arrange them as a catalogue. */
export function Build({ picture, experiment }: { picture?: React.ReactNode; /** The next one of the guide, under what to do next. */ experiment?: React.ReactNode }) {
  const [open, setOpen] = React.useState<IndexKind | null>(null);
  return (
    <RoomSection
      id="build" title="Build an index" term={<TermPill {...termOf("vector-index")} />}
      description="Choose a way to arrange your passages. It is built in this browser tab and stays there: the server never gets it."
      lead={<><WorkerProblem /><Next />{experiment}</>} beside={picture}
    >
      {/* The focus lands here when the room's main action leads here. */}
      <div id={KINDS} role="group" aria-label="Kinds of index" tabIndex={-1} className="focus:outline-none [container-type:inline-size]">
        <Rule double />
        {FAMILIES.map(({ id, kinds }) => (
          // The idea stands once at the side of the kinds that rest on it, as a heading in the margin of a book.
          <div key={id} className="grid gap-x-10 border-b border-border pt-4 last:border-b-0 [@container(min-width:64rem)]:grid-cols-[14.5rem_minmax(0,1fr)] [@container(min-width:64rem)]:grid-rows-[auto_1fr] [@container(min-width:64rem)]:pt-0">
            <h3 className="font-semibold leading-6 [@container(min-width:64rem)]:pt-4">{FAMILY_WORDS[id].heading}</h3>
            <p className="mt-0.5 max-w-[64ch] text-sm leading-normal text-fg-muted [@container(min-width:64rem)]:pb-4">{FAMILY_WORDS[id].line}</p>
            <ul className="mt-1 divide-y divide-border [@container(min-width:64rem)]:col-start-2 [@container(min-width:64rem)]:row-span-2 [@container(min-width:64rem)]:row-start-1 [@container(min-width:64rem)]:mt-0">
              {kinds.map((kind) => <RecipeRow key={kind} recipe={recipeFor(kind)} open={kind === open} onToggle={() => setOpen(kind === open ? null : kind)} />)}
            </ul>
          </div>
        ))}
      </div>
    </RoomSection>
  );
}

// ---- What to do next ------------------------------------------------------ //

const guide = (id: string) => {
  const experiment = LAB_GUIDE.find((one) => one.id === id);
  if (!experiment) throw new Error(`The lab guide has no experiment “${id}”.`);
  return experiment;
};

/** One thing to do next, one press away: a second kind beside the first, and then measuring both. The first one is what the top of the room is for. */
function Next() {
  const { status, data, indexes, building, shown } = useLabRoom();
  const { dropped, changed, letGo } = useDropped();
  const { asked, again } = useBuilds();
  // How far a build is, and why one failed, shows where it was asked for; here if that was here, or before a look at another room.
  const { start, going, error, built } = asked(null);
  const failed = <ErrorBox className="mt-6" title="It could not be built" error={error} />;
  if (status !== "ready" || !data) return null;
  const { count, dim } = data.vectors;
  const elsewhere = !!building && !going;
  // Two of "Your own" made of different parts are as good a comparison as two kinds.
  const kinds = new Set(indexes.map(({ kind, params }) => (kind === "custom" ? composedFor(kind)?.nameOf(params) : kind)));
  const seeIt = !building && (
    <>
      {/* On a wide screen the map is beside it. */}
      {shown.indexId && <a href="#vectors" className="link py-1 text-[0.9375rem] lg:hidden">See it on the map</a>}
      {built && <WhatItDid />}
    </>
  );
  // One that was asked for here before a look at another room, or while there was more to do than there is now.
  const onItsWay = going === "lasting" ? <Hint below={<HowFar going={going} />}><BuildButton going={going} /></Hint> : null;

  if (dropped.length) {
    const one = dropped.length === 1;
    return (
      <>
        {failed}
        <Hint
          title={`${CHANGED[changed]}, so ${one ? "1 index is" : `${formatNumber(dropped.length)} indexes are`} gone`}
          text={`${one ? "It was" : "They were"} built over the old ${changed === "files" ? "passages" : "vectors"}: ${dropped.map((index) => index.name).join("; ")}.`}
          below={<><HowFar going={going} /><PageWillWait choices={dropped.map(({ kind, params }) => ({ kind, settings: params }))} /></>}
        >
          <BuildButton going={going} disabled={elsewhere} onBuild={again}>Build {one ? "it" : "them"} again</BuildButton>
          {!building && <Button ref={keepPlace} variant="ghost" onClick={letGo}>Dismiss</Button>}
        </Hint>
      </>
    );
  }
  if (!kinds.size) return <>{failed}{onItsWay}</>;
  if (kinds.size < 2) {
    const kind = kinds.has("hnsw") ? "ivf" : "hnsw";
    const settings = suggestedParams(recipeFor(kind), count, dim);
    return (
      <>
        {failed}
        <Hint
          title="Build a second index to compare it with" text={INDEXES[kind].idea}
          below={<><HowFar going={going} />{!going && <p className="text-sm text-fg-muted">{inALine({ kind, count, dim, settings })}</p>}<PageWillWait choices={[{ kind, settings }]} /></>}
        >
          <BuildButton going={going} disabled={elsewhere} onBuild={() => start({ kind })}>Build {indexName(kind)}</BuildButton>
          {seeIt}
        </Hint>
      </>
    );
  }
  if (going) return onItsWay;
  if (indexes.some((index) => index.benchmark)) return failed;
  const { title, learn } = guide("two-indexes");
  return <>{failed}<Hint title={title} text={learn}><a href="#benchmark" className={buttonClass({ variant: "secondary" })}>Benchmark</a>{seeIt}</Hint></>;
}

function Hint({ title, text, below, children }: { title?: string; text?: string; /** Under the button: how it is set, or how far it is. */ below?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="mt-6 border-t border-border pt-5">
      {title && <h3 className="text-[1.0625rem] font-semibold">{title}</h3>}
      {text && <p className="mt-0.5 max-w-[50ch] break-words text-fg-muted">{text}</p>}
      <div className={title ? "mt-4 flex flex-wrap items-center gap-x-5 gap-y-2" : "flex flex-wrap items-center gap-x-5 gap-y-2"}>{children}</div>
      {below && <div className="mt-3 empty:hidden">{below}</div>}
    </div>
  );
}
