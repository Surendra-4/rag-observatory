import Link from "next/link";
import { DoubleRule } from "@/components/brand/DoubleRule";
import { WRAP } from "@/components/layout/wrap";
import { Arrow } from "@/components/ui/Arrow";
import { Numeral } from "@/components/ui/Numeral";
import { termOf } from "@/lib/learn/terms";
import { LAB_GUIDE } from "@/lib/learn/guide";
import { cn } from "@/lib/utils/cn";
import { SAY, SPREAD, TITLE } from "./look";
import { NeedsAccount, RoomLink } from "./WayIn";

interface Unit {
  name: string;
  about: string;
  /** The room it takes place in. */
  room: string;
  href: string;
  /** Needs an account. */
  own?: boolean;
}

const UNITS: readonly Unit[] = [
  { name: "Ask a question", about: "Pick one of five questions and check where the answer came from.", room: "Ask", href: "#example" },
  { name: "See how the answer was made", about: "Two searches find ten passages each. See which three reach the model.", room: "How it works", href: "/learn" },
  { name: "Use your own files", about: "PDF, Word, Excel, CSV, JSON, SQLite, Markdown or plain text. Ask about them the same way.", room: "Files", href: "/files", own: true },
  { name: "Build and compare indexes", about: "Build indexes over your files and compare two side by side.", room: "Indexes", href: "/indexes", own: true },
  { name: "Read the experiments", about: "Short posts with the numbers from each test.", room: "Findings", href: "/findings" },
];

/** The course of study: five parts in the order to take them, each leading into its room, and the first marked as the place to begin. */
export function Course() {
  return (
    <section aria-labelledby="course" className="border-t border-border bg-surface-raised dark:bg-surface">
      <div className={cn(WRAP, SPREAD, "py-14 sm:pb-[5.625rem] sm:pt-[4.75rem]")}>
        <div>
          <h2 id="course" className={TITLE}>Where to start</h2>
          <p className={cn(SAY, "mt-[1.125rem] max-w-[21em]")}>
            Five parts, in order. The first uses four files about space and needs no account.
          </p>
          <WhatIsRag />
        </div>
        <div>
          <DoubleRule />
          <ol>
            {UNITS.map(({ name, about, room, href, own }, i) => {
              const row = (
                <>
                  <Numeral n={i + 1} className="text-2xl leading-none" />
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
                      <span className="font-display text-[1.625rem] leading-[1.2] tracking-[-0.008em] decoration-accent/50 decoration-1 underline-offset-[6px] group-hover:underline">{name}</span>
                      {i === 0 && <span className="rounded bg-accent-soft px-2 py-0.5 text-sm font-semibold text-accent-text ring-1 ring-inset ring-accent/25">Begin here</span>}
                    </span>
                    <span className="mt-[0.3125rem] block leading-normal text-fg-muted [text-wrap:pretty]">{about}</span>
                  </span>
                  <span className="whitespace-nowrap text-[0.9375rem] font-semibold text-accent-text max-sm:col-start-2 max-sm:mt-2 sm:text-end">
                    <span className="sr-only">, in </span>{room}<Arrow />
                    {own && <NeedsAccount className="block text-sm font-normal text-fg-muted max-sm:inline max-sm:ms-3">needs an account</NeedsAccount>}
                  </span>
                </>
              );
              const look = "group grid grid-cols-[2.875rem_minmax(0,1fr)] items-baseline gap-x-0 border-b border-border pb-5 pt-[1.1875rem] sm:grid-cols-[4rem_minmax(0,1fr)_auto] sm:gap-x-6";
              return (
                <li key={name}>
                  {own ? <RoomLink room={href} className={look}>{row}</RoomLink> : href.startsWith("#") ? <a href={href} className={look}>{row}</a> : <Link href={href} className={look}>{row}</Link>}
                </li>
              );
            })}
          </ol>
          {/* The guide of the course stands far down a chapter: it is named here too. */}
          <p className="pt-4 leading-relaxed text-fg-muted">
            The course also has <Link href="/learn#experiments" className="link">{LAB_GUIDE.length} short experiments</Link> to try on your own files.
          </p>
        </div>
      </div>
    </section>
  );
}

/** For whoever does not know the word in the name of this place: what the glossary says of it, and the way there. */
function WhatIsRag() {
  const { text, more } = termOf("rag").explanation;
  return (
    <div className="mt-6 border-t border-border pt-4">
      <h3>What is RAG?</h3>
      <p className="mt-1 max-w-[21em] leading-[1.55] text-fg-muted">{text}</p>
      <Link href={more} className="link mt-1 inline-flex min-h-11 items-center rounded font-semibold underline-offset-[6px]">RAG in the glossary</Link>
    </div>
  );
}

export { Arrow };
