"use client";

import * as React from "react";
import { intoView } from "@/components/citations/intoView";
import { TermPill } from "@/components/ui/Term";
import { Thread, ThreadStep } from "@/components/ui/Thread";
import { settingsOf, STATIONS, type Station } from "@/lib/lab/compose";
import type { ComposedRecipe } from "@/lib/lab/custom";
import type { Plan, Settings } from "@/lib/lab/parts";
import { EVERY_PART } from "@/lib/lab/parts/registry";
import { checkParams, composedFor, suggestedParams } from "@/lib/lab/recipes";
import type { ParamSpec } from "@/lib/lab/types";
import { INDEXES } from "@/lib/learn/indexes";
import { CHECK_WORDS, OWN_WORDS, STATION_WORDS, whatPartDoes } from "@/lib/learn/parts";
import { termOf } from "@/lib/learn/terms";
import { formatNumber, plural } from "@/lib/utils/format";
import type { Asked } from "./Building";
import { useBuilds } from "./Builds";
import { calledFor, chosenWith, partAt, partsIn, withItsParts, type PartId } from "./plan";
import { useLabRoom, type LabRoomValue } from "./room";
import { RoomSection } from "./RoomSection";
import { AsFaissWritesIt, BuildIt, CannotBuild, HowItWent, Sliders } from "./Settings";

/** A step of the thread: a station, or the check after them. */
type StepId = Station | "check";

/** Why a recipe has no settings to choose yet. */
export const NOT_YET: Partial<Record<LabRoomValue["status"], string>> = {
  loading: "Its settings come once your passages are here.",
  empty: "Add a file first: what fits depends on how many passages you have.",
  failed: "Its settings depend on your passages, which could not be loaded.",
};

/** The usual name of a part, which explains the part. "flat": the vectors themselves, kept as they are. */
export function PartTerm({ id, name, term }: { id: PartId | "flat"; name: string; term: string }) {
  // To the glossary, PCA is what draws the map.
  return <TermPill name={name} term={term} explanation={id === "pca" ? { text: whatPartDoes("change", id) } : termOf(id).explanation} />;
}

/** The last section of the room: the one kind that has no parts of its own, because a person chooses them. */
export function YourOwnSection() {
  const { status, data } = useLabRoom();
  const { chosenOf, choose, asked } = useBuilds();
  const recipe = composedFor("custom");
  if (!recipe) throw new Error("The lab has no recipe for an index of the person's own.");
  return (
    <RoomSection id="your-own" title={recipe.name} term={<TermPill {...termOf("custom")} name={recipe.name} />} description={INDEXES.custom.idea}>
      {status === "ready" && data
        ? <YourOwn recipe={recipe} count={data.vectors.count} dim={data.vectors.dim} chosen={chosenOf("custom")} onChoose={(settings) => choose("custom", settings)} {...asked("custom")} />
        : <p className="text-fg-muted">{NOT_YET[status]}</p>}
    </RoomSection>
  );
}

