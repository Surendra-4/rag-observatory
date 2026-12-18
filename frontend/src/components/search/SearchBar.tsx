"use client";

import * as React from "react";
import { ChevronIcon, SearchIcon } from "@/components/ui/icons";
import { cn } from "@/lib/utils/cn";

export interface LookInOption {
  value: string;
  label: string;
}

/**
 * The two-part search bar: what you want to know, and where to look. The same bar
 * sits on the home page, on the start of Ask, and at the top of every app screen.
 */
export function SearchBar({
  value, onChange, onSubmit, lookIn, lookInOptions, onLookIn, busy, size = "bar", autoFocus, placeholder = "What would you like to know?", id = "question",
}: {
  value: string;
  onChange: (text: string) => void;
  onSubmit: () => void;
  lookIn: string;
  lookInOptions: LookInOption[];
  onLookIn: (value: string) => void;
  busy?: boolean;
  size?: "hero" | "bar";
  autoFocus?: boolean;
  placeholder?: string;
  id?: string;
}) {
  const hero = size === "hero";
  const where = lookInOptions.find((o) => o.value === lookIn)?.label ?? lookInOptions[0]?.label;
  return (
    <form
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim()) onSubmit();
        else document.getElementById(id)?.focus();
      }}
      className={cn(
        "flex w-full border border-border bg-surface text-left shadow-float",
        hero ? "flex-col gap-2 rounded-panel p-3 sm:flex-row sm:items-center sm:rounded-full sm:p-2" : "items-center rounded-full p-1.5",
      )}
    >
      <label
        htmlFor={id}
        className={cn(
          "flex min-w-0 flex-1 cursor-text flex-col justify-center rounded-full px-5 transition-colors focus-within:bg-sunken hover:bg-sunken",
          hero ? "min-h-[3.75rem]" : "min-h-[3.25rem]",
        )}
      >
        <span className="text-[0.8125rem] font-bold">Question</span>
        <input
          id={id} value={value} onChange={(e) => onChange(e.target.value)} autoFocus={autoFocus} autoComplete="off" dir="auto"
          placeholder={placeholder} enterKeyHint="search"
          className="w-full min-w-0 bg-transparent text-base text-fg placeholder:text-fg-muted focus:outline-none"
        />
      </label>
      <span aria-hidden="true" className={cn("h-8 w-px bg-border", hero ? "hidden sm:block" : "hidden md:block")} />
      <div className={cn("relative shrink-0 rounded-full px-5 transition-colors focus-within:bg-sunken hover:bg-sunken", hero ? "flex min-h-[3.75rem] flex-col justify-center" : "hidden min-h-[3.25rem] flex-col justify-center md:flex")}>
        <span className="text-[0.8125rem] font-bold">Look in</span>
        <span className="flex max-w-[11rem] items-center gap-1 text-base text-fg-muted">
          <span className="truncate">{where}</span><ChevronIcon className="text-sm" />
        </span>
        {/* The real control, laid over the label so the browser's own picker opens. */}
        <select aria-label="Look in" value={lookIn} onChange={(e) => onLookIn(e.target.value)} className="absolute inset-0 w-full cursor-pointer opacity-0">
          {lookInOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </div>
      <button
        type="submit" disabled={busy} aria-label="Ask"
        className={cn(
          "inline-flex shrink-0 items-center justify-center gap-2 rounded-full bg-accent font-bold text-accent-fg transition-colors hover:bg-accent-strong disabled:cursor-not-allowed disabled:opacity-60",
          hero ? "min-h-[3.75rem] px-7 text-[1.1875rem]" : "h-[3.25rem] w-[3.25rem]",
        )}
      >
        {busy ? <span className="h-5 w-5 animate-spin rounded-full border-2 border-current border-r-transparent" /> : <SearchIcon className="text-xl" />}
        {hero && <span aria-hidden="true">Ask</span>}
      </button>
    </form>
  );
}
