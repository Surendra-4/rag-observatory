import { afterEach, describe, expect, it, vi } from "vitest";
import { intoView } from "@/components/citations/intoView";

afterEach(() => vi.unstubAllGlobals());

describe("bringing something into view", () => {
  it.each([[false, "smooth"], [true, "auto"]])("with less motion asked for: %s, it is %s", (matches, behavior) => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: matches && query === "(prefers-reduced-motion: reduce)" }));
    const element = document.createElement("p");
    element.scrollIntoView = vi.fn();
    intoView(element, "center");
    expect(element.scrollIntoView).toHaveBeenCalledWith({ behavior, block: "center" });
  });

  it("is nothing when there is nothing to show", () => {
    expect(() => intoView(null, "nearest")).not.toThrow();
  });
});
