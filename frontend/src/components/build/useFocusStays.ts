"use client";

import * as React from "react";

/** On an element that takes the focus when a button inside it goes away with its own press. */
export const HOLDS_FOCUS = { "data-holds-focus": "", tabIndex: -1 } as const;

/**
 * Many buttons of the room are gone once they were pressed: "Start from it" is then open, "Undo" has nothing left to undo. The
 * browser would put the focus back to the top of the page. Here it goes to the nearest part around the button that is still
 * there (`HOLDS_FOCUS`), and else to the page. Give what this returns to the room as its `ref`.
 */
export function useFocusStays(): React.RefCallback<HTMLElement> {
  return React.useCallback((box: HTMLElement | null) => {
    if (!box) return;
    let pressed: { button: Element; within: HTMLElement[] } | null = null;
    const note = (e: Event) => {
      const button = (e.target as Element).closest("button, a, input");
      const within: HTMLElement[] = [];
      for (let one = button?.parentElement?.closest<HTMLElement>("[data-holds-focus]"); one; one = one.parentElement?.closest<HTMLElement>("[data-holds-focus]")) within.push(one);
      pressed = button && { button, within };
    };
    const look = () => {
      if (!pressed || pressed.button.isConnected) return;
      const { within } = pressed;
      pressed = null;
      if (document.activeElement && document.activeElement !== document.body) return;
      (within.find((one) => one.isConnected) ?? document.getElementById("main"))?.focus({ preventScroll: true });
    };
    box.addEventListener("click", note, true);
    const observer = new MutationObserver(look);
    observer.observe(box, { childList: true, subtree: true });
    return () => {
      box.removeEventListener("click", note, true);
      observer.disconnect();
    };
  }, []);
}
