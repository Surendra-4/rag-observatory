/**
 * Puts the focus on a part of the page without a ring round it and without scrolling, so that the keyboard goes on from there.
 * A part that takes none, as a panel of the settings does, is made to: a browser that finds the part itself goes on from it
 * all the same.
 */
export function goOnFrom(part: HTMLElement): void {
  if (!part.hasAttribute("tabindex")) {
    part.setAttribute("tabindex", "-1");
    part.style.outline = "none";
  }
  part.focus({ preventScroll: true });
}
