"use client";

import * as React from "react";
import { goOnFrom } from "./goOnFrom";

/** How long a page may take to draw the part that its address names, and what stands above it. */
const SETTLES_MS = 10_000;
/** What a reader does once they have taken over: from then on they are not moved. */
const THEIRS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/** The address the page was loaded with, and whether it has been dealt with. */
let loaded: { path: string; id: string; done: boolean } | undefined;

/** For tests: as if the browser had only just loaded a page. */
export function forgetArrival(): void {
  loaded = undefined;
}

/**
 * A page that the browser draws itself, such as /account#usage, has no "usage" yet when the browser looks for it, and so it
 * stayed at the top. This puts the part on the screen once it is there, and holds it there while what is above it arrives.
 * Only for the address that was loaded: links inside the site are led to by the browser and the router.
 */
export function useLandOnPart(pathname: string): void {
  React.useEffect(() => {
    loaded ??= { path: window.location.pathname, id: window.location.hash.slice(1), done: false };
    const arrival = loaded;
    if (pathname !== arrival.path) arrival.done = true;
    if (arrival.done || !arrival.id) return;

    /** Where the part stood in the page, and how long the page was, when it was last put on the screen. */
    let put: string | null = null;
    const standing = (part: HTMLElement) => `${Math.round(part.getBoundingClientRect().top + window.scrollY)} of ${document.documentElement.scrollHeight}`;
    let frame = 0;
    const stop = () => {
      watched.disconnect();
      sized?.disconnect();
      THEIRS.forEach((type) => window.removeEventListener(type, end, true));
      window.clearTimeout(timer);
      window.cancelAnimationFrame(frame);
    };
    const end = () => {
      arrival.done = true;
      stop();
    };
    const look = () => {
      frame = 0;
      const part = document.getElementById(arrival.id);
      if (!part) return;
      if (put === null) {
        const { top } = part.getBoundingClientRect();
        // Down the page already, and the part not on the screen: the browser has put them back where they were reading.
        if (window.scrollY > 0 && (top < 0 || top >= window.innerHeight)) return end();
        // So the keyboard goes on from here. Not from whoever has the focus already.
        if (!document.activeElement || document.activeElement === document.body) goOnFrom(part);
      } else if (standing(part) === put) return; // nothing has moved it: whoever dragged the scroll bar stays where they went
      // Also once more where it is on the screen but low: a page still short then could not bring it to the top.
      part.scrollIntoView();
      put = standing(part);
    };
    const soon = () => { frame ||= window.requestAnimationFrame(look); };

    const watched = new MutationObserver(soon);
    watched.observe(document.body, { childList: true, subtree: true });
    const sized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(soon);
    sized?.observe(document.body);
    THEIRS.forEach((type) => window.addEventListener(type, end, true));
    const timer = window.setTimeout(end, SETTLES_MS);
    look();
    return stop;
  }, [pathname]);
}
