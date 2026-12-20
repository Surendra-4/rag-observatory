"use client";

import * as React from "react";
import { ArrowUpIcon } from "@/components/ui/icons";
import { cn } from "@/lib/utils/cn";

const SUPPORTED_EXTENSIONS = [
  ".txt", ".md", ".log", ".json", ".csv", ".tsv", ".xlsx", ".xlsm", ".db", ".sqlite", ".sqlite3", ".pdf", ".docx",
  ".png", ".jpg", ".jpeg", ".tiff", ".tif", ".bmp", ".webp",
];

/** Click or drop. Shaped like a file card so it sits in the gallery. */
export const DropZone = React.forwardRef<HTMLDivElement, { onFiles: (files: File[]) => void; disabled?: boolean; className?: string; children?: React.ReactNode }>(function DropZone(
  { onFiles, disabled, className, children }, ref,
) {
  const [hover, setHover] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const take = (files: FileList | null) => { if (files?.length) onFiles(Array.from(files)); };
  return (
    <div
      ref={ref} role="button" tabIndex={disabled ? -1 : 0} aria-disabled={disabled} aria-label="Add files"
      onDragOver={(e) => { e.preventDefault(); if (!disabled) setHover(true); }}
      onDragLeave={() => setHover(false)}
      onDrop={(e) => { e.preventDefault(); setHover(false); if (!disabled) take(e.dataTransfer.files); }}
      onClick={() => !disabled && inputRef.current?.click()}
      onKeyDown={(e) => {
        if (disabled || (e.key !== "Enter" && e.key !== " ")) return;
        e.preventDefault();
        inputRef.current?.click();
      }}
      className={cn(
        "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-card border-2 border-dashed p-6 text-center transition-colors",
        hover ? "border-accent bg-accent-soft" : "border-border-strong/60 hover:border-fg",
        disabled && "cursor-not-allowed opacity-60",
        className,
      )}
    >
      <span className="grid h-12 w-12 place-items-center rounded-full bg-sunken text-xl"><ArrowUpIcon /></span>
      <p className="text-lg font-bold">Drop files here or click to browse</p>
      <p className="text-sm text-fg-muted">PDF, Word, Excel, CSV, text and more</p>
      {children}
      <input
        ref={inputRef} type="file" multiple className="hidden" accept={SUPPORTED_EXTENSIONS.join(",")}
        onClick={(e) => e.stopPropagation()} onChange={(e) => { take(e.target.files); e.target.value = ""; }}
      />
    </div>
  );
});
