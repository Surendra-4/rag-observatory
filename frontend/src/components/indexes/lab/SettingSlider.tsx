"use client";

import { Button } from "@/components/ui/Button";
import { AlertIcon, ChevronIcon } from "@/components/ui/icons";
import { Slider } from "@/components/ui/Slider";
import { TermPill } from "@/components/ui/Term";
import { checkParams, recipeFor } from "@/lib/lab/recipes";
import type { IndexKind, ParamSpec } from "@/lib/lab/types";
import { inARow } from "@/lib/lab/words";
import { ASPECTS, settingText, type Aspect, type Effect } from "@/lib/learn/indexes";
import { cn } from "@/lib/utils/cn";
import { formatNumber } from "@/lib/utils/format";
import { RaisingIt } from "./Explained";
import { highest, stopsOf } from "./stops";

const ALL = Object.keys(ASPECTS) as Aspect[];

/**
 * One setting of an index: what it is, what raising it trades, the suggested value, and what is wrong with the value it
 * has. `settings` holds all settings of the index, because how far one goes can depend on another.
 */
export function SettingSlider({ kind, spec, settings, suggested, count, dim, onChange, disabled }: {
  kind: IndexKind;
  spec: ParamSpec;
  settings: Readonly<Record<string, number>>;
  suggested: number;
  /** How many passages the index holds, and how many numbers a vector has. */
  count: number;
  dim: number;
  onChange: (value: number) => void;
  disabled?: boolean;
}) {
  const recipe = recipeFor(kind);
  const { key } = spec;
  const value = settings[key];
  const { what, raising } = settingText(key);
  const problem = checkParams(recipe, settings, count, dim).find((one) => one.key === key);
  const top = highest(recipe, spec, settings, count, dim);
  // A value that no longer fits keeps a stop of its own, past those that do.
  const stops = stopsOf(spec, top, [value, ...(suggested <= top ? [suggested] : [])]);
  const at = (one: number) => stops.indexOf(one);

  return (
    <div>
      <Slider
        label={spec.label} description={<>{what}<span className="mt-1 block text-fg">{inShort(raising)}</span></>}
        min={0} max={stops.length - 1} value={at(value)} suggested={suggested <= top ? at(suggested) : undefined}
        format={(stop) => formatNumber(stops[stop])} onChange={(stop) => onChange(stops[stop])} disabled={disabled}
        aside={<TermPill name={spec.label} term={key} explanation={{ text: <><p className="mb-3">{what}</p><RaisingIt setting={key} /></> }} />}
      />
      {problem && (
        <p role="alert" className="mt-2 flex items-start gap-2 font-semibold text-danger">
          <span aria-hidden="true" className="grid h-6 shrink-0 place-items-center"><AlertIcon /></span>
          {problem.message}
        </p>
      )}
    </div>
  );
}

/** "Raising it: better accuracy; worse speed, build time and memory." */
function inShort(raising: Readonly<Record<Aspect, Effect>>): string {
  const those = (change: Effect["change"]) => inARow(ALL.filter((aspect) => raising[aspect].change === change).map((aspect) => ASPECTS[aspect].toLowerCase()));
  const parts = [["better", "better"], ["worse", "worse"], ["mixed", "better or worse"]] as const;
  return `Raising it: ${parts.filter(([change]) => those(change)).map(([change, words]) => `${words} ${those(change)}`).join("; ")}.`;
}

/** Opens and closes the sliders of an index, for the end of the line it stands on. `controls` is the id of what they are in. */
export function SettingsButton({ of, open, controls, compact, onToggle }: {
  /** Whose they are, for people who cannot see what the button stands beside. */
  of: string;
  open: boolean;
  controls: string;
  /** Only the arrow on a phone, where the line is short. */
  compact?: boolean;
  onToggle: () => void;
}) {
  return (
    <Button variant="ghost" size="sm" className={cn("-me-4 shrink-0", !compact && "-my-2")} aria-expanded={open} aria-controls={controls} onClick={onToggle}>
      <span className={cn(compact && "max-sm:sr-only")}>Settings<span className="sr-only"> of {of}</span></span>
      <ChevronIcon className={cn("transition-transform duration-200", open && "rotate-180")} />
    </Button>
  );
}
