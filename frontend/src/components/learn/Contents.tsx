"use client";

import * as React from "react";
import { WRAP } from "@/components/layout/wrap";
import { ListIcon } from "@/components/ui/icons";
import { Menu, MenuItem } from "@/components/ui/Menu";
import { Numeral } from "@/components/ui/Numeral";
import { cn } from "@/lib/utils/cn";
import { SECTIONS } from "./anchors";
import styles from "./learn.module.css";
import { PartLinks, useCurrentPart, type PagePart } from "./PartLinks";

/**
 * What is on a long page and where the reader is: beside the text where there is room for it, else in a bar of its own under
 * the header, which names the part being read and opens the list. No text lies under the bar: the page makes room for it
 * wherever this stands in it (`.contents-bar` in globals.css). `children` stand above the list, such as the way back to where
 * the page is listed. How it works, a post and Privacy have it, in the first column of the same grid. `numbered` gives each
 * part its number: I, II, III.
 */
export function Contents({ parts = SECTIONS, numbered, children }: { parts?: readonly PagePart[]; numbered?: boolean; children?: React.ReactNode }) {
  const current = useCurrentPart(parts);
  const at = parts.findIndex(({ id }) => id === current);
  return (
    <div className="xl:sticky xl:top-28 xl:self-start">
      {children}
      <nav aria-label="Contents" className={cn(!!children && "xl:mt-4")}>
        <PartLinks parts={parts} current={current} numbered={numbered} className="hidden xl:block xl:max-h-[calc(100dvh-9rem)] xl:overflow-y-auto" />
        <div className="contents-bar xl:hidden">
          <div className={WRAP}>
            <div className="relative flex h-[var(--contents-bar)] items-center justify-between gap-5 border-b border-border">
              <Menu
                label="Contents" className="w-80"
                trigger={
                  // The whole bar answers to a press.
                  <button type="button" className="-ms-2 flex min-h-11 shrink-0 items-center gap-2 rounded px-2 text-[0.96875rem] font-semibold before:absolute before:inset-0 hover:bg-surface-raised">
                    <ListIcon className="text-lg" />Contents
                  </button>
                }
              >
                <ul role="none" className={cn(numbered && styles.numbered)}>
                  {parts.map(({ id, title }) => <li key={id} role="none"><MenuItem href={`#${id}`} current={current === id}>{title}</MenuItem></li>)}
                </ul>
              </Menu>
              {/* For the eye: a screen reader finds the same part marked in the list. */}
              {at >= 0 && (
                <p aria-hidden="true" className="flex min-w-0 items-baseline gap-2 text-[0.9375rem] text-fg-muted">
                  {numbered && <Numeral n={at + 1} className="!text-lg !leading-none" />}<span className="truncate">{parts[at].title}</span>
                </p>
              )}
            </div>
          </div>
        </div>
      </nav>
    </div>
  );
}
