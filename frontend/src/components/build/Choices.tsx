"use client";

import * as React from "react";
import { TermPill } from "@/components/ui/Term";
import type { Option, Stage } from "@/content/pipelines";
import type { Pipeline } from "@/lib/api/pipelines";
import { chooses, turned, whyNot } from "@/lib/pipelines/pipeline";
import { room } from "@/lib/pipelines/room";
import { OPTION_WORDS, type OptionWords } from "@/lib/pipelines/words";
import { cn } from "@/lib/utils/cn";
import { groupsOf, type Group } from "./groups";
import { useWork } from "./useRoom";

const LINE = "max-w-[58ch] text-pretty";

/** Every option of a stage with what it does, and a way to choose it. One that this server does not have says why. */
export function Choices({ stage }: { stage: Stage }) {
  const { draft } = useWork();
  return (
    <div className="space-y-8">
      {groupsOf(stage, draft).map((group) => <GroupOf key={group.id} group={group} />)}
    </div>
  );
}

function GroupOf({ group }: { group: Group }) {
  const { draft, site, server } = useWork();
  const name = React.useId();
  if (group.kind === "told") return <Told option={group.option} />;
  if (group.kind === "each") {
    return (
      <div className="divide-y divide-border border-y border-border">
        {group.options.map((option) => (
          <Row
            key={option.id} type="checkbox" words={OPTION_WORDS[option.id]} checked={chooses(draft, option)} onChange={(on) => room.put(turned(draft, option, on))}
            why={whyNot(option, server)} ofTheSite={chooses(site, option)}
          />
        ))}
      </div>
    );
  }
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 font-semibold">{group.asks}</legend>
      <div className="divide-y divide-border border-y border-border">
        {group.choices.map(({ key, words, option, chosen, choose }) => (
          <Row
            key={key} type="radio" name={name} words={words} checked={chosen(draft)} onChange={() => room.put(choose(draft))}
            why={option ? whyNot(option, server) : null} ofTheSite={chosen(site)}
          />
        ))}
      </div>
    </fieldset>
  );
}

/** Said of the option that a question goes through while a person chooses nothing. */
const OF_THE_SITE = "As the site does it";

function Row({ type, name, words, checked, onChange, why, ofTheSite }: {
  type: "radio" | "checkbox";
  /** Of the group, for a radio button. */
  name?: string;
  words: OptionWords;
  checked: boolean;
  onChange: (on: boolean) => void;
  /** Why it cannot be chosen here. */
  why: string | null;
  ofTheSite: boolean;
}) {
  const id = React.useId();
  // One that is on and not there can still be turned off, or nobody could put it right.
  const stuck = why !== null && (type === "radio" || !checked);
  return (
    <div className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-3 py-3">
      <input
        id={id} type={type} name={name} checked={checked} disabled={stuck} onChange={(e) => onChange(e.target.checked)}
        aria-describedby={cn(`${id}-what`, why !== null && `${id}-why`)}
        // Over the reach of its label, so that a press on it is its own.
        className={cn("z-[1]", type === "checkbox" ? "checkbox mt-0.5" : "relative mt-1 h-4 w-4 shrink-0 disabled:cursor-not-allowed")}
      />
      <div className="min-w-0">
        <p className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
          <label htmlFor={id} className={cn("relative font-semibold before:absolute before:-inset-y-2.5 before:-left-9 before:-right-2", stuck ? "cursor-not-allowed text-fg-muted" : "cursor-pointer")}>{words.name}</label>
          {words.term && <TermPill term={words.term} />}
          {ofTheSite && <span className="text-sm text-fg-muted">{OF_THE_SITE}</span>}
        </p>
        <p id={`${id}-what`} className={cn("mt-0.5 text-[0.9375rem] text-fg-muted", LINE)}>{words.what}</p>
        {why !== null && <p id={`${id}-why`} className={cn("mt-1 text-[0.9375rem] font-medium", LINE)}>Not available here. {why}</p>}
      </div>
    </div>
  );
}

/** How an option stands that has nothing to press. */
function standing(option: Option, draft: Pipeline): string | null {
  switch (option.id) {
    case "facts.from_the_file": return "Always on.";
    case "facts.in_the_text": return draft.searching.only.names_year === null
      ? "Off. It is used once you keep the search to a year, in the stage “Searching”." : `On, because the search is kept to passages that name ${draft.searching.only.names_year}.`;
    case "changed_file.keep_both": return "This is what happens on this site today, for every pipeline.";
    case "changed_file.replace": return "This is not set in a pipeline, since the file is the same for all of yours.";
    default: return null;
  }
}

function Told({ option }: { option: Option }) {
  const { draft, server } = useWork();
  const words = OPTION_WORDS[option.id];
  const why = whyNot(option, server);
  const stands = why === null ? standing(option, draft) : null;
  return (
    <div className="border-y border-border py-3">
      <p className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5"><span className="font-semibold">{words.name}</span>{words.term && <TermPill term={words.term} />}</p>
      <p className={cn("mt-0.5 text-[0.9375rem] text-fg-muted", LINE)}>{words.what}</p>
      {(why ?? stands) && <p className={cn("mt-1 text-[0.9375rem] font-medium", LINE)}>{why === null ? stands : `Not available here. ${why}`}</p>}
    </div>
  );
}
