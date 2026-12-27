"use client";

import * as React from "react";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Field } from "@/components/ui/Input";
import { Note } from "@/components/ui/Note";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { Facts } from "@/components/ui/Section";
import { Select } from "@/components/ui/Select";
import { Slider } from "@/components/ui/Slider";
import type { Budget } from "@/lib/api/budget";
import type { RunEntry } from "@/lib/api/evaluate";
import { MOST_JUDGED, MOST_K, room } from "@/lib/evaluate/room";
import { longFor } from "@/lib/evaluate/values";
import { formatNumber, plural } from "@/lib/utils/format";
import { goTo, RoomPart } from "./RoomPart";
import { pipelineName } from "./Results";
import { useRoom } from "./useRoom";
import { CALLS_A_JUDGED_QUESTION } from "./WhatToMeasure";

/** A wait longer than this is told by the time of day it ends at. */
const LONG_MS = 10 * 60_000;

/** What a run is made of, what it takes, and how far it is. */
export function RunIt({ onWrite }: { onWrite: () => void }) {
  const { open, k, pipeline, pipelines, judged, budget, preparing, prepared, notMade, going, runs } = useRoom();
  const pipelineId = React.useId();
  const n = open.answer?.questions.length ?? 0;
  const area = React.useRef<HTMLDivElement>(null);
  const stage = going ? "going" : prepared ? "prepared" : "nothing";
  const last = React.useRef(stage);
  // The button that was pressed goes away with each step, and the focus would go with it.
  React.useEffect(() => {
    if (last.current !== stage && (!document.activeElement || document.activeElement === document.body)) area.current?.focus({ preventScroll: true });
    last.current = stage;
  }, [stage]);
  const chosen = room.chosen();
  const judges = room.judges();
  if (!n) return (
    <RoomPart id="run" description="A run asks every test question through a pipeline and works out the metrics you ticked.">
      <p className="text-fg-muted">It needs a test question first. <button type="button" onClick={onWrite} className="link">Write one</button></p>
      <div ref={area} role="group" aria-label="The run" tabIndex={-1} className="focus:outline-none">{going ? <div className="mt-6"><Progress /></div> : <Unfinished runs={runs.answer?.runs ?? []} />}</div>
    </RoomPart>
  );
  return (
    <RoomPart id="run" description={<>Every question of “{open.answer!.entry.name}” goes through the pipeline, and the {plural(chosen.length, "metric")} you ticked {chosen.length === 1 ? "is" : "are"} worked out.</>}>
      <div className="grid gap-x-14 gap-y-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 max-w-[34rem] space-y-7">
          <Field label="Pipeline" htmlFor={pipelineId} hint={<>What you save in <Link href="/build" className="link">Build</Link> stands here too.</>}>
            <Select
              id={pipelineId} value={pipeline ?? ""} onChange={(e) => room.setPipeline(e.target.value || null)}
              options={[{ value: "", label: pipelineName(null) }, ...(pipelines ?? []).map(({ id, name }) => ({ value: id, label: name }))]}
            />
          </Field>
          <Slider
            label="How many passages count" value={k} min={1} max={MOST_K} onChange={room.setK} format={(value) => (value === 1 ? "the first" : `the first ${value}`)}
            aside={<span className="text-sm text-fg-muted">K</span>} description="For the metrics that look at the top of what was found. Compare two runs with the same number."
          />
          {judges && (
            <Slider
              label="How many answers are judged" value={Math.min(judged, n, MOST_JUDGED)} min={0} max={Math.min(MOST_JUDGED, n)} onChange={room.setJudged} format={(value) => plural(value, "question")}
              description={judgedSays(budget)}
            />
          )}
        </div>
        <Left budget={budget} />
      </div>
      <div ref={area} role="group" aria-label="The run" tabIndex={-1} className="mt-8 border-t border-border pt-6 focus:outline-none">
        {going ? <Progress /> : prepared ? (
          <div className="max-w-[44rem]">
            <p className="text-[1.0625rem]">This run takes {plural(prepared.costs.searches, "search", "searches")}, <b>up to {plural(prepared.costs.calls, "call")}</b> to the chat model and <b>about {longFor(prepared.costs.seconds)}</b>. Nothing has been measured yet.</p>
            {prepared.costs.why && <p className="mt-2 max-w-[60ch] text-pretty text-fg-muted">{prepared.costs.why}</p>}
            <div className="mt-4 flex flex-wrap gap-3">
              <Button loading={preparing} onClick={() => void room.begin(prepared.body)}>Start measuring</Button>
              <Button variant="secondary" onClick={room.drop}>Do not run it</Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <Button loading={preparing} disabled={!chosen.length} onClick={() => void room.prepare()}>Measure {plural(n, "question")}</Button>
            <p className="max-w-[46ch] text-pretty text-[0.9375rem] text-fg-muted">
              {chosen.length ? `This takes ${plural(n, "search", "searches")}, one for each question. If it needs the chat model too, you are told how many calls and how long that takes before anything starts.` : <>Nothing is ticked. <button type="button" onClick={() => goTo("measure")} className="link">Choose what to measure</button></>}
            </p>
          </div>
        )}
        <ErrorBox title="No run was made" error={notMade} onRetry={() => void room.prepare()} className="mt-5 max-w-[44rem]" />
        <Unfinished runs={runs.answer?.runs ?? []} />
      </div>
    </RoomPart>
  );
}

function judgedSays(budget: Budget | null): string {
  const yours = budget?.why ? null : budget?.yours?.measuring;
  const each = `Each takes ${CALLS_A_JUDGED_QUESTION} calls to the chat model, and more if the pipeline asks it while it searches.`;
  if (!yours) return each;
  return `${each} ${yours.left ? `Your ${plural(yours.left, "call")} left today ${yours.left === 1 ? "is" : "are"} enough for ${formatNumber(Math.floor(yours.left / CALLS_A_JUDGED_QUESTION))} at most.` : "You have none left today."} The rest of a run goes on tomorrow.`;
}

