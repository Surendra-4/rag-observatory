import * as React from "react";
import { cn } from "@/lib/utils/cn";

/**
 * One of several labels, in the room of the widest: a button whose words change keeps its size. A shorter one
 * is in the middle of that room, or with `end` at the end of it.
 */
export function Swap<T extends string>({ show, labels, end }: { show: T; labels: Record<T, React.ReactNode>; end?: boolean }) {
  return (
    <span className={cn("grid", end ? "justify-items-end" : "justify-items-center")}>
      {(Object.keys(labels) as T[]).map((key) => (
        <span key={key} aria-hidden={key !== show || undefined} className={cn("col-start-1 row-start-1 inline-flex items-center gap-2", key !== show && "invisible")}>{labels[key]}</span>
      ))}
    </span>
  );
}
