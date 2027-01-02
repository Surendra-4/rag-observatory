import * as React from "react";
import { cn } from "@/lib/utils/cn";

/**
 * A choice in a line of small text: what is chosen, in the line's own letters, and over it the browser's own list, unseen.
 * The list's letters are 16px, because iOS zooms the page into one with smaller letters and leaves it zoomed, and what is
 * written is as wide as itself in every browser, which a list is not. Whatever holds it is positioned, and is all pressable.
 */
export function Picked({ shown, className, ...list }: React.SelectHTMLAttributes<HTMLSelectElement> & { shown: string }) {
  return (
    <>
      {/* Drawn by CSS, so that it is no text of the label: that stays the name of the list. */}
      <span aria-hidden="true" data-shown={shown} className={cn("min-w-0 truncate py-1 before:content-[attr(data-shown)]", className)} />
      <select {...list} className="absolute inset-0 w-full cursor-pointer appearance-none text-base opacity-0 disabled:cursor-not-allowed" />
    </>
  );
}
