"use client";

import * as React from "react";
import { goOnFrom } from "./goOnFrom";

/** Long enough for the page before to be gone. */
const AGAIN_MS = 300;

/**
 * A link that is followed inside the site takes the focus away with the page it stood on, and Next leaves it on nothing: a
 * keyboard began again at the top and a screen reader at the start of the document. It goes to the new page instead, unless
 * what held it is still there or the page has given it to something of its own. Where the link named a part of the new page,
 * it goes to that part.
 */
export function useFocusOnNewPage(pathname: string): void {
  const page = React.useRef(pathname);
  React.useEffect(() => {
    if (page.current === pathname) return;
    const give = () => {
      page.current = pathname;
      if (document.activeElement && document.activeElement !== document.body) return;
      const to = document.getElementById(window.location.hash.slice(1)) ?? document.getElementById("main");
      if (to) goOnFrom(to);
    };
    let again = 0;
    // A frame later: by then the page has done what it does with the focus when it opens. And once more a moment after:
    // what was found in that frame can still be the old page's, which takes the focus with it when it goes.
    const frame = window.requestAnimationFrame(() => {
      give();
      again = window.setTimeout(give, AGAIN_MS);
    });
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(again);
    };
  }, [pathname]);
}
