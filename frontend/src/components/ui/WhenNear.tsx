"use client";

import * as React from "react";

/** How far from the screen it comes to life, in screens. */
const NEAR = "100% 0px";

/**
 * For a part of a page that is much work to bring to life, such as a chart of hundreds of marks or a long table. As the server
 * sent it, it is there to see and to read, and the scripts leave it alone until the reader comes near: then it is made anew in
 * its place. What lies closed in a `<details>` is near once that is opened. A page that opens in the browser, without anything
 * from the server, has it alive from the start.
 */
export function WhenNear({ children }: { children: React.ReactNode }) {
  const id = React.useId();
  // What the server sent is on the page before React is. Where it is not, this is the server, or a page made in the browser.
  const [waiting, setWaiting] = React.useState(() => typeof document !== "undefined" && document.getElementById(id) !== null);
  const watch = React.useCallback((place: HTMLElement | null) => {
    if (!place) return;
    const near = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) React.startTransition(() => setWaiting(false)); }, { rootMargin: NEAR });
    near.observe(place);
    return () => near.disconnect();
  }, []);
  // React looks at nothing inside an element whose content is given as HTML, and in a page from the server it does not write it either.
  if (waiting) return <div ref={watch} id={id} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: "" }} />;
  return <div key="alive" id={id}>{children}</div>;
}
