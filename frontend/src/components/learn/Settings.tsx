"use client";

import * as React from "react";
import { ArrowUpIcon, ChevronIcon, MinusIcon, SortIcon } from "@/components/ui/icons";
import { TermPill } from "@/components/ui/Term";
import type { IndexKind } from "@/lib/lab/types";
import { ASPECTS, SETTINGS, type Aspect, type Effect, type SettingKey } from "@/lib/learn/indexes";
import { termOf } from "@/lib/learn/terms";
import { cn } from "@/lib/utils/cn";
import { recipeWith, settingAnchor, settingsOf } from "./anchors";
import { Aspects } from "./Aspects";
import { LABEL } from "./Part";
import { useOpened, type Arrival } from "./useArrival";

const CHANGES: Record<Effect["change"], { word: string; mark: React.ReactNode }> = {
  better: { word: "Better", mark: <ArrowUpIcon /> },
  worse: { word: "Worse", mark: <ArrowUpIcon className="rotate-180" /> },
  mixed: { word: "Mixed", mark: <SortIcon /> },
  same: { word: "Same", mark: <MinusIcon /> },
};

/** What raising each setting of an index does to all four aspects, in a word each; pressing a setting says why. */
export function Settings({ kind, arrival }: { kind: IndexKind; arrival: Arrival }) {
  const settings = settingsOf(kind);
  // A setting that several kinds have stands at each. Its address leads to the first.
  const addressed = settings.filter((key) => recipeWith(key)?.kind === kind);
  const [open, set] = useOpened(kind, addressed, [], settingAnchor, arrival);
  if (!settings.length) return null;
  return (
    <table className="block w-full max-w-[var(--measure)] text-start sm:table">
      <caption className={cn(LABEL, "block pb-1.5 text-start sm:table-caption")}>What raising each setting does</caption>
      {/* On a phone each cell names its column itself. */}
      <thead className="hidden text-sm text-fg-muted sm:table-header-group">
        <tr className="border-t border-accent">
          <th scope="col" className="px-0 py-2 text-start font-semibold">Setting</th>
          {Object.values(ASPECTS).map((aspect) => <th key={aspect} scope="col" className="w-[4.75rem] px-0 py-2 text-start font-semibold">{aspect}</th>)}
        </tr>
      </thead>
      <tbody className="block border-b border-border max-sm:border-t max-sm:border-t-accent sm:table-row-group">
        {settings.map((key) => (
          <Setting key={key} name={key} id={addressed.includes(key) ? settingAnchor(key) : undefined} open={open.includes(key)} onOpenChange={(on) => set(key, on)} />
        ))}
      </tbody>
    </table>
  );
}

function Setting({ name: key, id, open, onOpenChange }: { name: SettingKey; id?: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { label, what, raising } = SETTINGS[key];
  const why = React.useId();
  return (
    <>
      {/* Someone sent here finds its line right under the header, which is higher from 860px on. With more air, the row above would show, cut in half. */}
      <tr id={id} tabIndex={-1} className="grid grid-cols-4 border-t border-border py-2 focus:outline-none -scroll-mt-10 sm:table-row min-[860px]:-scroll-mt-4">
        <th scope="row" className="col-span-full p-0 text-start align-top font-semibold sm:py-2 sm:pe-3">
          <span className="flex flex-wrap items-center gap-x-2">
            <button type="button" aria-expanded={open} aria-controls={why} onClick={() => onOpenChange(!open)} className="inline-flex min-h-7 items-center gap-1.5 rounded text-start max-sm:min-h-10">
              {label}<ChevronIcon className={cn("text-fg-muted transition-transform duration-200", open && "rotate-180")} />
            </button>
            <TermPill {...termOf(key)} />
          </span>
        </th>
        {(Object.keys(ASPECTS) as Aspect[]).map((aspect) => {
          const { word, mark } = CHANGES[raising[aspect].change];
          return (
            <td key={aspect} className="p-0 align-top text-sm sm:py-2">
              <span className="block text-[0.8125rem] text-fg-muted sm:hidden">{ASPECTS[aspect]}</span>
              <span className="flex items-center gap-1 sm:h-7"><span aria-hidden="true" className="text-fg-muted">{mark}</span>{word}</span>
            </td>
          );
        })}
      </tr>
      <tr id={why} hidden={!open} className="max-sm:[&:not([hidden])]:block">
        <td colSpan={5} className="px-0 pb-3 pt-0 leading-relaxed max-sm:block [&>dl]:mt-2 [&>dl]:border-b-0">
          <p>{what}</p>
          <Aspects of={(aspect) => raising[aspect].text} />
        </td>
      </tr>
    </>
  );
}
