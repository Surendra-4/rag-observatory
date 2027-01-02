"use client";

import * as React from "react";
import Link from "next/link";
import { STAGES, type Stage } from "@/content/pipelines";
import { toFinding } from "@/lib/learn/findings";
import { toTheCourse } from "@/lib/learn/inTheCourse";
import { stageOf } from "@/lib/pipelines/pipeline";
import { STAGE_WORDS } from "@/lib/pipelines/words";
import { cn } from "@/lib/utils/cn";
import { Choices } from "./Choices";
import { Cost } from "./Cost";
import { FindCopies } from "./FindCopies";
import { Settings } from "./Settings";
import { TryCut } from "./TryCut";
import { TryQuestion } from "./TryQuestion";
import { HOLDS_FOCUS } from "./useFocusStays";

/** The four parts of an open stage, the same ones each time: what it does, its settings, what it costs, and a trial. */
export function StagePanel({ id, level, onGo }: {
  id: string;
  /** Of the headings of its parts. */
  level: 4 | 5;
  /** Opens another stage. */
  onGo: (id: string) => void;
}) {
  const stage = stageOf(id);
  const words = STAGE_WORDS[id];
  const next = STAGES[STAGES.indexOf(stage) + 1];
  const explained = toTheCourse(words.chapter);
  return (
    <div>
      <div className="grid gap-x-12 gap-y-9 xl:grid-cols-[minmax(0,1fr)_19rem]">
        <Part title="What it does" level={level}>
          <Choices stage={stage} />
          <div className="mt-5 space-y-1 text-[0.9375rem]">
            <p>How it works: <Link href={explained.href} className="link py-1">{explained.label}</Link></p>
            {words.measured && <p>Measured here: <Link href={toFinding(words.measured).href} className="link">{toFinding(words.measured).label}</Link></p>}
          </div>
        </Part>
        <div className="min-w-0 space-y-9">
          <Part title="Settings" level={level}>{stage.settings.length ? <Settings stage={stage} /> : <p className="text-fg-muted">There is nothing to set here.</p>}</Part>
          <Part title="What it costs" level={level}><Cost stage={stage} /></Part>
        </div>
      </div>
      <Part title="Try it on your files" level={level} className="mt-10 border-t border-border pt-7">
        <TryIt stage={stage} onGo={onGo} />
      </Part>
      {next && (
        <p className="mt-10 border-t border-border pt-4">
          <button type="button" onClick={() => onGo(next.id)} className="link relative before:absolute before:-inset-x-2 before:-inset-y-3">Next: {STAGE_WORDS[next.id].name}</button>
        </p>
      )}
    </div>
  );
}

function Part({ title, level, className, children }: { title: string; level: 4 | 5; className?: string; children: React.ReactNode }) {
  const Title = `h${level}` as const;
  return (
    <div {...HOLDS_FOCUS} className={cn("min-w-0", className)}>
      <Title className="mb-3 font-display text-[1.375rem] font-normal leading-tight">{title}</Title>
      {children}
    </div>
  );
}

function TryIt({ stage, onGo }: { stage: Stage; onGo: (id: string) => void }) {
  const { trial, why } = STAGE_WORDS[stage.id];
  const said = why && <p className="max-w-[58ch] text-fg-muted">{why}</p>;
  if (trial === "none") {
    return (
      <div className="space-y-3">
        {said}
        {stage.id === "facts" && <button type="button" onClick={() => onGo("searching")} className="link relative before:absolute before:-inset-x-2 before:-inset-y-3">Open “{STAGE_WORDS.searching.name}”</button>}
      </div>
    );
  }
  return (
    <div className="space-y-6">
      {said}
      {trial === "copies" && <FindCopies />}
      {trial === "cut" ? <TryCut /> : <TryQuestion />}
    </div>
  );
}
