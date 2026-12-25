"use client";

import * as React from "react";
import { createPainter, type Picture } from "./paint";
import { centreSize, dotRadius, linksThatFit, refit, type Size, type Transform } from "./view";

/** How far the canvas reaches beyond the frame on every side, in pixels: so far the map can be moved without drawing it again. */
export const SPARE = 120;
/** While the view changes, the map is drawn anew only after a rest of this many times what the last drawing took, */
const REST = 4;
/** though never after a longer one than this many milliseconds, so that the map is soon sharp again. */
const LONGEST = 1000;

type Drawn = { picture: Picture; size: Size; density: number; grown: number; transform: Transform };

/**
 * Keeps the canvas showing the picture as the map is looked at now. On a phone, drawing thousands of dots takes longer
 * than a frame. So a finished picture is moved along with the map as one piece, and while someone zooms it is scaled,
 * and drawn anew only now and then and once at the end. Returns whether the browser gave nothing to draw the dots with.
 */
export function usePainting(ref: React.RefObject<HTMLCanvasElement | null>, picture: Picture | null, { size, transform: { scale, left, top }, zoom, density, grown }: {
  /** The frame, in CSS pixels. */
  size: Size;
  transform: Transform;
  zoom: number;
  density: number;
  grown: number;
}): boolean {
  const [painter] = React.useState(createPainter);
  const [undrawn, setUndrawn] = React.useState(false);
  const drawn = React.useRef<Drawn | null>(null);
  /** The drawing that is due once the rest after the last one is over. */
  const next = React.useRef<(() => void) | null>(null);
  const resting = React.useRef<Drawn | null>(null);
  React.useEffect(() => () => { next.current = null; }, []);

  React.useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas || !picture || !size.width) return;
    const context = canvas.getContext("2d");
    if (!context) return setUndrawn(true);
    const whole = { width: size.width + 2 * SPARE, height: size.height + 2 * SPARE };
    const transform = { scale, left: left + SPARE, top: top + SPARE };

    const draw = () => {
      const began = performance.now();
      const [width, height] = [Math.round(whole.width * density), Math.round(whole.height * density)];
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      const centres = picture.centres.reduce((sum, { at }) => sum + at.length / 2, 0);
      const drew = painter(context, picture, {
        size: whole, transform, radius: dotRadius(picture.ids.length, size, zoom), centre: centreSize(centres, size, zoom), links: linksThatFit(size), density, grown,
      });
      setUndrawn(!drew);
      canvas.style.transform = "none";
      next.current = null;
      const now: Drawn = { picture, size, density, grown, transform };
      drawn.current = resting.current = now;
      // Much of the work is the browser's, after this script: what it took shows in when the frames after it come.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const took = performance.now() - began;
        window.setTimeout(() => {
          if (resting.current !== now) return; // another drawing has begun a rest of its own
          resting.current = null;
          next.current?.();
        }, Math.min(REST * took, LONGEST));
      }));
    };

    const last = drawn.current;
    if (!last || last.picture !== picture || last.size !== size || last.density !== density || last.grown !== grown) return draw();
    const { times, right, down } = refit(last.transform, transform);
    const covers = right <= SPARE && down <= SPARE && right + whole.width * times >= SPARE + size.width && down + whole.height * times >= SPARE + size.height;
    const fits = times === 1 && covers;
    if (!fits && !resting.current) return draw();
    next.current = fits ? null : draw;
    const snap = (offset: number) => (times === 1 ? Math.round(offset * density) / density : offset); // on whole device pixels the dots stay sharp
    canvas.style.transform = `matrix(${times}, 0, 0, ${times}, ${snap(right)}, ${snap(down)})`;
  }, [ref, painter, picture, size, scale, left, top, zoom, density, grown]);
  return undrawn;
}
