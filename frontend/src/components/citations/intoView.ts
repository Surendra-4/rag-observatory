import { calm } from "@/lib/utils/calm";

/** Scrolls to something on the page: smoothly, or at once for people who asked for less motion. */
export function intoView(element: Element | null | undefined, block: ScrollLogicalPosition): void {
  element?.scrollIntoView?.({ behavior: calm() ? "auto" : "smooth", block });
}
