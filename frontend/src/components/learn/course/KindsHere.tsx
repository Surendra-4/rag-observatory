import * as React from "react";
import Link from "next/link";
import { IndexMark } from "@/components/charts/IndexTag";
import { ChevronIcon } from "@/components/ui/icons";
import { TermPill } from "@/components/ui/Term";
import { FAMILIES } from "@/lib/lab/recipes";
import type { IndexKind } from "@/lib/lab/types";
import { FAMILY_WORDS, INDEXES, SETTINGS, SMALL_LIBRARY_NOTE, type Effect } from "@/lib/learn/indexes";
import { learnHref, termOf } from "@/lib/learn/terms";
import { cn } from "@/lib/utils/cn";
import { indexAnchor, settingAnchor } from "../anchors";
import { Aspects } from "../Aspects";
import { Choices } from "../Choices";
import styles from "../learn.module.css";
import { InOrder, LABEL, LEAD, NAME, Part, SeeLink, signUpFor } from "../Part";
import { SECTION } from "../SectionTitle";
import { explainedAt, recipeWith, settingsOf } from "../kindSettings";
import { KindDrawing } from "./KindDrawing";
import { NoServerIndexes } from "./NoServerIndexes";
import { OpenOnArrival } from "./OpenOnArrival";

const LAB = { own: { href: "/indexes", text: "Build an index" }, visitor: signUpFor("/indexes", "Sign up to build one") };

/** What raising a setting does to one aspect, in a word. */
export const CHANGES: Readonly<Record<Effect["change"], string>> = { better: "Better", worse: "Worse", mixed: "Mixed", same: "Same" };

/**
 * Every kind of index with its drawing, how it searches, what it gives and costs, and its settings. All of it is in the page
 * that the server sends. What goes further folds, by the browser's own means, so it opens without scripts too.
 */
export function KindsHere() {
  return (
    <div className={styles.chapter}>
      <h3 className={NAME}>{SMALL_LIBRARY_NOTE.title}</h3>
      <div className="reading mt-2 space-y-4">{SMALL_LIBRARY_NOTE.paragraphs.map((text) => <p key={text}>{text}</p>)}</div>
      <Overview />
      {FAMILIES.map(({ id, kinds }) => (
        <div key={id} className="mt-14">
          <h3 className="font-display text-[1.5rem] font-normal leading-tight tracking-[-0.01em]">{FAMILY_WORDS[id].heading}</h3>
          <p className="reading mt-1.5 text-fg-muted">{FAMILY_WORDS[id].line}</p>
          <ul className="mt-5 border-t border-border pt-8">{kinds.map((kind) => <Kind key={kind} kind={kind} />)}</ul>
        </div>
      ))}
      <NoServerIndexes />
      <OpenOnArrival />
    </div>
  );
}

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

function Kind({ kind }: { kind: IndexKind }) {
  const { name, idea, search, trade, choose } = INDEXES[kind];
  const has = ["What it gives and costs", "when to choose it", ...(kind === "custom" ? ["every part"] : []), ...(settingsOf(kind).length ? ["what its settings do"] : [])];
  return (
    <li id={indexAnchor(kind)} tabIndex={-1} className={cn(styles.entry, SECTION)}>
      <span className={cn(styles.mark, "grid h-8 w-6 place-items-center text-xl")}><IndexMark kind={kind} /></span>
      <div className={cn(styles.head, "flex flex-wrap items-center gap-x-3 gap-y-1")}><h4 className={NAME}>{name}</h4><TermPill {...termOf(kind)} /></div>
      <p className={LEAD}>{idea}</p>
      <KindDrawing kind={kind} className={cn(styles.side, styles.after)} />
      <Part title="How a search goes" className={styles.after}><InOrder steps={search} /></Part>
      <details className={cn(styles.after, "group border-t border-border")}>
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 pt-3 [&::-webkit-details-marker]:hidden">
          <span>
            <span className="block font-semibold text-accent-text underline-offset-4 hover:underline">More about {kind === "custom" ? "your own" : name}</span>
            <span className="block text-pretty text-sm text-fg-muted">{`${has.slice(0, -1).join(", ")}, and ${has.at(-1)}`}</span>
          </span>
          <ChevronIcon className="shrink-0 text-fg-muted transition-transform duration-200 group-open:rotate-180" />
        </summary>
        <div className="space-y-6 pt-4">
          <Part title="What it gives and what it costs"><Aspects of={(aspect) => trade[aspect]} /></Part>
          <Part title="When to choose it"><p>{choose}</p><SeeLink {...LAB} /></Part>
          {kind === "custom" && <Choices />}
          <SettingsHere kind={kind} />
        </div>
      </details>
    </li>
  );
}

/** What raising each setting of a kind does to all four aspects, and why. One that several kinds have is told at the first of them. */
function SettingsHere({ kind }: { kind: IndexKind }) {
  const here = explainedAt(kind);
  const elsewhere = settingsOf(kind).filter((key) => !here.includes(key));
  if (!here.length && !elsewhere.length) return null;
  return (
    <>
      {here.length > 0 && (
        <Part title="What raising each setting does">
          <ul className="space-y-6 pt-1.5">
            {here.map((key) => {
              const { label, what, raising } = SETTINGS[key];
              return (
                <li key={key} id={settingAnchor(key)} tabIndex={-1} className={SECTION}>
                  <p className="flex flex-wrap items-center gap-x-2.5 font-semibold">{label}<TermPill {...termOf(key)} name={label} /></p>
                  <p className="mb-2">{what}</p>
                  <Aspects of={(aspect) => <><span className="font-semibold">{CHANGES[raising[aspect].change]}.</span> {raising[aspect].text}</>} />
                </li>
              );
            })}
          </ul>
        </Part>
      )}
      {elsewhere.length > 0 && (
        <Part title="Settings explained with another kind" runIn>
          <p>{elsewhere.map((key, i) => <React.Fragment key={key}>{i > 0 && ", "}<Link href={learnHref(settingAnchor(key))} className="link">{SETTINGS[key].label}</Link> ({INDEXES[recipeWith(key)!.kind].name})</React.Fragment>)}.</p>
        </Part>
      )}
    </>
  );
}
