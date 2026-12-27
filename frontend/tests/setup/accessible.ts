import axe from "axe-core";
import { expect } from "vitest";

/**
 * Holds what is on the page to the rules of WCAG 2.2, levels A and AA, as far as axe can tell them here. The test browser draws
 * nothing, so contrast and the size of targets are looked at in a real one. A screen reader is not among what is tried either.
 */
export async function expectAccessible(page: Element = document.body): Promise<void> {
  // A page of the site has a language and a title from its layout, which is not there in a test.
  document.documentElement.lang ||= "en";
  // Nor is the stylesheet, and what is not shown would be taken for shown.
  if (!document.getElementById("shown")) document.head.insertAdjacentHTML("beforeend", '<style id="shown">.hidden, [hidden] { display: none; }</style>');
  const { violations } = await axe.run(page, {
    resultTypes: ["violations"],
    runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
    rules: { "color-contrast": { enabled: false }, "target-size": { enabled: false }, "document-title": { enabled: false } },
  });
  expect(violations.map(({ id, help, nodes }) => `${id}: ${help}: ${nodes.map(({ html }) => html.slice(0, 200)).join(" | ")}`)).toEqual([]);
}
