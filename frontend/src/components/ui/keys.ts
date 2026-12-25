import type * as React from "react";

type Axis = "x" | "y" | "both";

/**
 * Which way an arrow key moves: 1 forwards, -1 back, 0 for any other key.
 * Left and right follow the direction the text runs in.
 */
export function arrowStep(e: React.KeyboardEvent<HTMLElement>, axis: Axis = "both"): -1 | 0 | 1 {
  if (e.altKey || e.ctrlKey || e.metaKey) return 0; // Alt and an arrow is the browser's own "back"
  if (axis !== "x" && (e.key === "ArrowDown" || e.key === "ArrowUp")) return e.key === "ArrowDown" ? 1 : -1;
  if (axis !== "y" && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
    const forwards = getComputedStyle(e.currentTarget).direction === "rtl" ? "ArrowLeft" : "ArrowRight";
    return e.key === forwards ? 1 : -1;
  }
  return 0;
}

/** Where a key moves to in a list: arrows go round it, Home and End to its ends. Null for any other key. `at` is -1 for nowhere yet. */
export function moveTo(e: React.KeyboardEvent<HTMLElement>, at: number, count: number, axis: Axis = "both"): number | null {
  if (!count) return null;
  if (e.key === "Home") return 0;
  if (e.key === "End") return count - 1;
  const step = arrowStep(e, axis);
  if (!step) return null;
  return at < 0 && step < 0 ? count - 1 : (at + step + count) % count;
}
