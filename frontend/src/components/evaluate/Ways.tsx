"use client";

import * as React from "react";
import Link from "next/link";
import { Button, buttonClass } from "@/components/ui/Button";
import type { Way } from "@/lib/evaluate/room";
import { cn } from "@/lib/utils/cn";
import { plural } from "@/lib/utils/format";
import { Helped } from "@/components/learn/words";

interface Offer {
  way: Way;
  name: string;
  what: string;
  does: string;
  /** Not there yet: a later package turns it on. */
  hidden?: true;
}

/** The ways to a test question. The fourth asks the chat model for five at a time, and waits for the part of the server that does it. */
const WAYS: readonly Offer[] = [
  { way: "by_hand", name: "Mark the answer in a file", what: "Open one of your files, mark the words that answer a question, and write the question to them.", does: "Open a file" },
  { way: "asked_before", name: "Take questions you have asked", what: "They come with the words of the passages that the answer cited. You choose which to keep.", does: "Look through them" },
  { way: "imported", name: "Import a table", what: "A CSV or JSON Lines file with the question, the right answer, the file and the quoted words.", does: "Choose a table" },
  { way: "suggested", name: "Have some suggested", what: "The chat model writes five questions about your files, and you look through them.", does: "Suggest five", hidden: true },
];

/** `asked`: how many questions the person has asked so far. `files`: how many files they can search, null while that is not known. */
export function Ways({ onChoose, asked, files, small }: { onChoose: (way: Way) => void; asked: number; files: number | null; /** Under a list that has questions already: only the buttons. */ small?: boolean }) {
  const shown = WAYS.filter(({ hidden }) => !hidden);
  if (small) return (
    <div role="group" aria-label="Add test questions" className="flex flex-wrap gap-2">
      {shown.map(({ way, name }) => <Button key={way} size="sm" variant="secondary" onClick={() => onChoose(way)}>{name}</Button>)}
    </div>
  );
  return (
    <>
      <ul className="border-t border-accent max-lg:divide-y max-lg:divide-border max-lg:border-b max-lg:border-b-border lg:grid lg:grid-cols-3 lg:pt-5">
        {shown.map(({ way, name, what, does }) => (
          <li key={way} className="flex min-w-0 flex-col items-start gap-3 max-lg:py-5 lg:border-s lg:border-border lg:px-6 lg:first:border-s-0 lg:first:ps-0 lg:last:pe-0">
            <div className="min-w-0 lg:flex-1">
              <h3 className="font-display text-[1.3125rem] font-normal leading-tight">{name}</h3>
              <p className="mt-1.5 max-w-[50ch] text-pretty text-[0.9375rem] leading-relaxed text-fg-muted"><Helped text={what} words={["chunk"]} /></p>
              {way === "asked_before" && <p className="mt-1.5 text-[0.9375rem]">{asked ? `You have asked ${plural(asked, "question")}.` : "You have not asked any yet."}</p>}
            </div>
            {files === 0 ? <Link href="/files" className={buttonClass({ variant: "secondary", size: "sm" })}>Add a file first</Link>
              : <Button size="sm" variant="secondary" disabled={way === "asked_before" && !asked} onClick={() => onChoose(way)}>{does}</Button>}
          </li>
        ))}
      </ul>
      <WhyShort className="mt-6" />
    </>
  );
}

/** What a mark is, and why it should be short. */
export const WhyShort = ({ className }: { className?: string }) => (
  <p className={cn("max-w-[68ch] text-pretty text-[0.9375rem] leading-relaxed text-fg-muted", className)}>
    <span className="font-semibold text-fg">Quote one sentence at most.</span> A mark is a file and its words, never a passage, so the same questions can measure every way of cutting. Small passages cut a long quote apart, and then no search can find it whole.
  </p>
);
