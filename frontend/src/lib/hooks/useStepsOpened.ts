"use client";

import * as React from "react";
import { count } from "@/lib/usage";

/** For what opens the steps of `of`, an answer or a file: counts that someone looked into them, once however many they open. */
export function useStepsOpened(kind: "answer" | "file", of: string): (open: boolean) => void {
  const counted = React.useRef<string | null>(null);
  return (open) => {
    if (!open || counted.current === of) return;
    counted.current = of;
    count("steps_opened", { kind });
  };
}
