"use client";

import * as React from "react";
import { cn } from "@/lib/utils/cn";
import { moveTo } from "./keys";
import { OneRow } from "./OneRow";
import { useMedia } from "./useMedia";

interface TabItem {
  id: string;
  label: string;
}

/** From 1024px on: under each other, in sight below the header while the panel scrolls. */
const UPRIGHT = "lg:sticky lg:top-36 lg:flex-col lg:gap-y-0.5 lg:self-start lg:overflow-visible lg:border-b-0 xl:top-28";
/** There they are a quiet list, the open one on pale coral. */
const QUIET = "lg:min-h-10 lg:rounded lg:px-3 lg:py-1.5 lg:after:hidden lg:hover:bg-surface-raised lg:aria-[selected=false]:font-normal lg:aria-[selected=false]:text-fg lg:aria-selected:bg-accent-soft";

/**
 * A row of words on a fine rule that switch what is shown under them, with a coral line under the open one; the arrow keys,
 * Home and End move between them. The caller renders the panels, as `TabPanel` or as an element with the id `panel-<id>` and
 * the label `tab-<id>`.
 */
export function Tabs({ tabs, active, onChange, label = "Sections", upright = false, className }: {
  tabs: TabItem[]; active: string; onChange: (id: string) => void; label?: string;
  /** Beside the panels, like a menu, where there is room: from 1024px on, in a grid of the page's own. A row on anything narrower. */
  upright?: boolean;
  className?: string;
}) {
  const beside = useMedia("(min-width: 1024px)") && upright;
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const to = moveTo(e, tabs.findIndex((t) => t.id === active), tabs.length);
    if (to === null) return;
    e.preventDefault();
    onChange(tabs[to].id);
    document.getElementById(`tab-${tabs[to].id}`)?.focus();
  };
  return (
    <OneRow
      chosen={active} role="tablist" aria-label={label} aria-orientation={beside ? "vertical" : undefined} onKeyDown={onKeyDown}
      className={cn("tabs", upright && UPRIGHT, className)}
    >
      {tabs.map((t) => (
        <button
          key={t.id} type="button" role="tab" id={`tab-${t.id}`} aria-selected={t.id === active} aria-controls={`panel-${t.id}`}
          tabIndex={t.id === active ? 0 : -1} onClick={() => onChange(t.id)} className={cn("tab", upright && QUIET)}
        >
          {t.label}
        </button>
      ))}
    </OneRow>
  );
}

export function TabPanel({ id, active, children }: { id: string; active: string; children: React.ReactNode }) {
  if (id !== active) return null;
  return <div role="tabpanel" id={`panel-${id}`} aria-labelledby={`tab-${id}`}>{children}</div>;
}
