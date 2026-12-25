"use client";

import * as React from "react";

/**
 * Which one of a chart's items is pressed; pressing it again lets it go. The page can hold the choice (`selected` with
 * `onSelect`). If it does not, the chart does.
 */
export function useChoice(selected?: string | null, onSelect?: (id: string | null) => void): [chosen: string | null, press: (id: string) => void] {
  const [own, setOwn] = React.useState<string | null>(null);
  const chosen = selected === undefined ? own : selected;
  const press = (id: string) => {
    const next = id === chosen ? null : id;
    setOwn(next);
    onSelect?.(next);
  };
  return [chosen, press];
}

/** The item an event happened on, by the `data-item` of what holds the target. */
export const itemOf = (e: React.SyntheticEvent): string | null => (e.target as Element).closest("[data-item]")?.getAttribute("data-item") ?? null;

type Pointing = Required<Pick<React.DOMAttributes<HTMLElement>, "onPointerOver" | "onPointerLeave" | "onFocus" | "onBlur">>;

/** The item a pointer or the focus is on. Give the handlers to what holds the items, and each item its id as `data-item`. */
export function usePointed(): [pointed: string | null, pointing: Pointing] {
  const [pointed, setPointed] = React.useState<string | null>(null);
  const point = (e: React.SyntheticEvent) => setPointed(itemOf(e));
  const leave = () => setPointed(null);
  return [pointed, { onPointerOver: point, onPointerLeave: leave, onFocus: point, onBlur: leave }];
}

const never = () => () => {};

/** Whether a component was already in the page that the server sent, and has only come to life. False for one that is made in the browser. */
export function useServed(): boolean {
  const now = React.useSyncExternalStore(never, () => false, () => true);
  const [first] = React.useState(now);
  return first;
}

/**
 * How wide an element is on the page, in pixels: 0 until it is there, and what it was last while it is out of sight. Give `ref`
 * to the element. What the server sent is in sight already, so its new drawing is made bit by bit and holds nothing else up.
 */
export function useWidth(): [ref: React.RefCallback<HTMLElement>, width: number] {
  const [width, setWidth] = React.useState(0);
  const served = useServed();
  const ref = React.useCallback((element: HTMLElement | null) => {
    if (!element) return;
    const measure = () => {
      const wide = element.clientWidth;
      if (!wide) return;
      if (served) React.startTransition(() => setWidth(wide));
      else setWidth(wide);
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    return () => watch.disconnect();
  }, [served]);
  return [ref, width];
}
