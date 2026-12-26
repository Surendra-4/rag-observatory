"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/FormError";
import { Note } from "@/components/ui/Note";
import { ProgressBar } from "@/components/ui/ProgressBar";
import type { SavedPipeline } from "@/lib/api/pipelines";
import { same } from "@/lib/pipelines/pipeline";
import { PRESETS } from "@/lib/pipelines/presets";
import { room, type Making } from "@/lib/pipelines/room";
import { cn } from "@/lib/utils/cn";
import { formatNumber, plural } from "@/lib/utils/format";
import { APP_HOME } from "@/lib/utils/paths";
import "./build.css";
import { roughly, until } from "./times";
import { HOLDS_FOCUS } from "./useFocusStays";
import { useRoom } from "./useRoom";

/** What the bar says and the one thing to do next. */
interface Next {
  said: React.ReactNode;
  does?: { label: string; run: () => void; /** Not the next thing to do, only what can be done. */ quiet?: boolean };
  /** Beside it. */
  also?: { label: string; run: () => void };
}

/**
 * The bar at the foot of the room: what is not saved, then the passages that are not made, then the way into Ask. Its main button
 * is one and the same all the way, so that the keyboard keeps its place while its words change.
 */
export function FootBar() {
  const { opened, saving, problem, elsewhere, making } = useRoom();
  const router = useRouter();
  if (!opened) return null;
  const entry = room.entry();
  const mine = making && making.id === opened.id ? making : null;
  const next = room.unsaved() ? notSaved() : entry ? saved(entry, mine, () => router.push(APP_HOME)) : null;
  if (!next && !problem && !elsewhere) return null;
  const { does, also } = next ?? {};
  return (
    <div
      {...HOLDS_FOCUS} role="region" aria-label="This pipeline"
      // Its ground is a little wider than its rules, or the bullets and rings of what passes under it would stand out at its sides.
      className="build-bar sticky bottom-[var(--uploads-dock,0px)] z-20 mt-12 space-y-3 border-y border-border bg-bg py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] before:absolute before:-inset-x-2 before:inset-y-0 before:-z-10 before:bg-bg"
    >
      {problem && <FormError>{problem.message}</FormError>}
      {elsewhere && <Elsewhere other={elsewhere.other} />}
      {next && !elsewhere && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 sm:gap-x-8">
          {/* On a phone a short line has the button beside it, and the bar stays low. */}
          <div className={cn("min-w-0 flex-1 text-pretty", mine ? "basis-72" : "basis-44")}>{next.said}</div>
          <div className="flex flex-wrap items-center gap-2">
            {also && <Button size="sm" variant="ghost" onClick={also.run}>{also.label}</Button>}
            {/* The second half of a double click is no press on what the button has become. */}
            {does && <Button variant={does.quiet ? "secondary" : "primary"} loading={saving} onClick={(e) => { if (e.detail < 2) does.run(); }}>{does.label}</Button>}
          </div>
        </div>
      )}
    </div>
  );
}

function notSaved(): Next {
  const { opened } = room.getSnapshot();
  const { id, draft, before, name, savedName, preset } = opened!;
  const changed = room.changed();
  const what = same(draft, before)
    ? id === null ? `${PRESETS.find((one) => one.id === preset)?.name}, as it was put together` : `the name “${name.trim()}”`
    : changed.join(", ");
  return {
    said: <><span className="font-semibold">Not saved:</span> {what || `the name “${name.trim()}”`}</>,
    does: { label: "Save", run: () => void room.save() },
    also: same(draft, before) && savedName === null ? undefined : { label: "Undo", run: room.undo },
  };
}

function saved(entry: SavedPipeline, making: Making | null, ask: () => void): Next {
  const { id, name, in_use, set } = entry;
  const called = <span className="font-semibold">“<bdi>{name}</bdi>”</span>;
  const make = (label: string) => ({ label, run: () => void room.make(id) });
  if (making) {
    const far = <Progress making={making} />;
    if (making.state === "going" || making.state === "waiting") return { said: far, does: { label: "Stop", run: room.stopMaking, quiet: true } };
    return { said: far, does: make(making.state === "stopped" ? "Go on" : "Try again") };
  }
  if (set.state === "making") return { said: <>{called} has {formatNumber(set.made)}{set.of ? ` of its ${plural(set.of, "passage")}` : " of its passages"} made.</>, does: make("Go on") };
  if (set.state === "to_make") return { said: <>{called} is saved. It searches passages of its own, and they are not made yet<HowMany entry={entry} />.</>, does: make("Make the passages") };
  if (set.stale > 0) return { said: <>{plural(set.stale, "file")} {set.stale === 1 ? "was" : "were"} added or changed since the passages of {called} were made, and {set.stale === 1 ? "is" : "are"} not searched yet.</>, does: make("Make their passages") };
  if (!in_use) return { said: <>{called} is saved and ready.</>, does: { label: "Use it in Ask", run: () => void room.use(id) } };
  return { said: <>Ask goes through {called}.</>, does: { label: "Ask a question", run: ask } };
}

/** ": 412, in about a minute", as far as the server has said it. */
function HowMany({ entry }: { entry: SavedPipeline }) {
  const { checked } = useRoom();
  const answer = checked?.answer && same(checked.with, entry.pipeline) ? checked.answer : null;
  if (answer) return <>: {plural(answer.passages, "passage")}, in {roughly(answer.seconds)}</>;
  return entry.set.of ? <>: {plural(entry.set.of, "passage")}</> : null;
}

/** Seconds until `at`, counted down while it is on the page. */
function useSecondsTo(at: number | undefined): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (at === undefined) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [at]);
  return at === undefined ? 0 : Math.max(0, (at - now) / 1000);
}

function Progress({ making: { state, made, of, until: at, why } }: { making: Making }) {
  const left = useSecondsTo(at);
  const far = of ? `${formatNumber(made)} of ${plural(of, "passage")} made` : made ? `${plural(made, "passage")} made` : "Making the passages";
  return (
    <div className="max-w-[44rem]">
      <ProgressBar value={of ? (made / of) * 100 : null} label={far} name="Making the passages" />
      <p className="mt-1.5 text-sm text-fg-muted">
        {state === "going" && "You can go on in another room meanwhile. If you close this tab, what is made stays, and you can go on later."}
        {state === "waiting" && <>{why} It goes on in {until(left)}, as long as this tab is open.</>}
        {state === "stopped" && "Stopped. What is made stays."}
        {state === "no_room" && why}
        {state === "failed" && <>It did not go on. {why} What is made stays.</>}
      </p>
    </div>
  );
}

/** The same pipeline was changed in another tab or on another device. Nothing is lost until the person says which one holds. */
function Elsewhere({ other }: { other: SavedPipeline | null }) {
  return (
    <Note
      tone="warning" title="This pipeline was changed elsewhere"
      action={(
        <div className="flex flex-wrap gap-2">
          {other ? (
            <>
              <Button size="sm" variant="secondary" onClick={() => void room.keepMine()}>Save mine over it</Button>
              <Button size="sm" variant="secondary" onClick={room.takeTheirs}>Open the other one</Button>
            </>
          ) : <Button size="sm" variant="secondary" onClick={() => void room.save()}>Try again</Button>}
        </div>
      )}
    >
      {other ? "Another tab or device saved it after you opened it here. Your changes are still here, and not saved." : "Another tab or device saved it after you opened it here, and the other version did not load."}
    </Note>
  );
}
