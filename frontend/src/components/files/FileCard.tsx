"use client";

import * as React from "react";
import { cn } from "@/lib/utils/cn";
import { FileCover, fileKind, fileTitle } from "./FileCover";

/** A file as a card: its cover, its name, its type, and whatever the caller adds. */
export function FileCard({ name, onAsk, onOpen, highlighted, children, small }: {
  name: string | null | undefined;
  onAsk?: () => void;
  /** Pressing the cover or the name opens the file. */
  onOpen?: () => void;
  highlighted?: boolean;
  children?: React.ReactNode;
  small?: boolean;
}) {
  const title = fileTitle(name);
  const face = (
    <>
      <div className={cn("overflow-hidden rounded-card", highlighted && "ring-2 ring-accent ring-offset-2 ring-offset-bg")}>
        <FileCover name={name} className="transition-transform duration-300 group-hover:scale-[1.03]" />
      </div>
      <p className={cn("mt-2.5 truncate font-bold", small ? "text-sm" : "text-[1.0625rem]")} title={name ?? undefined}><bdi dir="auto">{title}</bdi></p>
    </>
  );
  return (
    <div className="group relative">
      {onOpen ? <button type="button" onClick={onOpen} aria-label={`Open ${title}`} className="block w-full rounded-card text-left">{face}</button> : face}
      <p className={cn("text-fg-muted", small ? "text-[0.8125rem]" : "text-[0.9375rem]")}>{fileKind(name).label}</p>
      {children}
      {onAsk && (
        <button
          type="button" onClick={onAsk} aria-label={`Ask about ${title}`}
          className="absolute right-3 top-3 rounded-full bg-surface px-4 py-2 text-sm font-bold shadow-card opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 max-md:opacity-100"
        >
          Ask about this
        </button>
      )}
    </div>
  );
}
