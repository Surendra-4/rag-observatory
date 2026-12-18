"use client";

import * as React from "react";
import { SettingsPanel } from "@/components/dashboard/SettingsPanel";
import { PageHeader } from "@/components/ui/Page";
import { cn } from "@/lib/utils/cn";
import { ModelsTab } from "./ModelsTab";
import { RetrievalTab } from "./RetrievalTab";

const SECTIONS = [
  { id: "models", label: "Chat model", hint: "Who writes the answers", Panel: ModelsTab },
  { id: "retrieval", label: "Search", hint: "How files are searched", Panel: RetrievalTab },
  { id: "status", label: "Server", hint: "Status, cache, backend", Panel: SettingsPanel },
];

export function SettingsDashboard() {
  const [active, setActive] = React.useState("models");
  React.useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get("tab");
    if (SECTIONS.some((s) => s.id === wanted)) setActive(wanted!);
  }, []);
  const { Panel } = SECTIONS.find((s) => s.id === active)!;
  return (
    <>
      <PageHeader title="Settings" description="Only you, as the admin, can change these. They apply to everyone." />
      <div className="grid gap-8 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <nav aria-label="Settings" className="lg:sticky lg:top-28 lg:self-start">
          <ul role="tablist" aria-orientation="vertical" className="flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:gap-1">
            {SECTIONS.map((s) => (
              <li key={s.id} className="shrink-0">
                <button
                  type="button" role="tab" id={`tab-${s.id}`} aria-selected={s.id === active} aria-controls={`panel-${s.id}`} onClick={() => setActive(s.id)}
                  className={cn("w-full rounded-card px-4 py-3 text-left transition-colors", s.id === active ? "bg-sunken" : "hover:bg-surface-raised")}
                >
                  <span className="block font-bold">{s.label}</span>
                  <span className="hidden text-sm text-fg-muted lg:block">{s.hint}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <div role="tabpanel" id={`panel-${active}`} aria-labelledby={`tab-${active}`} className="min-w-0 max-w-[52rem]"><Panel /></div>
      </div>
    </>
  );
}
