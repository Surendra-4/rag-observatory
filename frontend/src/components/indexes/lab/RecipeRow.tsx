"use client";

import * as React from "react";
import { indexInk, indexShape } from "@/components/charts/indexKinds";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ArrowRightIcon, ChevronIcon } from "@/components/ui/icons";
import { TermPill } from "@/components/ui/Term";
import { settingsOf } from "@/lib/lab/compose";
import { choicesFor, type ComposedRecipe } from "@/lib/lab/custom";
import type { Settings } from "@/lib/lab/parts";
import { EVERY_PART } from "@/lib/lab/parts/registry";
import { applying, checkParams, composedFor, suggestedParams } from "@/lib/lab/recipes";
import type { IndexKind, Recipe } from "@/lib/lab/types";
import { ASPECTS, INDEXES, type Aspect } from "@/lib/learn/indexes";
import { CHECK_WORDS } from "@/lib/learn/parts";
import { termOf } from "@/lib/learn/terms";
import { cn } from "@/lib/utils/cn";
import { useBuilds } from "./Builds";
import { HowItSearches } from "./Explained";
import { Fold } from "./Fold";
import { partsIn } from "./plan";
import { useLabRoom } from "./room";
import { AsFaissWritesIt, BuildIt, CannotBuild, HowItWent, inALine, Sliders, type Setup } from "./Settings";
import { NOT_YET, PartTerm } from "./YourOwn";

/** The mark of a kind as an engraving: its outline in a fine line, and hatched where the mark is solid. */
function Glyph({ kind }: { kind: IndexKind }) {
  const [hatch, ink] = [React.useId(), indexInk(kind)];
  return (
    <svg viewBox="-8 -8 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={0.9} strokeLinejoin="round" className="mt-1 h-7 w-7 shrink-0 overflow-visible text-accent">
      {ink && (
        <>
          <pattern id={hatch} width={1.5} height={1.5} patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M.75 0V1.5" strokeWidth={0.55} /></pattern>
          <path d={ink} fill={`url(#${hatch})`} stroke="none" />
        </>
      )}
      <path d={indexShape(kind)} />
    </svg>
  );
}

/**
 * One way to arrange the passages, a line of the catalogue: what it is called, its idea, and the button that builds it as
 * it is set. Pressed anywhere else the line opens into what there is to set and to know, each behind a line of its own.
 */
