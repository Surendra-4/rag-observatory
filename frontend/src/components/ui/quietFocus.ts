/*
 * WebKit rings whatever the page hands the focus to, also where a finger or a mouse did the pressing: a panel opened by a tap
 * stood with a ring round its cross, and a passage that a citation led to with one round its words. Chrome draws that ring for
 * the keyboard only, and so does the site with this.
 */

/** Whether the last thing done was a press, and not a key. */
let pressed = false;

if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", () => { pressed = true; }, true);
  window.addEventListener("keydown", () => {
    pressed = false;
    // Whoever takes to the keyboard is shown where they are, also on what a press had handed the focus to.
    delete (document.activeElement as HTMLElement | null)?.dataset.handed;
  }, true);
  // Wherever the focus goes after a press, handed on by whichever part of the site.
  window.addEventListener("focusin", () => quietIfPressed(), true);
}

/**
 * Call it once the focus has been handed on, where that may happen without an event to say so. A field keeps its edge: that
 * is where one types.
 */
export function quietIfPressed(): void {
  const at = document.activeElement as HTMLElement | null;
  if (!pressed || !at || at === document.body || at.matches("input, textarea, select")) return;
  at.dataset.handed = "";
  at.addEventListener("blur", () => delete at.dataset.handed, { once: true });
}
