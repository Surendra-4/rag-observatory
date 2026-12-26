"use client";

import * as React from "react";
import { plural } from "@/lib/utils/format";

const secondsTo = (at: number): number => Math.max(0, Math.ceil((at - Date.now()) / 1000));
const inWords = (seconds: number): string => (seconds ? `in ${plural(seconds, "second")}` : "in a moment");

/** In the place of an answer that the chat model has no call free for: it is asked again by itself at `at`. */
export function WaitsItsTurn({ at }: { at: number }) {
  const [left, setLeft] = React.useState(() => secondsTo(at));
  const [first] = React.useState(left);
  React.useEffect(() => {
    const timer = window.setInterval(() => setLeft(secondsTo(at)), 1000);
    return () => window.clearInterval(timer);
  }, [at]);
  return (
    <p className="max-w-[42rem] text-pretty text-[1.0625rem] leading-7 text-fg-muted">
      The chat model has no call free right now. Your question goes again by itself{" "}
      {/* Whoever hears this page is told once, and not again every second. */}
      <span aria-hidden="true" className="tabular-nums">{inWords(left)}</span><span className="sr-only">{inWords(first)}</span>, unless you press Stop.
    </p>
  );
}
