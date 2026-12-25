"use client";

import * as React from "react";
import { useServed } from "@/components/charts/hooks";

/** The place on the page that its address names. A new object each time someone goes there, also to the same place again. */
export type Arrival = {
  /** "bm25" in /learn#bm25. Empty for the top of the page. */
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

/** What was open in each part of the page when it was left. */
const whenLeft = new Map<string, readonly string[]>();

type Reading = {
  arrival: Arrival;
  /** Where the reader was put for that arrival. */
  shown: { arrival: Arrival; scrollY: number } | null;
  /** What is open in the parts where something was opened or closed. */
  opened: Map<string, readonly string[]>;
  /** What is typed in the field of the glossary. */
  typed: string;
};

/**
 * The page that is up. Once it is known that a member reads, the frame around the page is another one, and the page is made
 * anew in it. The new one goes on from here, so that nobody who has begun to read is led to the place a second time or
 * finds closed what they had opened.
 */
let up: Reading | null = null;

/**
 * Brings the reader to the place in the address and puts the focus there. The browser does it alone only for a page that
 * the server sent, and before the scripts run (`styles.served` opens what the place is in). A link that the router follows
 * changes the address without an event, so the presses themselves are watched. After Back it puts them where they were
 * instead. `arrived` is false until the page has seen to the place it was opened at.
 *
 * `waiting` is for what makes the page taller once it comes. Whoever has not moved on by then is kept at their place,
 * which not every browser does, and none does always.
 */
export function useArrival(waiting: boolean): { arrival: Arrival; arrived: boolean } {
  const served = useServed();
  /** What the page before had in the focus, where this one takes its place. */
  const [before] = React.useState(() => up && { focus: document.activeElement?.id });
  const [back] = React.useState(() => !before && returnHere() !== null);
  const [reading] = React.useState<Reading>(() => (up ? { ...up, opened: new Map(up.opened) } : { arrival: back ? arrivalNow() : { id: "", goThere: false }, shown: null, opened: new Map(), typed: "" }));
  const [arrival, setArrival] = React.useState(reading.arrival);
  const [arrived, setArrived] = React.useState(before !== null);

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
    setArrived(true);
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
    const again = shown?.arrival === arrival;
    if (again && shown.scrollY !== window.scrollY) return;
    const place = document.getElementById(arrival.id);
    // The browser has brought them there by itself, and they may have read on since.
    const there = served && !shown && window.scrollY > 0;
    if (!there) place?.scrollIntoView();
    if (!again) place?.focus({ preventScroll: true });
    reading.shown = { arrival, scrollY: window.scrollY };
  }, [reading, served, arrival, waiting]);

  React.useLayoutEffect(() => {
    const { scrollY } = arrival;
    if (scrollY === undefined) return;
    // Chrome puts them back by itself, but then goes to the place in the address all the same. By the next frame it has
    // done both, and nothing of that has been drawn.
    const frame = requestAnimationFrame(() => window.scrollTo(0, scrollY));
    return () => cancelAnimationFrame(frame);
  }, [arrival]);

  return { arrival, arrived };
}

/**
 * Which of the things that fold in a part of the page are open. Someone sent to one of them, or to something inside it,
 * came to read it, so it opens. Someone who comes back finds them as they were, or the browser would put them at another
 * place than they left.
 */
export function useOpened<Id extends string>(
  part: string, ids: readonly Id[], atFirst: readonly Id[], anchors: (id: Id) => string | readonly string[], arrival: Arrival,
): [open: readonly Id[], set: (id: Id, open: boolean) => void] {
  const [first] = React.useState(() => (up?.opened.get(part) ?? (returnHere() && whenLeft.get(part)) ?? atFirst) as readonly Id[]);
  const [open, setOpen] = React.useState(first);
  const set = (id: Id, on: boolean) => setOpen((all) => [...all.filter((other) => other !== id), ...(on ? [id] : [])]);
  React.useEffect(() => {
    whenLeft.set(part, open);
    if (open !== first) up?.opened.set(part, open);
  }, [part, open, first]);

  const [seen, setSeen] = React.useState(arrival);
  if (seen !== arrival) {
    setSeen(arrival);
    const sentTo = arrival.goThere && ids.find((id) => [anchors(id)].flat().includes(arrival.id));
    if (sentTo) set(sentTo, true);
  }
  return [open, set];
}

/** The words that a term is looked for by. */
export function useTyped(): [typed: string, type: (words: string) => void] {
  const [typed, setTyped] = React.useState(() => up?.typed ?? "");
  React.useEffect(() => { if (up) up.typed = typed; }, [typed]);
  return [typed, setTyped];
}
