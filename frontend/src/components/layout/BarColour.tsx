"use client";

import * as React from "react";
import { BAR } from "@/lib/barColour";

/**
 * A phone's browser colours its own bar by what the page asks for, and the page's head asks by the phone's theme. Where the
 * theme was chosen by hand the two differ: a pale bar stood over a dark page. So it is asked again for the theme that is on,
 * and once more whenever moving to another page writes the head anew.
 */
export function BarColour() {
  React.useEffect(() => {
    const page = document.documentElement;
    const ask = () => {
      const colour = page.classList.contains("dark") ? BAR.dark : BAR.light;
      for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) if (meta.content !== colour) meta.content = colour;
    };
    const watch = new MutationObserver(ask);
    watch.observe(page, { attributes: true, attributeFilter: ["class"] });
    watch.observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ["content"] });
    ask();
    return () => watch.disconnect();
  }, []);
  return null;
}
