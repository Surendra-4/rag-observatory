"use client";

import * as React from "react";
import { ChevronIcon } from "@/components/ui/icons";
import { cn } from "@/lib/utils/cn";
import { OPENS } from "./look";

/** A line that opens what comes under it. That is on the page from the start, only out of sight. */
export function Opens({ title, className, children }: { title: string; className?: string; children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const id = React.useId();
  return (
    <div className={className}>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className={OPENS}>
        {title}<ChevronIcon className={cn("shrink-0 transition-transform duration-200", open && "rotate-180")} />
      </button>
      <div id={id} hidden={!open} className="opens pt-4">{children}</div>
    </div>
  );
}
