"use client";

import * as React from "react";
import { cn } from "@/lib/utils/cn";

const SUPPORTED_EXTENSIONS = [
  ".txt", ".md", ".log", ".json", ".csv", ".tsv", ".xlsx", ".xlsm", ".db", ".sqlite", ".sqlite3", ".pdf", ".docx",
  ".png", ".jpg", ".jpeg", ".tiff", ".tif", ".bmp", ".webp",
];

/** What stands out in the area is only drawn as a button: the whole of it is the one that is pressed. */
const LIKE_A_BUTTON = "rounded bg-accent px-6 py-2.5 font-semibold text-accent-fg transition-colors group-hover:bg-accent-strong";

/** A plain area to drop files on, or to press. `quiet` once there are files, when adding them is what comes next. */
export const DropZone = React.forwardRef<HTMLDivElement, { onFiles: (files: File[]) => void; quiet?: boolean; className?: string }>(function DropZone(
  { onFiles, quiet, className }, ref,
) {
  const [hover, setHover] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const take = (files: FileList | null) => { if (files?.length) onFiles(Array.from(files)); };
  return (
    <div
      ref={ref} role="button" tabIndex={0} aria-label="Add files"
      onDragOver={(e) => { e.preventDefault(); setHover(true); }}
      onDragLeave={() => setHover(false)}
      onDrop={(e) => { e.preventDefault(); setHover(false); take(e.dataTransfer.files); }}
      onClick={() => inputRef.current?.click()}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        inputRef.current?.click();
      }}
      className={cn(
        "group flex cursor-pointer flex-col items-center justify-center rounded-card border border-dashed px-6 text-center transition-colors",
        quiet ? "py-5" : "gap-5 py-10",
        hover ? "border-accent bg-accent-soft" : "border-border-strong hover:border-accent hover:bg-surface-raised",
        className,
      )}
    >
      {/* Under a finger there is nothing to drop and nothing to click. */}
      <p className={cn("[@media(pointer:coarse)]:hidden", quiet ? "text-fg-muted" : "font-display text-2xl leading-snug")}>Drop files here or click to browse</p>
      {!quiet && <span className={cn(LIKE_A_BUTTON, "[@media(pointer:coarse)]:hidden")}>Add files</span>}
      <p className={cn("hidden [@media(pointer:coarse)]:block", quiet ? "font-semibold" : LIKE_A_BUTTON)}>Choose files</p>
      <input
        ref={inputRef} type="file" multiple className="hidden" accept={SUPPORTED_EXTENSIONS.join(",")}
        onClick={(e) => e.stopPropagation()} onChange={(e) => { take(e.target.files); e.target.value = ""; }}
      />
    </div>
  );
});
