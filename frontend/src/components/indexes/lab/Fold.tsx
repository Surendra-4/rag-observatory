"use client";

import * as React from "react";
import { ChevronIcon } from "@/components/ui/icons";

/** One closed line that opens into more. What is in it is made only then. It minds itself, unless `open` and `onToggle` say how it stands. */
export function Fold({ title, startsOpen = false, open, onToggle, className, children }: {
  title: string;
  startsOpen?: boolean;
  open?: boolean;
  onToggle?: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  const [own, setOwn] = React.useState(startsOpen);
  const shown = open ?? own;
  return (
    <details open={shown} className={className}>
      {/* Not `onToggle` of the element: that tells of every change, and not only of those someone makes. */}
      <summary className="min-h-10 text-[0.9375rem] font-semibold hover:text-accent-text" onClick={(event) => { event.preventDefault(); (onToggle ?? (() => setOwn(!shown)))(); }}>{title} <ChevronIcon className="text-fg-muted" /></summary>
      {shown && children}
    </details>
  );
}
