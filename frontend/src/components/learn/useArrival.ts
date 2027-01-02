"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { useServed } from "@/components/charts/hooks";

/** The place on the page that its address names. A new object each time someone goes there, also to the same place again. */
export type Arrival = {
  /** "bm25" in /learn/glossary#bm25. Empty for the top of the page. */
  id: string;
  /** False after the browser's Back: that is for returning to where they were, not for going to the start of the place. */
  goThere: boolean;
  /** After Back: how far down the page they were at this address. */
  scrollY?: number;
};

/** How long a pressed link has to change the address. */
const PATIENCE_MS = 1000;

/** How far down the page the reader was last, at each place that its address has named. */
const lastSeen = new Map<string, number>();
const placeInAddress = () => window.location.hash.slice(1);

/** Where the browser's Back or Forward led to last, until this page is left again. */
let returned: { to: string; scrollY?: number } | null = null;
if (typeof window !== "undefined") {
  // On the way down: the router, which listens too, puts the page up at once. An address that was typed in is announced
  // in the same way, but without a state: the router leaves one on every entry it knows.
  window.addEventListener("popstate", ({ state }) => {
    returned = state === null ? null : { to: window.location.href, scrollY: lastSeen.get(placeInAddress()) };
  }, true);
}
/** The return that led here, if one did. */
const returnHere = () => (returned !== null && returned.to === window.location.href ? returned : null);
const arrivalNow = (): Arrival => ({ id: placeInAddress(), goThere: !returnHere(), scrollY: returnHere()?.scrollY });

type Reading = {
  /** Which page it is of. The one that a link leads to is another page, and nothing of the one before holds for it. */
  path: string | null;
  arrival: Arrival;
  /** Where the reader was put for that arrival. */
  shown: { arrival: Arrival; scrollY: number } | null;
  /** What is typed in the field of the glossary. */
  typed: string;
};

/**
 * The page that is up. Once it is known that a member reads, the frame around the page is another one, and the page is made
 * anew in it. The new one goes on from here, so that nobody who has begun to read is led to the place a second time or
 * loses what they typed.
 */
let up: Reading | null = null;

/**
 * Brings the reader to the place in the address and puts the focus there. The browser does it alone only for a page that
 * the server sent. A link that the router follows changes the address without an event, so the presses themselves are watched.
 * After Back it puts them where they were instead.
 */
export function useArrival(): { arrival: Arrival } {
  const served = useServed();
  const path = usePathname();
  /** What this page had in the focus, where it is made anew. A page that a link leads to is not: the one before is still up while it is made. */
  const [before] = React.useState(() => (up && up.path === path ? { focus: document.activeElement?.id } : null));
  const [back] = React.useState(() => !before && returnHere() !== null);
  const [reading] = React.useState<Reading>(() => (before && up ? { ...up } : { path, arrival: back ? arrivalNow() : { id: "", goThere: false }, shown: null, typed: "" }));
  const [arrival, setArrival] = React.useState(reading.arrival);

  React.useLayoutEffect(() => {
    up = reading;
    if (before?.focus) document.getElementById(before.focus)?.focus({ preventScroll: true });
    return () => { if (up === reading) up = null; };
  }, [reading, before]);

  React.useEffect(() => {
    const changed = () => setArrival(arrivalNow());
    const pressed = (e: MouseEvent) => {
      const link = (e.target as Element).closest<HTMLAnchorElement>("a[href]");
      if (!link?.hash || link.pathname !== window.location.pathname || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const { hash } = link;
      const until = performance.now() + PATIENCE_MS;
      const look = () => {
        if (window.location.hash === hash) setArrival({ id: placeInAddress(), goThere: true });
        else if (performance.now() < until) requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    };

    if (window.location.hash && !back && !before) changed();
    window.addEventListener("hashchange", changed);
    document.addEventListener("click", pressed, true); // on the way down: an open explanation keeps presses to itself
    return () => {
      returned = null; // whoever is led here the next time comes for the place
      window.removeEventListener("hashchange", changed);
      document.removeEventListener("click", pressed, true);
    };
  }, [back, before]);

  // A layout effect, for this has to end before the next page is up and scrolls to its own top.
  React.useLayoutEffect(() => {
    const scrolled = () => { lastSeen.set(placeInAddress(), window.scrollY); };
    window.addEventListener("scroll", scrolled, { passive: true });
    return () => window.removeEventListener("scroll", scrolled);
  }, []);

  React.useLayoutEffect(() => {
    const { shown } = reading;
    reading.arrival = arrival;
    if (!arrival.goThere) return;
    // The page was made anew in another frame. Whoever has not moved since is kept at their place.
    const again = shown?.arrival === arrival;
    if (again && shown.scrollY !== window.scrollY) return;
    const place = document.getElementById(arrival.id);
    // The browser has brought them there by itself, and they may have read on since.
    const there = served && !shown && window.scrollY > 0;
    if (!there) place?.scrollIntoView();
    if (!again) place?.focus({ preventScroll: true });
    reading.shown = { arrival, scrollY: window.scrollY };
  }, [reading, served, arrival]);

  React.useLayoutEffect(() => {
    const { scrollY } = arrival;
    if (scrollY === undefined) return;
    // Chrome puts them back by itself, but then goes to the place in the address all the same. By the next frame it has
    // done both, and nothing of that has been drawn.
    const frame = requestAnimationFrame(() => window.scrollTo(0, scrollY));
    return () => cancelAnimationFrame(frame);
  }, [arrival]);

  return { arrival };
}

/** The words that a term is looked for by. */
export function useTyped(): [typed: string, type: (words: string) => void] {
  const [typed, setTyped] = React.useState(() => up?.typed ?? "");
  React.useEffect(() => { if (up) up.typed = typed; }, [typed]);
  return [typed, setTyped];
}
