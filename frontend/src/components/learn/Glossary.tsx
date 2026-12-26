"use client";

import * as React from "react";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Input";
import { GLOSSARY, GLOSSARY_GROUPS, type GlossaryId } from "@/lib/learn/glossary";
import { cn } from "@/lib/utils/cn";
import { plural } from "@/lib/utils/format";
import { termsAnchor } from "./anchors";
import styles from "./learn.module.css";
import { SECTION } from "./SectionTitle";
import type { Place } from "./places";
import { findTerms, saysTheSame, termsIn } from "./terms";
import { useTyped, type Arrival } from "./useArrival";

const ALL = Object.keys(GLOSSARY).length;

type Places = Readonly<Record<GlossaryId, readonly Place[]>>;

/** Every term of the course and of the product, each at an address of its own, all of them in sight until someone looks for one. `places` says where each comes up. */
export function Glossary({ arrival, places }: { arrival: Arrival; places: Places }) {
  const [words, setWords] = useTyped();
  const box = React.useRef<HTMLInputElement>(null);

  // Someone sent to a term finds it, whatever they were looking for before.
  const [seen, setSeen] = React.useState(arrival);
  if (seen !== arrival) {
    setSeen(arrival);
    if (arrival.goThere && Object.hasOwn(GLOSSARY, arrival.id)) setWords("");
  }

  const wanted = words.trim();
  const found = findTerms(words);
  const entries = (ids: readonly GlossaryId[]) => <dl className="divide-y divide-border">{ids.map((id) => <Entry key={id} id={id} here={arrival.id === id} places={places[id]} />)}</dl>;
  return (
    // While someone types it is as high as the window at least: on a page cut short by few results, the field would jump down.
    <div id="glossary" tabIndex={-1} className={cn(styles.chapter, SECTION, "mt-8", wanted && "min-h-[100svh]")}>
      <Field label="Find a term" htmlFor="find-term" className="max-w-[26rem]">
        <Input id="find-term" ref={box} type="search" autoComplete="off" value={words} onChange={(e) => setWords(e.target.value)} placeholder="recall, chunk, HNSW" />
      </Field>
      <p role="status" className="mt-2 text-sm text-fg-muted">{wanted ? `${plural(found.length, "term")} with “${wanted}”` : plural(ALL, "term")}</p>
      {!wanted ? GLOSSARY_GROUPS.map(({ id, title }) => (
        <section key={id} id={termsAnchor(id)} tabIndex={-1} aria-labelledby={`${termsAnchor(id)}-title`} className={cn(SECTION, "mt-14")}>
          <h2 id={`${termsAnchor(id)}-title`} className="mb-4 font-display text-[1.625rem] leading-[1.15] tracking-[-0.01em] sm:text-[1.875rem]">{title}</h2>
          <div className="border-b border-t border-b-border border-t-accent">{entries(termsIn(id))}</div>
        </section>
      )) : found.length ? <div className="mt-6 border-t border-accent">{entries(found)}</div> : (
        <Button variant="secondary" className="mt-4" onClick={() => { setWords(""); box.current?.focus(); }}>Show every term</Button>
      )}
    </div>
  );
}

function Entry({ id, here, places }: { id: GlossaryId; here: boolean; places: readonly Place[] }) {
  const { name, term, definition } = GLOSSARY[id];
  return (
    <div id={id} tabIndex={-1} data-here={here || undefined} className={cn(styles.term, "scroll-mt-4 py-4 focus:outline-none")}>
      <dt className="flex flex-wrap items-baseline gap-x-2.5 self-start">
        <span className="font-display text-[1.1875rem] italic leading-7">{name}</span>{!saysTheSame(id) && <>{" "}<span className="text-sm text-fg-muted">{term}</span></>}
      </dt>
      <dd className="max-w-[var(--measure)] leading-relaxed">
        {definition}
        {places.length > 0 && (
          <p className="mt-1 text-sm text-fg-muted">
            Where it comes up:{" "}
            {places.map((place, i) => <React.Fragment key={place.href}>{i > 0 && ", "}<Link href={place.href} className="underline decoration-1 underline-offset-4 hover:text-fg hover:decoration-2">{place.name}</Link></React.Fragment>)}
          </p>
        )}
      </dd>
    </div>
  );
}
