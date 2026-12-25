"use client";

import * as React from "react";
import { calm } from "@/lib/utils/calm";
import type { Size } from "./view";

/** An element's inner size, and the device pixels in one CSS pixel. */
export function useSize(ref: React.RefObject<HTMLElement | null>): { size: Size; density: number } {
  const [measured, setMeasured] = React.useState({ size: { width: 0, height: 0 }, density: 1 });
  React.useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const [width, height, density] = [element.clientWidth, element.clientHeight, window.devicePixelRatio || 1];
      setMeasured((last) => (last.size.width === width && last.size.height === height && last.density === density ? last : { size: { width, height }, density }));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    window.addEventListener("resize", measure); // also fires when the page is zoomed or moved to another screen
    return () => { watch.disconnect(); window.removeEventListener("resize", measure); };
  }, [ref]);
  return measured;
}

/** Whether the element has been on the screen. */
export function useSeen(ref: React.RefObject<HTMLElement | null>): boolean {
  const [seen, setSeen] = React.useState(false);
  React.useEffect(() => {
    if (!ref.current || calm()) return setSeen(true);
    const watch = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      setSeen(true);
      watch.disconnect();
    }, { threshold: 0.4 });
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, [ref]);
  return seen;
}

/** From 0 to 1 over half a second after `shape` changes; 1 at first and with reduced motion. */
export function useGrowth(shape: string): number {
  const [grown, setGrown] = React.useState(1);
  const last = React.useRef(shape);
  React.useLayoutEffect(() => {
    if (last.current === shape) return;
    last.current = shape;
    if (calm()) return;
    const began = performance.now();
    let ticking = 0;
    const tick = (now: number) => {
      const done = Math.min(Math.max((now - began) / 550, 0), 1);
      setGrown(1 - (1 - done) ** 4);
      if (done < 1) ticking = requestAnimationFrame(tick);
    };
    setGrown(0);
    ticking = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(ticking); setGrown(1); };
  }, [shape]);
  return grown;
}

/** A few words that go away by themselves. */
export function useHint(): [string | null, (hint: string) => void] {
  const [hint, setHint] = React.useState<string | null>(null);
  const timer = React.useRef(0);
  React.useEffect(() => () => window.clearTimeout(timer.current), []);
  const say = React.useCallback((words: string) => {
    window.clearTimeout(timer.current);
    setHint(words);
    timer.current = window.setTimeout(() => setHint(null), 2200);
  }, []);
  return [hint, say];
}
