"use client";

import * as React from "react";
import Link from "next/link";
import { OpenPipelineFile } from "@/components/pipelines/OpenPipelineFile";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ConfirmButton } from "@/components/ui/ConfirmButton";
import { CheckIcon } from "@/components/ui/icons";
import { Section } from "@/components/ui/Section";
import type { SavedPipeline } from "@/lib/api/pipelines";
import { insideRange } from "@/lib/pipelines/pipeline";
import { lacking, pipelineOf, PRESETS, type Preset } from "@/lib/pipelines/presets";
import { room } from "@/lib/pipelines/room";
import { changesInWords, inWords } from "@/lib/pipelines/say";
import { formatNumber, plural } from "@/lib/utils/format";
import { ASK_ROOM } from "@/lib/utils/paths";
import { HOLDS_FOCUS } from "./useFocusStays";
import { useRoom, useWork } from "./useRoom";
import { Helped } from "@/components/learn/words";

/** What Ask goes through now, in one line of plain words. */
export function InUse() {
  const { answer } = useRoom();
  const { site, server } = useWork();
  const used = answer!.pipelines.find(({ in_use }) => in_use);
  return (
    <div {...HOLDS_FOCUS} className="flex flex-wrap items-center justify-between gap-x-10 gap-y-3 border-t border-border pt-4">
      <div className="min-w-0">
        <p className="flex flex-wrap items-baseline gap-x-2"><span className="font-semibold">In use in Ask:</span><cite className="min-w-0 break-words font-display text-[1.1875rem] italic leading-snug"><bdi>{used?.name ?? "As the site does it"}</bdi></cite></p>
        <p className="mt-0.5 max-w-[68ch] text-pretty text-fg-muted"><Helped text={inWords(used?.pipeline ?? site, site, server)} words={["chunk"]} />.{used && ["to_make", "making"].includes(used.set.state) && " Its passages are not all made yet."}</p>
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        {used && <Button size="sm" variant="secondary" onClick={() => void room.use(used.id, false)}>Ask as the site does it</Button>}
        <Link href={ASK_ROOM} className="link relative before:absolute before:-inset-x-2 before:-inset-y-3">Ask a question</Link>
      </div>
    </div>
  );
}

/** Opens something else in place of what is being worked on. Where that would lose changes, it takes a second press that says so. */
function Leave({ children, about, onLeave }: { children: string; about: string; onLeave: () => void }) {
  useRoom();
  if (room.touched()) return <ConfirmButton confirm="Give up changes" about={about} onConfirm={onLeave}>{children}</ConfirmButton>;
  return <Button size="sm" variant="secondary" aria-label={`${children} ${about}`} onClick={onLeave}>{children}</Button>;
}

// ---- One's own ------------------------------------------------------------- //

export function YourPipelines() {
  const { answer } = useRoom();
  const { pipelines, most } = answer!;
  if (!pipelines.length) return null;
  return (
    <Section title="Your pipelines" description={most === null ? undefined : `${formatNumber(pipelines.length)} of the ${formatNumber(most)} that an account can have.${pipelines.length >= most ? " Delete one to save another." : ""}`} actions={<OpenPipelineFile onOpened={room.take} />}>
      <ul {...HOLDS_FOCUS} aria-label="Your pipelines" className="divide-y divide-border border-b border-t border-b-border border-t-accent">
        {pipelines.map((entry) => <Mine key={entry.id} entry={entry} />)}
      </ul>
    </Section>
  );
}

/** How it stands with the passages of a pipeline. */
function passagesOf({ state, made, of, stale }: SavedPipeline["set"]): string {
  if (state === "library") return "Searches the passages your files have";
  if (state === "to_make") return "Its passages are not made yet";
  if (state === "making") return `${formatNumber(made)}${of ? ` of ${plural(of, "passage")}` : " passages"} made`;
  return `${plural(made, "passage")} made${stale ? `, ${plural(stale, "file")} not in them yet` : ""}`;
}

function Mine({ entry: { id, name, in_use, pipeline, set } }: { entry: SavedPipeline }) {
  const { opened, site, server } = useWork();
  const open = opened.id === id;
  return (
    <li {...HOLDS_FOCUS} className="flex flex-wrap items-center justify-between gap-x-8 gap-y-2.5 py-3.5">
      <div className="min-w-0 flex-1 basis-80">
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <cite className="min-w-0 break-words font-display text-[1.1875rem] italic leading-snug"><bdi>{name}</bdi></cite>
          {in_use && <Badge tone="accent">In use in Ask</Badge>}
        </p>
        <p className="max-w-[68ch] text-pretty text-[0.9375rem] text-fg-muted">{inWords(pipeline, site, server)}. {passagesOf(set)}.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {open ? <Open words="Open below" /> : <Leave about={name} onLeave={() => room.open(id)}>Open</Leave>}
        <ConfirmButton confirm="Delete pipeline" about={name} onConfirm={() => void room.remove(id)}>Delete</ConfirmButton>
      </div>
    </li>
  );
}

const Open = ({ words }: { words: string }) => <p className="flex min-h-9 items-center gap-1.5 text-sm font-semibold text-accent-text"><CheckIcon />{words}</p>;

// ---- To start from ------------------------------------------------------------- //

export function Presets() {
  // Whoever has pipelines finds it beside their list.
  const none = !useRoom().answer!.pipelines.length;
  return (
    <Section title="Start from one of these" description="Each changes some of the choices below and leaves the others as the site has them. None has been measured against the others yet." actions={none && <OpenPipelineFile onOpened={room.take} />}>
      <ul className="border-t border-accent max-lg:divide-y max-lg:divide-border lg:grid lg:grid-cols-4 lg:pt-5">
        {PRESETS.map((preset) => <One key={preset.id} preset={preset} />)}
      </ul>
    </Section>
  );
}

function One({ preset }: { preset: Preset }) {
  const { opened, site, server } = useWork();
  const changes = changesInWords(insideRange(site), pipelineOf(preset, site, server));
  const missing = lacking(preset, site, server);
  const open = opened.id === null && opened.preset === preset.id;
  return (
    <li {...HOLDS_FOCUS} className="flex min-w-0 flex-col items-start gap-3 max-lg:py-4 lg:border-s lg:border-border lg:px-5 lg:first:border-s-0 lg:first:ps-0 lg:last:pe-0">
      <div className="min-w-0 lg:flex-1">
        <h3 className="font-display text-[1.3125rem] font-normal italic leading-tight">{preset.name}</h3>
        <p className="mt-1 max-w-[50ch] text-pretty text-[0.9375rem] text-fg-muted">{preset.for}</p>
        {changes.length > 0 ? (
          <ul aria-label={`What ${preset.name} changes`} className="mt-2.5 list-disc space-y-0.5 ps-4 text-[0.9375rem] leading-snug">
            {changes.map((change) => <li key={change}>{change}</li>)}
          </ul>
        ) : <p className="mt-2.5 text-[0.9375rem]">Changes nothing.</p>}
      </div>
      {missing.length > 0 ? <p className="text-sm font-medium">Not available here: this server does not have {missing.map((one) => `“${one}”`).join(" and ")} yet.</p>
        : open ? <Open words="Open below" />
        : <Leave about={preset.name} onLeave={() => room.start(preset.id)}>Start from it</Leave>}
    </li>
  );
}
