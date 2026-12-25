"use client";

import * as React from "react";
import { getToken, onTokenChange, tokenAccount } from "@/lib/auth/token";
import { LAB_GUIDE, type Experiment } from "@/lib/learn/guide";

/** Browser storage, one for each account: which experiments are done, and whether the strip in the other rooms was put away. */
export const guideKey = (account: string) => `rag_lab_guide_${account}`;

type Progress = { readonly done: readonly string[]; readonly stripAway: boolean };

const NOTHING: Progress = { done: [], stripAway: false };

/** Kept here instead where the browser stores nothing: it lasts as long as the page, then. */
let unstored: { key: string; text: string } | null = null;
let read: { text: string | null; progress: Progress } = { text: null, progress: NOTHING };
const listeners = new Set<() => void>();

/** Where the progress of whoever is signed in is kept. Nobody else has any. */
function ownKey(): string | null {
  const account = tokenAccount(getToken());
  return account && guideKey(account);
}

function parse(text: string | null): Progress {
  try {
    const kept: unknown = JSON.parse(text ?? "null");
    if (typeof kept !== "object" || kept === null) return NOTHING;
    const { done, stripAway } = kept as { done?: unknown; stripAway?: unknown };
    return { done: Array.isArray(done) ? LAB_GUIDE.map(({ id }) => id).filter((id) => done.includes(id)) : [], stripAway: stripAway === true };
  } catch {
    return NOTHING; // not ours to read
  }
}

/** The same object until something changes, as React asks of a store. */
function now(): Progress {
  const key = ownKey();
  let text: string | null = null;
  try {
    if (key) text = unstored?.key === key ? unstored.text : window.localStorage.getItem(key);
  } catch {
    // Nothing is stored in this browser.
  }
  if (text !== read.text) read = { text, progress: parse(text) };
  return read.progress;
}

function change(part: Partial<Progress>) {
  const key = ownKey();
  if (!key) return;
  const text = JSON.stringify({ ...now(), ...part });
  try {
    window.localStorage.setItem(key, text);
    unstored = null;
  } catch {
    unstored = { key, text };
  }
  listeners.forEach((changed) => changed());
}

function subscribe(changed: () => void) {
  listeners.add(changed);
  window.addEventListener("storage", changed); // another tab
  const stop = onTokenChange(changed); // someone else's from here on
  return () => {
    listeners.delete(changed);
    window.removeEventListener("storage", changed);
    stop();
  };
}

export function tick(id: string, done: boolean) {
  const others = now().done.filter((other) => other !== id);
  change({ done: done ? [...others, id] : others });
}

export const putStripAway = (stripAway: boolean) => change({ stripAway });

/** For an account that was deleted. */
export function forgetProgress(account: string) {
  try {
    window.localStorage.removeItem(guideKey(account));
  } catch {
    // Then nothing was stored either.
  }
}

/** How far someone is with the lab guide, the same on the page and in the strip, and in every tab. */
export function useProgress(): Progress & { /** The first one not done yet. */ next: Experiment | undefined } {
  const progress = React.useSyncExternalStore(subscribe, now, () => NOTHING);
  return { ...progress, next: LAB_GUIDE.find(({ id }) => !progress.done.includes(id)) };
}
