"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRightIcon } from "@/components/ui/icons";
import { GLOSSARY_GROUPS } from "@/lib/learn/glossary";
import { GLOSSARY_LINE, termsAnchor } from "./anchors";
import { Contents } from "./Contents";
import { Glossary } from "./Glossary";
import { useArrival } from "./useArrival";

const PARTS = GLOSSARY_GROUPS.map(({ id, title }) => ({ id: termsAnchor(id), title }));

/** The page of all terms, set as a chapter is. All of it is in the page that the server sends. `places` says where in the course each comes up. */
export function GlossaryPage({ places }: Pick<React.ComponentProps<typeof Glossary>, "places">) {
  const { arrival } = useArrival();
  return (
    <div className="pt-4 xl:grid xl:grid-cols-[14rem_minmax(0,1fr)] xl:gap-x-16 xl:pt-12">
      <Contents parts={PARTS}>
        <Link href="/learn" className="inline-flex min-h-11 items-center gap-2 rounded font-semibold decoration-accent underline-offset-4 hover:underline"><ArrowRightIcon className="rotate-180 text-accent" />All chapters</Link>
      </Contents>
      <article className="min-w-0 max-w-[59.5rem] max-xl:mt-4">
        <header className="border-b border-border pb-8 sm:pb-10">
          <h1 className="font-display text-[2.25rem] leading-[1.1] tracking-[-0.015em] sm:text-[2.875rem] sm:leading-[1.07]">Glossary</h1>
          <p className="mt-6 max-w-[42rem] text-balance font-display text-[1.375rem] leading-[1.42] sm:mt-7 sm:text-[1.625rem] sm:leading-[1.4]">{GLOSSARY_LINE}</p>
        </header>
        <Glossary arrival={arrival} places={places} />
      </article>
    </div>
  );
}
