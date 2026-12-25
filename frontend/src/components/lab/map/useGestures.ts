"use client";

import * as React from "react";
import type { Point } from "./view";

type Handlers = {
  move: (dx: number, dy: number) => void;
  /** Returns whether the map could zoom any further that way. */
  zoom: (factor: number, at: Point) => boolean;
  tap: (at: Point, reach: number) => void;
  /** Where the pointer rests; null once it has left or drags. Never called for a finger. */
  hover: (at: Point | null, reach: number) => void;
  /** The page took a gesture that someone may have meant for the map. */
  passedOn: (gesture: "wheel" | "finger") => void;
};

/** How close to a dot counts as on it, in pixels. */
const REACH = { mouse: 12, touch: 24 };
/** Movement below this is a press, not a drag. */
const SLOP = { mouse: 4, touch: 9 };

/**
 * Mouse, pen, wheel and fingers on the map. The page keeps its own scrolling: one finger moving up or down scrolls the
 * page (the element has `touch-action: pan-y`), two fingers move and zoom the map, and the wheel zooms only after a
 * press on the map or with Ctrl or Cmd held, until the pointer leaves.
 */
export function useGestures(ref: React.RefObject<HTMLElement | null>, handlers: Handlers): void {
  const latest = React.useRef(handlers);
  React.useLayoutEffect(() => { latest.current = handlers; });

  React.useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const held = new Map<number, Point>();
    let pressedAt: Point = { x: 0, y: 0 };
    let dragging = false;
    let engaged = false;
    let lastMoved = -Infinity;

    const at = (event: MouseEvent): Point => {
      const box = element.getBoundingClientRect();
      return { x: event.clientX - box.left - element.clientLeft, y: event.clientY - box.top - element.clientTop };
    };
    const kind = (event: PointerEvent) => (event.pointerType === "touch" ? "touch" : "mouse");
    /** An open card lies over the map but is not part of it: its text can be selected, and no dot under it is pointed at. */
    const onCard = (event: PointerEvent) => (event.target as Element).closest("[data-card]") !== null;

    const down = (event: PointerEvent) => {
      if (event.button !== 0 || onCard(event)) return;
      element.setPointerCapture?.(event.pointerId);
      engaged = event.pointerType !== "touch";
      dragging = held.size > 0; // a second finger is never a press
      pressedAt = at(event);
      held.set(event.pointerId, pressedAt);
    };

    const move = (event: PointerEvent) => {
      const now = at(event);
      const before = held.get(event.pointerId);
      if (!before) {
        if (event.movementX || event.movementY) lastMoved = event.timeStamp;
        if (event.pointerType !== "touch") latest.current.hover(onCard(event) ? null : now, REACH.mouse);
        return;
      }
      if (!dragging) {
        if (Math.hypot(now.x - pressedAt.x, now.y - pressedAt.y) < SLOP[kind(event)]) return;
        dragging = true;
        latest.current.hover(null, 0);
      }
      held.set(event.pointerId, now);
      const other = [...held].find(([id]) => id !== event.pointerId)?.[1];
      if (!other) {
        latest.current.move(now.x - before.x, now.y - before.y);
        return;
      }
      latest.current.move((now.x - before.x) / 2, (now.y - before.y) / 2);
      const apart = Math.hypot(before.x - other.x, before.y - other.y);
      if (apart > 0) latest.current.zoom(Math.hypot(now.x - other.x, now.y - other.y) / apart, { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 });
    };

    const up = (event: PointerEvent) => {
      if (held.delete(event.pointerId) && !dragging) latest.current.tap(at(event), REACH[kind(event)]);
    };

    const cancel = (event: PointerEvent) => {
      // The browser took the finger over to scroll the page.
      if (held.delete(event.pointerId) && !dragging && event.pointerType === "touch") latest.current.passedOn("finger");
    };

    const leave = (event: PointerEvent) => {
      if (event.pointerType === "touch" || held.size) return;
      engaged = false;
      latest.current.hover(null, 0);
    };

    const wheel = (event: WheelEvent) => {
      const meant = event.ctrlKey || event.metaKey; // a pinch on a trackpad arrives as a wheel with Ctrl held
      if (!meant && !engaged) {
        // Said only to someone who was moving about on the map, not to someone scrolling past it.
        if (event.timeStamp - lastMoved < 1200) latest.current.passedOn("wheel");
        return;
      }
      const lines = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
      const moved = latest.current.zoom(Math.exp(-event.deltaY * lines * (event.ctrlKey ? 0.01 : 0.002)), at(event));
      if (moved || meant) event.preventDefault();
    };

    element.addEventListener("pointerdown", down);
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerup", up);
    element.addEventListener("pointercancel", cancel);
    element.addEventListener("pointerleave", leave);
    element.addEventListener("wheel", wheel, { passive: false }); // React's own wheel listener cannot stop the page from scrolling
    return () => {
      element.removeEventListener("pointerdown", down);
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerup", up);
      element.removeEventListener("pointercancel", cancel);
      element.removeEventListener("pointerleave", leave);
      element.removeEventListener("wheel", wheel);
    };
  }, [ref]);
}
