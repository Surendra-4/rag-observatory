"use client";

import { flushSync } from "react-dom";
import { useAsk } from "@/lib/ask/AskContext";
import { focusHeading } from "./heading";

/**
 * Asks a question of the conversation on screen once more: the one at place `turn`, or the last one, which was left without
 * an answer. Null when it cannot be: its file is gone, or an answer is on its way. `meanwhile` is done in the same step, before
 * the keyboard moves on: closing a drawer that would hold it.
 */
export function useAskAgain(meanwhile?: () => void): ((turn?: number) => void) | null {
  const { askAgain, busy, fileGone } = useAsk();
  if (busy || fileGone) return null;
  return (turn) => {
    flushSync(() => { askAgain(turn); meanwhile?.(); });
    focusHeading(); // what was pressed is gone, and the answer is written under the question
  };
}
