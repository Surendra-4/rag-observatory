"use client";

import * as React from "react";
import { TAKES_LONG, useLong } from "./useLong";
import { useWrittenAgain } from "./useWrittenAgain";

/**
 * What is being waited for, under the lines that stand in its place. A screen reader has it at once; on the screen it comes
 * after a few seconds (`waiting-words`), so that a page that is quick does not flash it. After a long wait it says that too, but
 * for one that may well be long and is told of elsewhere (`patient`).
 */
export function WaitingWords({ label, patient }: { label: string; patient?: boolean }) {
  const long = useLong(label) && !patient;
  return <p key={useWrittenAgain()} className="waiting-words text-sm text-fg-muted">{label}{long && `. ${TAKES_LONG}`}</p>;
}
