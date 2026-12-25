"use client";

import * as React from "react";
import { calm } from "@/lib/utils/calm";
import { home, isAt, isHome, nudgeTo, panBy, viewOf, zoomAt, type Frame, type Point, type View } from "./view";

const GLIDE_MS = 360;

type ViewControl = {
  view: View;
  atHome: boolean;
  move: (dx: number, dy: number) => void;
  /** Zoom at once, as a gesture does. Returns whether anything changed. */
  zoom: (factor: number, at: Point) => boolean;
  /** Zoom in one smooth step around the middle, as a button does. */
  step: (factor: number) => void;
  /** Everything in view. */
  reset: () => void;
  /** Back to the view it starts with. */
  begin: () => void;
  /** Get as close as shows all of these map points. */
  close: (points: Point[]) => void;
  /** Move just far enough that a map point can be seen well. */
  bring: (point: Point) => void;
};

/** As close as shows all of these, or everything where that is no closer. */
function closeTo(frame: Frame, around: readonly Point[]): View {
  const view = viewOf(frame, around);
  return view.zoom > 1 ? view : home(frame);
}

/**
 * Where the map is being looked at. While nobody has moved it, it shows everything, or all of `around` where that is given,
 * whatever the frame's size.
 */
export function useView(frame: Frame, around: readonly Point[] | null = null): ViewControl {
  const [moved, setMoved] = React.useState<View | null>(null);
  const first = around?.length ? closeTo(frame, around) : home(frame);
  const view = moved ?? first;
  const now = React.useRef({ view, frame, first });
  const goal = React.useRef<View | null>(null);
  const ticking = React.useRef(0);
  React.useLayoutEffect(() => { now.current = { view, frame, first }; });
  React.useEffect(() => () => cancelAnimationFrame(ticking.current), []);

  const actions = React.useMemo(() => {
    const show = (next: View) => {
      now.current = { ...now.current, view: next };
      setMoved(isAt(next, now.current.first, now.current.frame) ? null : next);
    };
    const jump = (next: View) => {
      cancelAnimationFrame(ticking.current);
      goal.current = null;
      show(next);
    };
    const glide = (to: View) => {
      cancelAnimationFrame(ticking.current);
      if (calm()) return jump(to);
      goal.current = to;
      const from = now.current.view;
      const began = performance.now();
      const tick = (time: number) => {
        const done = Math.min(Math.max((time - began) / GLIDE_MS, 0), 1);
        if (done === 1) return jump(to);
        const eased = 1 - (1 - done) ** 4;
        const zoom = from.zoom * (to.zoom / from.zoom) ** eased;
        // Measured in 1 / zoom, the middle moves in step with the zooming, so a point that is to stay in place does.
        const share = from.zoom === to.zoom ? eased : (1 / from.zoom - 1 / zoom) / (1 / from.zoom - 1 / to.zoom);
        show({ x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share, zoom });
        ticking.current = requestAnimationFrame(tick);
      };
      ticking.current = requestAnimationFrame(tick);
    };
    return {
      move: (dx: number, dy: number) => jump(panBy(now.current.view, now.current.frame, dx, dy)),
      zoom: (factor: number, at: Point) => {
        const before = now.current.view;
        const next = zoomAt(before, now.current.frame, factor, at);
        const changed = next.zoom !== before.zoom || isHome(next, now.current.frame) !== isHome(before, now.current.frame);
        if (changed) jump(next);
        return changed;
      },
      step: (factor: number) => {
        const { frame, view } = now.current;
        glide(zoomAt(goal.current ?? view, frame, factor, { x: frame.width / 2, y: frame.height / 2 }));
      },
      reset: () => {
        if (!isHome(goal.current ?? now.current.view, now.current.frame)) glide(home(now.current.frame));
      },
      begin: () => {
        if (!isAt(goal.current ?? now.current.view, now.current.first, now.current.frame)) glide(now.current.first);
      },
      close: (points: Point[]) => glide(viewOf(now.current.frame, points)),
      bring: (point: Point) => {
        const from = goal.current ?? now.current.view;
        const to = nudgeTo(from, now.current.frame, point);
        if (to !== from) glide(to);
      },
    };
  }, []);

  return { view, atHome: isHome(view, frame), ...actions };
}