/** What is left today, for everyone and for this account. Nothing on a server without limits. */
function Left({ budget }: { budget: Budget | null }) {
  const [calls, measuring] = [budget?.calls, budget?.yours?.measuring];
  if (!budget) return null;
  if (budget.why) return (
    <div className="min-w-0">
      <h3 className="font-semibold">Calls to the chat model</h3>
      <p className="mt-1.5 text-pretty text-[0.9375rem] text-fg-muted">{budget.why}</p>
    </div>
  );
  return (
    <div className="min-w-0">
      <h3 className="font-semibold">Calls to the chat model left today</h3>
      {calls || measuring ? (
        <>
          <Facts className="mt-1.5 text-[0.9375rem]" rows={[
            ...(measuring ? [["For you, for measuring", `${formatNumber(measuring.left)} of ${formatNumber(measuring.of)}`] as const] : []),
            ...(calls ? [["For everyone together", `${formatNumber(calls.left)} of ${formatNumber(calls.of)}`] as const] : []),
          ]} />
          <p className="mt-1.5 text-pretty text-sm text-fg-muted">Searches take none of them, unless the pipeline asks the chat model while it searches.{resets(measuring?.resets_at ?? calls?.resets_at ?? null)}</p>
        </>
      ) : <p className="mt-1.5 text-[0.9375rem] text-fg-muted">This server sets no limit.</p>}
    </div>
  );
}

const resets = (at: number | null) => (at ? ` The count starts again ${clock(at * 1000)}.` : "");

/** "at 02:00", or "tomorrow at 02:00". */
function clock(at: number): string {
  const [when, now] = [new Date(at), new Date()];
  const time = when.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (when.toDateString() === now.toDateString()) return `at ${time}`;
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return when.toDateString() === tomorrow.toDateString() ? `tomorrow at ${time}` : `on ${when.toLocaleDateString(undefined, { day: "numeric", month: "short" })} at ${time}`;
}

/** How far the run is that goes on now, why it waits and for how long. */
function Progress() {
  const { going, runs } = useRoom();
  const entry = runs.answer?.runs.find(({ id }) => id === going?.id);
  const [done, of] = [entry?.done ?? 0, entry?.of ?? 0];
  if (!going) return null;
  return (
    <div className="max-w-[44rem]">
      <ProgressBar value={of ? (100 * done) / of : null} label={of ? `${formatNumber(done)} of ${plural(of, "question")} measured` : "Measuring"} />
      {going.state === "waiting" && <Waits until={going.until!} why={going.why} />}
      {going.state === "failed" ? <ErrorBox title="Measuring has stopped" error={going.error!} onRetry={() => void room.go(going.id)} className="mt-5" />
        : (
          <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3">
            <Button variant="secondary" size="sm" onClick={room.stop}>Stop here</Button>
            <p className="max-w-[50ch] text-pretty text-sm text-fg-muted">The run keeps its place. You can close this page and go on another time.</p>
          </div>
        )}
      {going.state === "failed" && <p className="mt-3 text-sm text-fg-muted">What was measured so far is kept.</p>}
      {done > 0 && <button type="button" onClick={() => goTo("results")} className="link mt-3 inline-block text-[0.9375rem]">See the results so far</button>}
    </div>
  );
}

function Waits({ until, why }: { until: number; why?: string | null }) {
  const left = useSecondsTo(until);
  const long = until - Date.now() > LONG_MS;
  return (
    <Note className="mt-5" title={long ? `It goes on ${clock(until)}` : `It goes on in ${longFor(left)}`}>
      {why && <p>{why}</p>}
      <p>{long ? "It goes on by itself if this page is open then. If not, press “Go on” when you come back." : "It goes on by itself while this page is open."}</p>
    </Note>
  );
}

/** The seconds left, counted down for the eye. A screen reader is told once, by the room. */
function useSecondsTo(until: number): number {
  const seconds = () => Math.max(0, Math.ceil((until - Date.now()) / 1000));
  const [left, setLeft] = React.useState(seconds);
  React.useEffect(() => {
    setLeft(seconds());
    const timer = window.setInterval(() => setLeft(seconds()), 1000);
    return () => window.clearInterval(timer);
  }, [until]);
  return left;
}

/** Runs that were left in the middle: nothing of them is lost, and nothing goes on without a press. */
function Unfinished({ runs }: { runs: readonly RunEntry[] }) {
  const { going } = useRoom();
  const left = runs.filter(({ id, state }) => state !== "done" && id !== going?.id);
  if (!left.length || going) return null;
  return (
    <div className="mt-8 max-w-[44rem]">
      <h3 className="font-semibold">Not finished</h3>
      <ul className="mt-2 divide-y divide-border border-y border-border">
        {left.map(({ id, pipeline_name, test_set_name, done, of, goes_on_at, why }) => (
          <li key={id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-2.5">
            <p className="min-w-0"><cite className="font-display text-[1.0625rem] italic"><bdi>{pipelineName(pipeline_name)}</bdi></cite> <span className="text-[0.9375rem] text-fg-muted">on “{test_set_name}”, {formatNumber(done)} of {plural(of, "question")}{goes_on_at !== null && goes_on_at * 1000 > Date.now() && <>. It can go on {clock(goes_on_at * 1000)}{why ? <>: {why}</> : "."}</>}</span></p>
            <Button size="sm" variant="secondary" aria-label={`Go on with ${pipelineName(pipeline_name)} on ${test_set_name}`} onClick={() => { void room.openRun(id); void room.go(id); }}>Go on</Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
