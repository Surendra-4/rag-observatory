"use client";

import * as React from "react";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { ChevronIcon } from "@/components/ui/icons";
import { Field, Input } from "@/components/ui/Input";
import { GLOSSARY, GLOSSARY_GROUPS, type GlossaryId } from "@/lib/learn/glossary";
import { cn } from "@/lib/utils/cn";
import { plural } from "@/lib/utils/format";
import { Chapter, OpenAll } from "./Chapter";
import styles from "./learn.module.css";
import { placesOf } from "./terms";
import { useOpened, useTyped, type Arrival } from "./useArrival";

const IDS = Object.keys(GLOSSARY) as GlossaryId[];

type GroupId = (typeof GLOSSARY_GROUPS)[number]["id"];
const GROUPS: readonly GroupId[] = GLOSSARY_GROUPS.map(({ id }) => id);
const termsIn = (group: GroupId) => IDS.filter((id) => GLOSSARY[id].group === group);

/** "Top-k", "top k" and "top_k" are the same word to whoever looks for one. */
const plain = (text: string) => text.toLowerCase().replace(/[\s_-]+/g, " ").trim();

/** The terms that go by these words, and after them the ones that only speak of them. */
export function findTerms(words: string): GlossaryId[] {
  const wanted = plain(words);
  const named = IDS.filter((id) => plain(`${GLOSSARY[id].name} ${GLOSSARY[id].term} ${id}`).includes(wanted));
  return [...named, ...IDS.filter((id) => !named.includes(id) && plain(GLOSSARY[id].definition).includes(wanted))];
}

/** Every term of the product, each at an address of its own. They are looked up here, so each group opens when someone asks for it. */
export const Glossary = React.memo(function Glossary({ arrival }: { arrival: Arrival }) {
  const [words, setWords] = useTyped();
  const [open, set] = useOpened("glossary", GROUPS, [], termsIn, arrival);
  const allOpen = open.length === GROUPS.length;
  const box = React.useRef<HTMLInputElement>(null);

  // Someone sent to a term finds it, whatever they were looking for before.
  const [seen, setSeen] = React.useState(arrival);
  if (seen !== arrival) {
    setSeen(arrival);
    if (arrival.goThere && arrival.id in GLOSSARY) setWords("");
  }

  const found = plain(words) ? findTerms(words) : null;
  const entries = (ids: readonly GlossaryId[]) => (
    <dl className="divide-y divide-border">{ids.map((id) => <Entry key={id} id={id} here={arrival.id === id} />)}</dl>
  );
  return (
    // While someone types it is as high as the window at least: on a page cut short by few results, the field would jump down.
    <Chapter id="glossary" className={cn(found && "min-h-[100svh]")} action={!found && <OpenAll what="group" open={allOpen} onPress={() => GROUPS.forEach((id) => set(id, !allOpen))} />}>
      <div className={styles.indent}>
        <Field label="Find a term" htmlFor="find-term" className="max-w-[26rem]">
          <Input id="find-term" ref={box} type="search" autoComplete="off" value={words} onChange={(e) => setWords(e.target.value)} placeholder="recall, chunk, HNSW" />
        </Field>
        <p role="status" className="mt-2 text-sm text-fg-muted">{found ? `${plural(found.length, "term")} with “${words.trim()}”` : plural(IDS.length, "term")}</p>
        {found ? (
          found.length ? <div className="mt-6 border-t border-accent">{entries(found)}</div> : (
            <Button variant="secondary" className="mt-4" onClick={() => { setWords(""); box.current?.focus(); }}>Show every term</Button>
          )
        ) : (
          <div className="mt-7 divide-y divide-border border-b border-t border-b-border border-t-accent">
            {GLOSSARY_GROUPS.map(({ id, title }) => (
              <Group key={id} title={title} count={termsIn(id).length} open={open.includes(id)} onOpenChange={(on) => set(id, on)}>{entries(termsIn(id))}</Group>
            ))}
          </div>
        )}
      </div>
    </Chapter>
  );
});

function Group({ title, count, open, onOpenChange, children }: { title: string; count: number; open: boolean; onOpenChange: (open: boolean) => void; children: React.ReactNode }) {
  const panel = React.useId();
  return (
    <div>
      <div className="relative flex items-center gap-4 py-3">
        <h3 className="min-w-0 flex-1 font-display text-[1.375rem] font-normal leading-8">
          <button type="button" aria-expanded={open} aria-controls={panel} onClick={() => onOpenChange(!open)} className={cn(styles.toggle, "after:!inset-x-0 after:!inset-y-0.5")}>{title}</button>
        </h3>
        <span className="text-sm tabular-nums text-fg-muted">{plural(count, "term")}</span>
        <ChevronIcon className={cn("shrink-0 text-fg-muted transition-transform duration-200", open && "rotate-180")} />
      </div>
      <div id={panel} hidden={!open} className="border-t border-border pb-4">{children}</div>
    </div>
  );
}

function Entry({ id, here }: { id: GlossaryId; here: boolean }) {
  const { name, term, definition } = GLOSSARY[id];
  const places = placesOf(id);
  return (
    // Whoever is sent to the first of a group finds the title of the group above it.
    <div id={id} tabIndex={-1} data-here={here || undefined} className={cn(styles.term, "py-3.5 focus:outline-none first:scroll-mt-10 xl:scroll-mt-2 xl:first:scroll-mt-14")}>
      <dt className="flex flex-wrap items-baseline gap-x-2.5 self-start">
        <span className="font-display text-[1.1875rem] italic leading-7">{name}</span>{plain(term) !== plain(name) && <span className="text-sm text-fg-muted">{term}</span>}
      </dt>
      <dd className="max-w-[var(--measure)] leading-relaxed">
        {definition}
        {places.length > 0 && (
          <p className="mt-1 text-sm text-fg-muted">
            On this page:{" "}
            {places.map((place, i) => <React.Fragment key={place.href}>{i > 0 && ", "}<Link href={place.href} className="underline decoration-1 underline-offset-4 hover:text-fg hover:decoration-2">{place.name}</Link></React.Fragment>)}
          </p>
        )}
      </dd>
    </div>
  );
}