/** A recipe of numbered lines: the four stations every vector goes through with a choice at each, and the check after them. Beside it, what they make and the button that builds it. */
export function YourOwn({ recipe, count, dim, chosen: own, onChoose, start, going, error, built }: {
  recipe: ComposedRecipe; count: number; dim: number; chosen: Settings; onChoose: (chosen: Settings) => void;
} & Asked) {
  const chosen = withItsParts(recipe.kind, own);
  const settings = suggestedParams(recipe, count, dim, chosen);
  const setup = { kind: recipe.kind, count, dim, chosen, settings };
  const plan = recipe.planOf(settings);
  const placed = settingsOf(plan, EVERY_PART);
  const at = (id: StepId): ParamSpec[] => placed.filter(({ station }) => (station ?? "check") === id).map(({ spec }) => spec);
  const choose = (key: string, value: number) => onChoose(chosenWith(recipe, own, key, value, count, dim));

  const [open, setOpen] = React.useState<readonly StepId[]>([]);
  const step = (id: StepId) => ({
    id, anchor: anchorOf(id), n: STEPS.indexOf(id) + 1, open: open.includes(id),
    onOpenChange: (next: boolean) => setOpen((all) => (next ? [...all, id] : all.filter((one) => one !== id))),
  });

  const [problem] = checkParams(recipe, settings, count, dim);
  const where = problem && STEPS.find((id) => id === problem.key || at(id).some(({ key }) => key === problem.key));
  const showWhere = (id: StepId) => {
    setOpen((all) => [...all, id]);
    const place = document.getElementById(anchorOf(id));
    intoView(place, "start");
    place?.focus({ preventScroll: true });
  };
  const nameOf = (id: StepId) => (id === "check" ? CHECK_WORDS.name : choiceAt(recipe, id).label);

  const check = at("check");
  const nothing = !partsIn(plan).length;
  return (
    <div className="grid gap-x-16 gap-y-8 lg:grid-cols-[minmax(0,1fr)_21rem]">
      <Thread level={3} title="The stations" titleHidden>
        {STATIONS.map((station) => {
          const specs = at(station);
          const { label } = chosenAt(recipe, station, settings);
          const set = specs.map((spec) => `${spec.label.toLowerCase()} ${formatNumber(settings[spec.key])}`).join(", ");
          const refused = where === station;
          // What is wrong with a slider is said under it, and up here only while nobody can see it.
          const why = refused && (problem.key === station || !open.includes(station)) ? problem.message : null;
          return (
            <ThreadStep
              key={station} {...step(station)} name={nameOf(station)} status={refused ? "failed" : undefined} standing={refused ? "This does not fit." : undefined}
              result={why ? <span role="alert">{why}</span> : `${label}${set && `: ${set}`}`}
            >
              <Choice recipe={recipe} station={station} settings={settings} onChoose={(value) => choose(station, value)} />
              <p className="max-w-[60ch] text-fg-muted">{whatPartDoes(station, plan[station])}</p>
              <SetBefore plan={plan} station={station} specs={specs} nameOf={nameOf} at={at} />
              {specs.length > 0 && <Sliders of={setup} specs={specs} onChoose={choose} />}
            </ThreadStep>
          );
        })}
        {check.length > 0 ? (
          <ThreadStep {...step("check")} name={CHECK_WORDS.name} about={CHECK_WORDS.what} result={settings.rerank ? `${plural(settings.rerank, "passage")} compared again in full` : "Left out"}>
            <Sliders of={setup} specs={check} onChoose={choose} />
          </ThreadStep>
        ) : <ThreadStep {...step("check")} name={CHECK_WORDS.name} status="skipped" standing="Not needed." result={CHECK_WORDS.notNeeded} />}
      </Thread>
      {/* What the choices make. It stays beside them while they are open. */}
      <div className="min-w-0 space-y-5 lg:sticky lg:top-40 xl:top-28 lg:self-start lg:border-s lg:border-border lg:ps-8">
        {nothing ? <p className="max-w-[50ch] font-semibold">{OWN_WORDS.exactScan}</p> : (
          <div>
            <p className="font-display text-xl italic leading-snug">{calledFor(recipe.kind, settings)}</p>
            <div className="mt-4"><BuildIt of={setup} refused={!!where} start={start} going={going} /></div>
            <HowItWent of={setup} going={going} error={error} built={built} refused={where && <CannotBuild where={nameOf(where)} onShow={() => showWhere(where)} />} className="mt-4" />
          </div>
        )}
        {(nothing || !where) && <AsFaissWritesIt level={3} {...recipe.inFaiss(settings, dim)} />}
      </div>
    </div>
  );
}

const STEPS: readonly StepId[] = [...STATIONS, "check"];
const anchorOf = (id: StepId): string => `own-${id}`;

/** The choice at a station, as the recipe has it among its settings. One without a name would be a blank on the page, and is a mistake of ours. */
function choiceAt(recipe: ComposedRecipe, station: Station) {
  const { label, choices } = recipe.params.find(({ key }) => key === station) ?? {};
  if (!label || !choices) throw new Error(`“${recipe.name}” has nothing to choose at the station “${station}”.`);
  const nameless = choices.find((choice) => !choice.label);
  if (nameless) throw new Error(`The station “${station}” has no name for its choice ${nameless.value}.`);
  return { label, choices };
}

/** What is chosen there. */
function chosenAt(recipe: ComposedRecipe, station: Station, settings: Settings) {
  const chosen = choiceAt(recipe, station).choices.find(({ value }) => value === settings[station]);
  if (!chosen) throw new Error(`The station “${station}” has no choice ${settings[station]}.`);
  return chosen;
}

/** What can be done at a station, one of which is chosen. */
function Choice({ recipe, station, settings, onChoose }: { recipe: ComposedRecipe; station: Station; settings: Settings; onChoose: (value: number) => void }) {
  const group = React.useId();
  return (
    <fieldset className="min-w-0">
      <legend className="font-semibold">{STATION_WORDS[station].ask}</legend>
      {choiceAt(recipe, station).choices.map(({ value, label, term }) => (
        <div key={value} className="flex flex-wrap items-center gap-x-2.5">
          <label className="flex min-h-11 cursor-pointer items-center gap-3 sm:min-h-9">
            <input type="radio" name={group} checked={value === settings[station]} onChange={() => onChoose(value)} className="h-4 w-4 shrink-0" />
            {label}
          </label>
          {/* Beside the label and not in it: it explains the choice, and does not make it. */}
          {term && <PartTerm id={partAt(recipe.planOf({ ...settings, [station]: value }), station) ?? "flat"} name={label} term={term} />}
        </div>
      ))}
    </fieldset>
  );
}

/** Says where a setting is that two parts share: it stands at the first of them. */
function SetBefore({ plan, station, specs, nameOf, at }: { plan: Plan; station: Station; specs: readonly ParamSpec[]; nameOf: (id: StepId) => string; at: (id: StepId) => ParamSpec[] }) {
  const id = partAt(plan, station);
  const elsewhere = (id ? EVERY_PART[id].params : []).filter(({ key }) => !specs.some((spec) => spec.key === key));
  return elsewhere.map(({ key, label }) => {
    const first = STATIONS.find((one) => at(one).some((spec) => spec.key === key));
    return first && <p key={key} className="max-w-[50ch] text-fg-muted">{`“${label}” is set at “${nameOf(first)}”, for both.`}</p>;
  });
}