export function RecipeRow({ recipe, open, onToggle }: { recipe: Recipe; open: boolean; onToggle: () => void }) {
  const { status, data } = useLabRoom();
  const { chosenOf, choose, openOwn, asked } = useBuilds();
  const id = React.useId();
  const [setting, setSetting] = React.useState(false);
  // However the line came to be closed, it opens again as it first did.
  React.useEffect(() => { if (!open) setSetting(false); }, [open]);
  const { kind, name } = recipe;
  const { idea, trade, choose: whenToChoose } = INDEXES[kind];

  // What was chosen stays, and the rest is fitted to it. So only a choice can be a problem, and then the slider tells of it.
  const chosen = chosenOf(kind);
  const own = kind === "custom";
  const setup: Setup | null = kind !== "flat" && !own && status === "ready" && data
    ? { kind, count: data.vectors.count, dim: data.vectors.dim, chosen, settings: suggestedParams(recipe, data.vectors.count, data.vectors.dim, chosen) }
    : null;
  const refused = !!setup && checkParams(recipe, setup.settings, setup.count, setup.dim).length > 0;
  const build = asked(kind);
  const showSettings = () => {
    if (!open) onToggle();
    setSetting(true);
  };
  return (
    <li>
      <div className="group relative grid grid-cols-[1.75rem_minmax(0,1fr)_auto] items-start gap-x-3.5 gap-y-1 py-3 [@container(min-width:46rem)]:grid-cols-[1.75rem_minmax(0,17rem)_minmax(0,1fr)_7.5rem_1.25rem] [@container(min-width:46rem)]:gap-x-5">
        <Glyph kind={kind} />
        <div className="flex min-h-9 min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5">
          <h4 className="font-display text-[1.1875rem] font-normal leading-7">
            {/* The whole line can be pressed; the term and the button on it answer by themselves. */}
            <button
              type="button" aria-expanded={open} aria-controls={id} onClick={onToggle}
              className="text-start after:absolute after:-inset-x-3 after:inset-y-0 after:rounded after:content-[''] hover:after:bg-fg/[0.03] focus-visible:outline-none focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-accent"
            >
              {name}
            </button>
          </h4>
          <TermPill {...termOf(kind)} name={name} />
        </div>
        <p className="col-start-2 text-[0.9375rem] leading-[1.45] text-fg-muted [@container(min-width:46rem)]:col-start-3 [@container(min-width:46rem)]:row-start-1 [@container(min-width:46rem)]:pt-[0.4375rem]">{idea}</p>
        <div className="relative z-[1] col-start-3 row-start-1 grid min-h-9 items-center justify-self-end [@container(min-width:46rem)]:col-start-4">
          {kind === "flat" ? <Badge>Always there</Badge>
            : own ? <Button variant="secondary" size="sm" onClick={() => openOwn(chosen)}>Choose parts</Button>
              : setup && <BuildIt small of={setup} label={name} refused={refused} start={build.start} going={build.going} />}
        </div>
        <span aria-hidden="true" className="col-start-3 row-start-2 grid h-7 place-items-center self-end justify-self-end text-fg-muted [@container(min-width:46rem)]:col-start-5 [@container(min-width:46rem)]:row-start-1 [@container(min-width:46rem)]:h-9 [@container(min-width:46rem)]:self-start"><ChevronIcon className={cn("transition-transform duration-200", open && "rotate-180")} /></span>
      </div>
      {setup && (
        <HowItWent
          of={setup} going={build.going} error={build.error} built={build.built} className="max-w-[44rem] pb-4 ps-[2.625rem] [@container(min-width:46rem)]:ps-12"
          refused={refused && <CannotBuild where="Settings" onShow={showSettings} />}
        />
      )}
      <div id={id} hidden={!open} className="pb-6 [@container(min-width:46rem)]:ps-12">
        {open && (
          <>
            {kind !== "flat" && !own && (setup ? !refused && <p className="pb-2 text-[0.9375rem]">{inALine(setup)}</p> : <p className="pb-2 text-fg-muted">{NOT_YET[status]}</p>)}
            <div className="divide-y divide-border border-y border-border [&>details>summary]:w-full [&>details>summary]:justify-between">
              {setup && (
                <Fold title="Settings" open={setting} onToggle={() => setSetting(!setting)}>
                  <Sliders of={setup} specs={applying(recipe, setup.settings)} onChoose={(key, value) => choose(kind, { ...chosen, [key]: value })} className="pb-7 pt-3 [@container(min-width:46rem)]:grid-cols-2" />
                </Fold>
              )}
              {setup && <Parts of={setup} refused={refused} onOpen={openOwn} />}
              {/* With nothing to build, how it searches is what someone opens it for. */}
              <Fold title="How a search goes" startsOpen={kind === "flat"}><div className="pb-5"><HowItSearches kind={kind} /></div></Fold>
              <Fold title="What it saves, and what that costs">
                <dl className="grid gap-x-14 gap-y-3 pb-5 pt-1 [@container(min-width:46rem)]:grid-cols-2">
                  {(Object.keys(ASPECTS) as Aspect[]).map((aspect) => (
                    <div key={aspect}><dt className="font-semibold">{ASPECTS[aspect]}</dt><dd className="max-w-[56ch] text-fg-muted">{trade[aspect]}</dd></div>
                  ))}
                  <div><dt className="font-semibold">When to choose it</dt><dd className="max-w-[56ch] text-fg-muted">{whenToChoose}</dd></div>
                </dl>
              </Fold>
            </div>
          </>
        )}
      </div>
    </li>
  );
}

/** Of a kind that is put together from parts: which they are, and the line FAISS makes the same from. */
function Parts({ of: { kind, dim, chosen, settings }, refused, onOpen }: { of: Setup; refused: boolean; onOpen: (settings: Settings) => void }) {
  const composed = composedFor(kind);
  if (!composed) return null;
  return (
    <Fold title="What it is made of">
      <div className="space-y-5 pb-5 pt-2">
        <MadeOf recipe={composed} settings={settings} onOpen={() => onOpen({ ...choicesFor(composed.planOf(settings)), ...chosen })} />
        {!refused && <AsFaissWritesIt {...composed.inFaiss(settings, dim)} />}
      </div>
    </Fold>
  );
}

/** The parts of a kind in the order the vectors go through them, and the way to change them. */
function MadeOf({ recipe, settings, onOpen }: { recipe: ComposedRecipe; settings: Settings; onOpen: () => void }) {
  const plan = recipe.planOf(settings);
  const checked = settingsOf(plan, EVERY_PART).some(({ station }) => station === null);
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
      <ol className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
        {partsIn(plan).map(({ id }, i) => {
          const { name, term } = EVERY_PART[id];
          return <li key={id} className="flex items-center gap-2.5">{i > 0 && <Then />}{name}<PartTerm id={id} name={name} term={term} /></li>;
        })}
        {checked && <li className="flex items-center gap-2.5"><Then />{CHECK_WORDS.name}</li>}
      </ol>
      <Button size="sm" variant="secondary" onClick={onOpen}>Open in “Your own”</Button>
    </div>
  );
}

const Then = () => <ArrowRightIcon className="shrink-0 text-fg-muted" />;
