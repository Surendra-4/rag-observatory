"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronIcon } from "@/components/ui/icons";
import type { SavedPipeline } from "@/lib/api/pipelines";
import { useAsk } from "@/lib/ask/AskContext";
import type { AskedThrough } from "@/lib/ask/pipelines";
import { useHasPipelines } from "@/lib/serverSays";
import { cn } from "@/lib/utils/cn";
import { formatNumber, plural } from "@/lib/utils/format";

const AS_THE_SITE = "As the site does it";
/** Coming back to the page asks the server at most this often. */
const QUIET_MS = 15_000;
/** From so many calls on it is said how many are left today. */
const FEW = 5;

/**
 * Which of their own pipelines the next question goes through, in the line of what it goes by. There only for who has one. It
 * takes what room its line has left and no more, so that the box above it stays where it is when the list comes in.
 */
export function PipelineChoice() {
  const { pipelines: { list, inUse, choose, read, leave }, busy } = useAsk();
  React.useEffect(() => {
    void read();
    let at = Date.now();
    const back = () => {
      if (document.visibilityState !== "visible" || Date.now() - at < QUIET_MS) return;
      at = Date.now();
      void read();
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      leave();
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [read, leave]);
  if (!list?.length) return null;
  return (
    <div className="flex min-w-0 flex-1 basis-20 [container-type:inline-size]">
      {/* Whole where the pointer rests on it: a name can be longer than its room. */}
      <label title={`Pipeline: ${inUse?.name ?? AS_THE_SITE}`} className={cn("relative flex min-h-9 min-w-0 cursor-pointer items-center gap-1.5 rounded focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent", busy && "opacity-60")}>
        <span aria-hidden="true" className="hidden [@container(min-width:9rem)]:inline">Pipeline</span>
        <span className="flex min-w-0 items-center gap-1 font-semibold text-fg">
          <select
            aria-label="Pipeline" value={inUse?.id ?? ""} disabled={busy} onChange={(e) => choose(e.target.value || null)}
            className="min-w-0 max-w-full cursor-pointer appearance-none truncate bg-transparent py-1 font-semibold [field-sizing:content] focus:outline-none disabled:cursor-not-allowed"
          >
            <option value="">{AS_THE_SITE}</option>
            {list.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
          <ChevronIcon className="pointer-events-none shrink-0 text-xs text-fg-muted" />
        </span>
      </label>
    </div>
  );
}

const Build = ({ children }: { children: React.ReactNode }) => <Link href="/build" className="link">{children}</Link>;

/** What a person should know of the pipeline in use before they ask, in one line under the choice. Mostly there is nothing. */
export function PipelineNote() {
  const { pipelines: { list, inUse, lost, problem, left, read }, conversation } = useAsk();
  const last = conversation?.turns.at(-1)?.pipeline;
  if (!list) {
    if (problem?.of !== "reading") return null;
    return <p className="w-full leading-snug">Your pipelines could not be loaded, so questions go as the site does it. <button type="button" onClick={() => void read()} className="link">Try again</button></p>;
  }
  if (!list.length && !lost && !last) return null;
  const deleted = lost ?? (last && !inUse && !list.some(({ id }) => id === last.id) ? last.name : null);
  const lines = [
    problem?.of === "choosing" && <>The server did not keep this choice, so it counts only until you load the page again. {problem.message}</>,
    deleted !== null && <>“<bdi>{deleted}</bdi>” was deleted. Questions go as the site does it now.</>,
    inUse && notMade(inUse.set, last?.id === inUse.id),
    list.length > 0 && left !== null && left <= FEW && <>{left ? plural(left, "call") : "No calls"} to the chat model left today.</>,
  ].filter(Boolean);
  if (!lines.length) return null;
  return <p role="status" className="w-full text-pretty leading-snug">{lines.map((line, i) => <React.Fragment key={i}>{i > 0 && " "}{line}</React.Fragment>)}</p>;
}

/** What a pipeline with passages of its own does not search yet. Every answer that `went` through it says so itself, and the line does not come and go with each. */
function notMade({ state, made, of, stale }: SavedPipeline["set"], went: boolean): React.ReactNode {
  if (state === "to_make") return <>The passages that it searches are not made yet. <Build>Make them in Build</Build> first.</>;
  if (went) return null;
  if (state === "making") return <>{of ? `${formatNumber(made)} of its ${plural(of, "passage")}` : plural(made, "passage")} {(of ?? made) === 1 ? "is" : "are"} made, the rest is not searched yet. <Build>Go on in Build</Build>.</>;
  return stale > 0 && <>{plural(stale, "file")} {stale === 1 ? "is" : "are"} not searched yet, because the passages for {stale === 1 ? "it" : "them"} are not made. <Build>Make them in Build</Build>.</>;
}

/** Which pipeline an answer went through: by its name of today, or by the one it had when it was deleted. */
export function Through({ pipeline, className }: { pipeline: AskedThrough | undefined; className?: string }) {
  const none = useHasPipelines() === false;
  const { list } = useAsk().pipelines;
  if (!pipeline || none) return null;
  const now = list?.find(({ id }) => id === pipeline.id);
  return <p className={cn("min-w-0 break-words", className)}>Through “<bdi>{(now ?? pipeline).name}</bdi>”{list && !now && ", deleted since"}</p>;
}
