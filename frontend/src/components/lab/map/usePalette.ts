"use client";

import * as React from "react";
import { TONES } from "./tints";

/** The colours a canvas needs, as it cannot take them from the page's CSS by itself. */
export type Palette = {
  /** The inks of the files and the cells, as `TONES` has them. */
  tones: string[];
  /** What the map lies on. */
  page: string;
  sunken: string;
  strong: string;
  /** What an index is drawn in: its centres, its links, the way a search took. */
  index: string;
};

/** Said once for each colour. */
const reported = new Set<string>();

/** A colour that the page's CSS does not have, or no longer by this name. While the site is being built that is an error; people get grey, and the console says so. */
function missing(names: string[]): void {
  const news = names.filter((name) => !reported.has(name));
  if (!news.length) return;
  const said = `The map is drawn in grey where the page has no colour for it: ${news.join(", ")}.`;
  if (process.env.NODE_ENV === "development") throw new Error(said);
  for (const name of news) reported.add(name);
  console.error(said);
}

function read(element: Element): Palette {
  const css = getComputedStyle(element);
  const without: string[] = [];
  const colour = (name: string) => {
    const value = css.getPropertyValue(name).trim();
    if (!value) without.push(name);
    return `rgb(${value || "128 128 128"})`;
  };
  const palette = {
    tones: TONES.map(colour),
    page: colour("--bg"),
    sunken: colour("--sunken"),
    strong: colour("--border-strong"),
    index: colour("--ink"),
  };
  missing(without);
  return palette;
}

/** The colours in force at `ref`, read again whenever the theme changes. */
export function usePalette(ref: React.RefObject<Element | null>): Palette | null {
  const [palette, setPalette] = React.useState<Palette | null>(null);
  React.useLayoutEffect(() => {
    const update = () => { if (ref.current) setPalette(read(ref.current)); };
    update();
    // The theme is a class on <html>.
    const watch = new MutationObserver(update);
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => watch.disconnect();
  }, [ref]);
  return palette;
}
