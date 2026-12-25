"use client";

import * as React from "react";

/*
 * Back closes what lies over the page (a drawer, a sheet) before it leaves the page. Opening one makes an entry of its own
 * in the browser's history, at the same address, so that there is something to go back from.
 *
 * What is closed in any other way leaves its entry behind. Taking it out would be a step back of our own, and where the
 * same press leads to another page, as in a menu, that step would undo it. So it stays, serves the next thing that opens
 * here, and is passed over: a step back from it that closes nothing goes one further.
 */

/** In the state of an entry: how many things lay over the page there. */
const OVER = "over";

/** How to close what is open, the newest last. */
const layers: Array<() => void> = [];

/** The entry this tab is at, as far as this file knows: what it says of itself. */
let at: number | null = null;

function overHere(): number | null {
  const over: unknown = window.history.state?.[OVER];
  return typeof over === "number" ? over : null;
}

function wentTo() {
  const from = at;
  at = overHere();
  const toClose = layers.slice(at ?? 0).reverse();
  toClose.forEach((close) => close());
  if (!toClose.length && from !== null && at !== null && at < from) window.history.back();
}

if (typeof window !== "undefined") {
  at = overHere(); // a reload with one open: its entry is still there
  window.addEventListener("popstate", wentTo);
}

function add(close: () => void) {
  const n = layers.push(close);
  at = overHere();
  if (at !== null && at >= n) return;
  // The router's own state goes along, or it would take neither entry for one of its own.
  if (at !== n - 1) window.history.replaceState({ ...window.history.state, [OVER]: n - 1 }, "");
  window.history.pushState({ ...window.history.state, [OVER]: n }, "");
  at = n;
}

/** While it is `open`, the browser's Back closes it. */
export function useBackCloses(open: boolean, onClose: () => void): void {
  const close = React.useEffectEvent(onClose);
  React.useEffect(() => {
    if (!open) return;
    const layer = () => close();
    add(layer);
    return () => { layers.splice(layers.indexOf(layer), 1); };
  }, [open]);
}
