"use client";

import * as React from "react";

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

/**
 * Brings the reader to the place in the address and puts the focus there. The browser cannot do it alone: while it
 * looks for the place, this page is still waiting for the account. And a link that the router follows changes the
 * address without an event, so the presses themselves are watched. After Back it puts them where they were instead.
 *
 * `waiting` is for what makes the page taller once it comes. Whoever has not moved on by then is kept at their place,
 * which not every browser does, and none does always.
 */
export function useArrival(waiting: boolean): Arrival {
  const [back] = React.useState(() => returnHere() !== null);
  const [arrival, setArrival] = React.useState<Arrival>(() => (back ? arrivalNow() : { id: "", goThere: false }));
  const shown = React.useRef<{ arrival: Arrival; scrollY: number } | null>(null);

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

    if (window.location.hash && !back) changed();
    window.addEventListener("hashchange", changed);
    document.addEventListener("click", pressed, true); // on the way down: an open explanation keeps presses to itself
    return () => {
      returned = null; // whoever is led here the next time comes for the place
      window.removeEventListener("hashchange", changed);
      document.removeEventListener("click", pressed, true);
    };
  }, [back]);

  // A layout effect, for this has to end before the next page is up and scrolls to its own top.
  React.useLayoutEffect(() => {
    const scrolled = () => { lastSeen.set(placeInAddress(), window.scrollY); };
    window.addEventListener("scroll", scrolled, { passive: true });
    return () => window.removeEventListener("scroll", scrolled);
  }, []);

  React.useLayoutEffect(() => {
    if (!arrival.goThere) return;
    const again = shown.current?.arrival === arrival;
    if (again && shown.current?.scrollY !== window.scrollY) return;
    const place = document.getElementById(arrival.id);
    place?.scrollIntoView();
    if (!again) place?.focus({ preventScroll: true });
    shown.current = { arrival, scrollY: window.scrollY };
  }, [arrival, waiting]);

  React.useLayoutEffect(() => {
    const { scrollY } = arrival;
    if (scrollY === undefined) return;
    // Chrome puts them back by itself, but then goes to the place in the address all the same. By the next frame it has
    // done both, and nothing of that has been drawn.
    const frame = requestAnimationFrame(() => window.scrollTo(0, scrollY));
    return () => cancelAnimationFrame(frame);
  }, [arrival]);

  return arrival;
}

/**
 * Which of the things that fold in a part of the page are open. Someone sent to one of them, or to something inside it,
 * came to read it, so it opens. Someone who comes back finds them as they were, or the browser would put them at another
 * place than they left.
 */
export function useOpened<Id extends string>(
  part: string, ids: readonly Id[], atFirst: readonly Id[], anchors: (id: Id) => string | readonly string[], arrival: Arrival,
): [open: readonly Id[], set: (id: Id, open: boolean) => void] {
  const [open, setOpen] = React.useState(() => (returnHere() && whenLeft.get(part) as readonly Id[] | undefined) || atFirst);
  const set = (id: Id, on: boolean) => setOpen((all) => [...all.filter((other) => other !== id), ...(on ? [id] : [])]);
  React.useEffect(() => { whenLeft.set(part, open); }, [part, open]);

  const [seen, setSeen] = React.useState(arrival);
  if (seen !== arrival) {
    setSeen(arrival);
    const sentTo = arrival.goThere && ids.find((id) => [anchors(id)].flat().includes(arrival.id));
    if (sentTo) set(sentTo, true);
  }
  return [open, set];
}
