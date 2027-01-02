"use client";

import * as React from "react";
import Link from "next/link";
import { fromTheTextbook } from "@/lib/evaluate/textbook";
import { workedOnRun } from "@/lib/evaluate/worked";
import { COMES_WITH, metricOf, toldIn, wordsOf } from "@/lib/evaluate/words";
import type { Measured } from "@/lib/evaluate/order";
import { toTheCourse } from "@/lib/learn/inTheCourse";
import { cn } from "@/lib/utils/cn";
import { WorkedExample } from "./WorkedExample";

/** What a metric needs beside a question, in a few words. */
function needsOf(id: string): string[] {
  const needs = metricOf(id)?.needs ?? [];
  return [
    ...(needs.includes("marks") ? ["marked words"] : []),
    ...(needs.includes("right_answer") ? ["your right answer"] : []),
    ...(needs.includes("judge") ? ["a judged answer"] : needs.includes("answer") ? ["a written answer"] : []),
  ];
}

/**
 * One metric to choose: its plain name with the usual term, what it is, an example worked out, and what it does not say. Once there
 * is a run with it, the example is one of the reader's own questions.
 */
export function MetricCard({ id, k, ticked, onTick, offered, run, average }: {
  id: string;
  k: number;
  ticked: boolean;
  onTick: (on: boolean) => void;
  /** This server can measure it. */
  offered: boolean;
  /** The run that is shown under Results. */
  run: Measured | null;
  average: number | null | undefined;
}) {
  const own = React.useId();
  const { name, term, what, doesNotSay, elsewhere } = wordsOf(id);
  const yours = run && workedOnRun(id, run, average);
  const example = yours ?? fromTheTextbook(id);
  const leader = COMES_WITH[id];
  const place = toldIn(id);
  const explained = place && toTheCourse(place);
  const needs = needsOf(id);
  const notes = [
    needs.length ? `Needs ${needs.join(" and ")}.` : "Needs nothing but the question.",
    ...(leader ? [`Always measured beside “${wordsOf(leader).name}”.`] : []),
    ...(offered ? [] : ["This server cannot measure it yet."]),
  ];
  return (
    <li className="grid gap-x-10 gap-y-4 py-7 lg:grid-cols-[15.5rem_minmax(0,1fr)]">
      <div className="min-w-0">
        <div className="flex items-start gap-3">
          <input
            type="checkbox" id={own} checked={ticked && offered} disabled={!offered} onChange={(e) => onTick(e.target.checked)} aria-describedby={`${own}-what ${own}-needs`}
            // The space around it answers too, so a thumb can find it.
            className="checkbox mt-0.5 after:absolute after:-inset-3"
          />
          <div className="min-w-0">
            <h3 className="text-[1.0625rem] leading-6"><label htmlFor={own} className={cn(offered && "cursor-pointer")}>{name}</label></h3>
            <p className="mt-0.5 text-sm leading-snug text-fg-muted">{term.replace("@K", `@${k}`)}</p>
          </div>
        </div>
        <p id={`${own}-needs`} className="mt-3 text-pretty text-sm leading-normal ps-8 text-fg-muted">{notes.join(" ")}</p>
        {explained && <p className="mt-2 text-pretty text-sm leading-normal ps-8">How it works: <Link href={explained.href} className="link py-1">{explained.label}</Link></p>}
      </div>
      <div className="min-w-0">
        <p id={`${own}-what`} className="max-w-[66ch] text-pretty">{what(k)}</p>
        <div className="mt-4 grid gap-x-10 gap-y-4 md:grid-cols-2">
          {example && (
            <div className="min-w-0">
              <p className="mb-1.5 text-sm font-semibold">{yours ? (yours.question === null ? "In your run" : "On a question of yours") : "For example"}</p>
              <WorkedExample id={id} worked={example} />
            </div>
          )}
          <div className="min-w-0">
            <p className="mb-1.5 text-sm font-semibold">What it won’t tell you</p>
            <p className="max-w-[46ch] text-pretty text-[0.9375rem] leading-normal text-fg-muted">{doesNotSay(k)}</p>
            {elsewhere && <p className="mt-2 max-w-[46ch] text-pretty text-[0.9375rem] leading-normal text-fg-muted"><span className="font-medium text-fg">Elsewhere.</span> {elsewhere}</p>}
          </div>
        </div>
      </div>
    </li>
  );
}
