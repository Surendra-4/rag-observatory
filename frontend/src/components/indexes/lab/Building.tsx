"use client";

import * as React from "react";
import { indexName } from "@/components/charts/indexKinds";
import { Button } from "@/components/ui/Button";
import { StopIcon } from "@/components/ui/icons";
import { Note } from "@/components/ui/Note";
import { Numeral } from "@/components/ui/Numeral";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { useToast } from "@/components/ui/Toast";
import type { BuildRequest } from "@/lib/lab/client";
import type { IndexKind } from "@/lib/lab/types";
import { formatTime } from "@/lib/utils/format";
import { buildSteps } from "./buildSteps";
import { useDropped, useLabRoom, type RoomIndex } from "./room";
import { keepPlace } from "./RoomSection";
import { buildTime, roughTime, type Choice } from "./stress";
import { useWaiting } from "./useWaiting";

/** The build that was asked for in one place: only just begun, or going on for long enough to say so. Null for none. */
export type Going = "begun" | "lasting" | null;

export type Start = (request: BuildRequest) => void;

/** Where a build was asked for: at the top of the room, on the line of a kind, or with null at what to do next. */
export type From = "top" | IndexKind | null;

/** Where a build is asked for: what starts it, how far it is if it was asked for here, and what came of the latest one. */
export type Asked = { start: Start; going: Going; error: Error | null; /** Its card is still there. */ built: boolean };

/** Builds, and says so once an index stands. `from`: where the latest build was asked for; `error`: why it failed; `built`: it did not, and its index is still there. */
export function useBuilding() {
  const { build, indexes } = useLabRoom();
  const { buildAgain } = useDropped();
  const toast = useToast();
  const [latest, setLatest] = React.useState<{ from: From; error: Error | null; id?: string }>({ from: null, error: null });
  const here = React.useRef(false);
  React.useEffect(() => {
    here.current = true;
    return () => { here.current = false; };
  }, []);

  /** `work` resolves with the index to tell of, or null if it was stopped. */
  const attempt = async (from: From, work: () => Promise<RoomIndex | null>) => {
    setLatest({ from, error: null });
    try {
      const index = await work();
      if (!index) return;
      setLatest({ from, error: null, id: index.id });
      toast(`Built ${index.name} in ${formatTime(index.buildMs)}`);
    } catch (error) {
      if (here.current) setLatest({ from, error: error as Error });
      else toast(`An index could not be built. ${(error as Error).message}`, "problem"); // in another room by now
    }
  };
  const start = (request: BuildRequest, from: From) => void attempt(from, () => build(request));
  const again = () => void attempt(null, async () => {
    await buildAgain();
    return null; // the cards coming back say it
  });
  const { id, ...rest } = latest;
  return { ...rest, built: indexes.some((index) => index.id === id), start, again };
}

/** Leads from where a build was asked for to the line of its index, which has a place of its own below all the kinds. */
export const WhatItDid = () => <a href="#your-indexes" className="link py-1 text-[0.9375rem]">See what the build did</a>;

/** From this many milliseconds on, a page that stands still looks broken. */
const LONG_MS = 1000;

/** Said where indexes are built if this browser has workers and the lab's own did not start, in the lab's words. Nothing where it did. */
export function WorkerProblem() {
  const problem = useLabRoom().lab?.workerProblem;
  return problem && <Note tone="warning" className="mt-6">{problem}</Note>;
}

/** Said before a long build where the lab has no worker: it holds the page up until it is over, and nothing can stop it. */
export function PageWillWait({ choices }: { choices: readonly Choice[] }) {
  const { lab, data } = useLabRoom();
  if (!lab?.onPageThread || !data) return null;
  const ms = choices.reduce((sum, choice) => sum + buildTime(choice, data.vectors), 0);
  if (ms < LONG_MS) return null;
  return <p className="mt-2 w-full max-w-[50ch] text-sm text-fg-muted">This page cannot build in the background. Until it is done the page will not respond, for {roughTime(ms)}.</p>;
}

/** How far a build is that goes on for long enough to say so, or what it waits for. The button that stops it is the one that started it. */
export function HowFar({ going, className }: { going: Going; className?: string }) {
  const { building } = useLabRoom();
  const waiting = useWaiting("build");
  if (going !== "lasting" || !building) return null;
  return (
    <ProgressBar
      className={className} value={building.progress > 0 ? building.progress * 100 : null}
      label={building.turn ? `Building ${indexName(building.kind)}` : `${waiting}. ${indexName(building.kind)} comes next.`}
    />
  );
}

/** What a build goes through, a line for each step, while it goes on. What came of each is said once the index stands. */
export function StepsAhead({ going, index }: { going: Going; index: Parameters<typeof buildSteps>[0] }) {
  if (going !== "lasting") return null;
  return (
    <ol className="mt-3 text-[0.9375rem] text-fg-muted">
      {buildSteps(index, null).map(({ name }, i) => <li key={name} className="flex items-baseline gap-x-3 py-0.5"><Numeral n={i + 1} className="w-7" />{name}</li>)}
    </ol>
  );
}

/**
 * Starts a build, and stops it while it goes on. It is one and the same button throughout and never disabled by its own
 * build, so the keyboard does not lose its place. Without `onBuild` there is only a build to stop. `main`: it is the one
 * main action of the room, for as long as there is nothing to stop.
 */
export function BuildButton({ children, name, going, disabled, loading, small, main, onBuild }: {
  children?: React.ReactNode; /** What it is called where the words on it are not enough. */ name?: string; going: Going; disabled?: boolean;
  /** What it builds from is still on its way. */ loading?: boolean; small?: boolean; main?: boolean; onBuild?: () => void;
}) {
  const { stopBuild } = useLabRoom();
  const lasting = going === "lasting";
  const press = (event: React.MouseEvent) => {
    if (event.detail > 1) return; // The second half of a double click is no second wish: a small index is built by then.
    if (lasting) stopBuild();
    else if (!going) onBuild?.();
  };
  return (
    <Button
      ref={keepPlace} variant={main && !lasting ? "primary" : "secondary"} size={small ? "sm" : "md"} disabled={disabled} loading={loading}
      aria-label={lasting ? undefined : name} aria-busy={loading || going === "begun" || undefined} onClick={press}
    >
      {lasting ? <><StopIcon />Stop</> : children}
    </Button>
  );
}
