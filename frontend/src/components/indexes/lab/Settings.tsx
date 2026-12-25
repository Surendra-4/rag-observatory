"use client";

import * as React from "react";
import { CopyButton } from "@/components/ui/CodeBlock";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { TermPill } from "@/components/ui/Term";
import type { InFaiss } from "@/lib/lab/compose";
import type { Settings } from "@/lib/lab/parts";
import { applying, recipeFor, suggestedParams } from "@/lib/lab/recipes";
import type { IndexKind, ParamSpec } from "@/lib/lab/types";
import { FAISS_WORDS } from "@/lib/learn/parts";
import { termOf } from "@/lib/learn/terms";
import { cn } from "@/lib/utils/cn";
import { formatNumber, plural } from "@/lib/utils/format";
import { BuildButton, HowFar, PageWillWait, StepsAhead, WhatItDid, type Asked } from "./Building";
import { suggestedFor } from "./plan";
import { useLabRoom } from "./room";
import { SettingSlider } from "./SettingSlider";

/** A recipe as it is set for the passages at hand. `chosen` is what someone chose, and stays; `settings` has the rest too, fitted to it. */
export type Setup = { kind: IndexKind; count: number; dim: number; chosen: Settings; settings: Settings };

/** Settings as sliders, each with the value that is suggested for it beside the others. */
export function Sliders({ of: { kind, count, dim, chosen, settings }, specs, onChoose, className }: {
  of: Setup; specs: readonly ParamSpec[]; onChoose: (key: string, value: number) => void; className?: string;
}) {
  return (
    <div className={cn("grid gap-x-14 gap-y-7", className)}>
      {specs.map((spec) => (
        <SettingSlider
          key={spec.key} kind={kind} spec={spec} settings={settings} suggested={suggestedFor(recipeFor(kind), chosen, spec.key, count, dim)} count={count} dim={dim}
          onChange={(value) => onChoose(spec.key, value)}
        />
      ))}
    </div>
  );
}

/** More settings than this make more than a line. */
const IN_A_LINE = 3;

/** How a recipe is set, in a line: "Suggested for 26 passages: cells 5, cells searched 4". */
export function inALine({ kind, count, dim, settings }: Omit<Setup, "chosen">): string {
  const recipe = recipeFor(kind);
  const suggested = suggestedParams(recipe, count, dim);
  const specs = applying(recipe, settings);
  const said = specs.slice(0, specs.length > IN_A_LINE ? IN_A_LINE - 1 : IN_A_LINE).map(({ key, label }) => `${label.toLowerCase()} ${formatNumber(settings[key])}`);
  if (specs.length > said.length) said.push(`and ${plural(specs.length - said.length, "more setting")}`);
  return `${specs.every(({ key }) => settings[key] === suggested[key]) ? `Suggested for ${plural(count, "passage")}` : "As you set it"}: ${said.join(", ")}`;
}

/** The button that builds a recipe as it is set. `label`: what it builds, for people who cannot see what the button stands beside. */
export function BuildIt({ of: { kind, settings }, refused, label, small, start, going }: { of: Setup; refused: boolean; label?: string; small?: boolean } & Pick<Asked, "start" | "going">) {
  const { building } = useLabRoom();
  return (
    <BuildButton small={small} name={label && `Build: ${label}`} going={going} disabled={refused || (!!building && !going)} onBuild={() => start({ kind, params: settings })}>Build</BuildButton>
  );
}

/** What is to be said of a build where it is asked for: how far it is and what it goes through, what came of it, or why it cannot be. Most of the time nothing. */
export function HowItWent({ of: { kind, count, dim, settings }, refused, going, error, built, className }: { of: Setup; /** Why there is no building it like this. */ refused: React.ReactNode; className?: string } & Omit<Asked, "start">) {
  return (
    <div className={cn("empty:hidden", className)}>
      <HowFar going={going} />
      <StepsAhead going={going} index={{ kind, params: settings, count, dim }} />
      {built && !going && <WhatItDid />}
      {refused}
      <PageWillWait choices={[{ kind, settings }]} />
      <ErrorBox className="mt-2" title="It could not be built" error={error} />
    </div>
  );
}

/** Why there is no building it like this: something is wrong with a setting, and `where` leads to the one that says what. */
export const CannotBuild = ({ where, onShow }: { where: string; onShow: () => void }) => (
  <p className="text-fg-muted">
    It cannot be built like this. <button type="button" className="link relative z-[1] text-fg" onClick={onShow}>{`“${where}” says why`}</button>
  </p>
);

/** The one line that makes the same index in FAISS, to copy, or why it has none like it. */
export function AsFaissWritesIt({ factory, why, level = 5 }: InFaiss & { level?: 3 | 5 }) {
  const Name = `h${level}` as const;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1"><Name className="font-semibold">{FAISS_WORDS.name}</Name><TermPill {...termOf("factory-string")} /></div>
      {factory
        ? <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2"><code className="min-w-0 break-all font-mono text-[0.9375rem]">{factory}</code><CopyButton text={factory} /></div>
        : <p className="mt-1 max-w-[50ch] text-fg-muted">{FAISS_WORDS.none} {why}</p>}
    </div>
  );
}
