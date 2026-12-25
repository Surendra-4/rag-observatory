"use client";

import * as React from "react";
import Link from "next/link";
import { cn } from "@/lib/utils/cn";
import styles from "./learn.module.css";

export type PagePart = { readonly id: string; readonly title: string };

/** The last part of the page that has begun, which is to say above a line a third of the way down the window. Before the first of them the reader is on the way to it. */
export function useCurrentPart(parts: readonly PagePart[]): string | undefined {
  const [current, setCurrent] = React.useState(parts[0]?.id);
  const ids = parts.map(({ id }) => id).join();
  React.useEffect(() => {
    const begun = new Set<string>();
    const observer = new IntersectionObserver((changes) => {
      for (const { target, isIntersecting } of changes) {
        if (isIntersecting) begun.add(target.id);
        else begun.delete(target.id);
      }
      const inOrder = ids.split(",");
      const aboveAll = (document.getElementById(inOrder[0])?.getBoundingClientRect().top ?? 0) > window.innerHeight / 3;
      setCurrent((before) => inOrder.findLast((id) => begun.has(id)) ?? (aboveAll ? inOrder[0] : before));
      // All that is above the line, however far up: whoever jumps from the end of a page to its top passes every part at once,
      // and each of them says so. A line alone would be told nothing where no part lies on it, before the jump or after.
    }, { rootMargin: "1000000px 0px -67% 0px" });
    for (const id of ids.split(",")) {
      const part = document.getElementById(id);
      if (part) observer.observe(part);
    }
    return () => observer.disconnect();
  }, [ids]);
  return current;
}

/** The parts of a page as links between fine rules, with the one where the reader is in the one colour. */
export function PartLinks({ parts, current, numbered, className }: { parts: readonly PagePart[]; current: string | undefined; numbered?: boolean; className?: string }) {
  return (
    <ol className={cn("divide-y divide-border border-b border-t border-b-border border-t-accent", numbered && styles.numbered, className)}>
      {parts.map(({ id, title }) => (
        <li key={id}>
          <Link
            href={`#${id}`} aria-current={current === id ? "location" : undefined}
            className={cn("flex min-h-10 items-baseline py-2 text-[0.9375rem] leading-6 underline-offset-4 transition-colors focus-visible:-outline-offset-2", current === id ? "font-semibold text-accent-text" : "text-fg-muted hover:text-fg hover:underline")}
          >
            {title}
          </Link>
        </li>
      ))}
    </ol>
  );
}
