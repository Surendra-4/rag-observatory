"use client";

import * as React from "react";
import Link from "next/link";
import { IndexMark } from "@/components/charts/IndexTag";
import { ChevronIcon } from "@/components/ui/icons";
import { Note } from "@/components/ui/Note";
import { TermPill } from "@/components/ui/Term";
import type { StudySetup } from "@/lib/api/study";
import { EVERY_RECIPE, FAMILIES } from "@/lib/lab/recipes";
import type { IndexKind } from "@/lib/lab/types";
import { FAMILY_WORDS, INDEXES, SMALL_LIBRARY_NOTE } from "@/lib/learn/indexes";
import { learnHref, termOf } from "@/lib/learn/terms";
import { cn } from "@/lib/utils/cn";
import { indexAnchor, recipeWith, settingAnchor, settingsOf } from "./anchors";
import { Aspects } from "./Aspects";
import { Chapter, OpenAll } from "./Chapter";
import { Choices } from "./Choices";
import { Drawing } from "./drawings/Drawing";
import styles from "./learn.module.css";
import { LEAD, NAME } from "./Lesson";
import { MeasuredHere } from "./MeasuredHere";
import { InOrder, LABEL, Part, SeeLink, signUpFor } from "./Part";
import { SECTION } from "./SectionTitle";
import { whyNoServerIndexes } from "./ServerFacts";
import { Settings } from "./Settings";
import { useOpened, type Arrival } from "./useArrival";

const LAB = { own: { href: "/indexes", text: "Build an index" }, visitor: signUpFor("/indexes", "Sign up to build one") };

const KINDS = EVERY_RECIPE.map(({ kind }) => kind);

/** Where in a kind someone can be sent: to the kind, or to a setting whose address is there. */
const addressesIn = (kind: IndexKind) => [indexAnchor(kind), ...settingsOf(kind).filter((key) => recipeWith(key)?.kind === kind).map(settingAnchor)];

/**
 * The kinds of index, by the idea they rest on. The idea of each, its figure and how a search goes are in sight, and what
 * it gives and costs, when to choose it and what its settings trade open below that.
 */
export const Kinds = React.memo(function Kinds({ setup, arrival }: { setup: StudySetup; arrival: Arrival }) {
  const [open, set] = useOpened("kinds", KINDS, [], addressesIn, arrival);
  const allOpen = open.length === KINDS.length;
  const noServerIndexes = whyNoServerIndexes(setup);
  return (
    <Chapter id="indexes" action={<OpenAll what="kind" open={allOpen} onPress={() => KINDS.forEach((kind) => set(kind, !allOpen))} />}>
      <div className={styles.indent}>
        <h3 className={NAME}>{SMALL_LIBRARY_NOTE.title}</h3>
        <div className="reading mt-2 space-y-4">{SMALL_LIBRARY_NOTE.paragraphs.map((text) => <p key={text}>{text}</p>)}</div>
        <div className="mt-4"><MeasuredHere id="indexes" /></div>
        <Overview />
      </div>
      {FAMILIES.map(({ id: family, kinds }) => (
        <div key={family} className="mt-16">
          <h3 className={cn(styles.indent, "font-display text-[1.75rem] font-normal leading-tight tracking-[-0.01em]")}>{FAMILY_WORDS[family].heading}</h3>
          <p className={cn(styles.indent, "reading mt-1.5 text-fg-muted")}>{FAMILY_WORDS[family].line}</p>
          <ul className="mt-5 border-t border-border pt-8">{kinds.map((kind) => <Kind key={kind} kind={kind} open={open.includes(kind)} onOpenChange={(on) => set(kind, on)} arrival={arrival} />)}</ul>
        </div>
      ))}
      {noServerIndexes && <Note className="mt-14 max-w-[var(--measure)]" title="Server indexes are left out on this server">{noServerIndexes}</Note>}
    </Chapter>
  );
});

/** All kinds at a glance. Each leads to its place below. */
function Overview() {
  return (
    <ul aria-label="Every kind" className={cn(styles.overview, "mt-9 border-b border-t border-b-border border-t-accent py-5")}>
      {FAMILIES.map(({ id, kinds }) => (
        <li key={id}>
          <p className={LABEL}>{FAMILY_WORDS[id].heading}</p>
          <ul className="mt-1">
            {kinds.map((kind) => (
              <li key={kind}>
                <Link href={learnHref(indexAnchor(kind))} className="group inline-flex min-h-8 items-center gap-2 py-0.5 leading-snug underline-offset-4 hover:underline max-sm:min-h-11">
                  <IndexMark kind={kind} /><span>{INDEXES[kind].name}</span>
                </Link>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

function Kind({ kind, open, onOpenChange, arrival }: { kind: IndexKind; open: boolean; onOpenChange: (open: boolean) => void; arrival: Arrival }) {
  const { name, idea, search, trade, choose } = INDEXES[kind];
  const more = React.useId();
  const has = ["What it gives and costs", "when to choose it", ...(kind === "custom" ? ["every part"] : []), ...(settingsOf(kind).length ? ["what its settings do"] : [])];
  return (
    // Whoever is sent to the first of a family finds the heading of the family above it.
    <li id={indexAnchor(kind)} tabIndex={-1} className={cn(styles.entry, SECTION, "first:scroll-mt-[9.5rem] xl:first:scroll-mt-[9.5rem]")}>
      <span className={cn(styles.mark, "grid h-8 w-6 place-items-center text-xl")}><IndexMark kind={kind} /></span>
      <div className={cn(styles.head, "flex flex-wrap items-center gap-x-3 gap-y-1")}>
        <h4 className={NAME}>{name}</h4>
        <TermPill {...termOf(kind)} />
      </div>
      <p className={LEAD}>{idea}</p>
      <Drawing kind={kind} className={cn(styles.side, styles.after)} />
      <Part title="How a search goes" className={styles.after}><InOrder steps={search} /></Part>
      <button
        type="button" aria-expanded={open} aria-controls={more} onClick={() => onOpenChange(!open)}
        className={cn(styles.after, "group flex min-h-11 w-full items-center justify-between gap-4 border-t border-border pt-3 text-start")}
      >
        <span>
          <span className="block font-semibold text-accent-text underline-offset-4 group-hover:underline">More about {kind === "custom" ? "your own" : name}</span>
          <span className="block text-pretty text-sm text-fg-muted">{`${has.slice(0, -1).join(", ")}, and ${has.at(-1)}`}</span>
        </span>
        <ChevronIcon className={cn("shrink-0 text-fg-muted transition-transform duration-200", open && "rotate-180")} />
      </button>
      <div id={more} hidden={!open} className="space-y-6 pt-4">
        <Part title="What it gives and what it costs"><Aspects of={(aspect) => trade[aspect]} /></Part>
        <Part title="When to choose it">
          <p>{choose}</p>
          <SeeLink {...LAB} />
        </Part>
        {kind === "custom" && <Choices />}
        <Settings kind={kind} arrival={arrival} />
        {kind === "custom" && <p className="max-w-[var(--measure)] text-fg-muted">No other kind has this setting. Those of the other parts are explained with the kinds they come from.</p>}
      </div>
    </li>
  );
}
