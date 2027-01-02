import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/pageErrors", () => ({ tellOfPageError: vi.fn() }));

const source = readFileSync(path.join(process.cwd(), "src/app/global-error.tsx"), "utf8");
const boom = new Error("boom");
const reset = vi.fn();

beforeEach(() => {
  vi.resetModules(); // whether it was tried before is forgotten
  reset.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

async function show() {
  const { default: GlobalError } = await import("@/app/global-error");
  await act(async () => { render(<GlobalError error={boom} reset={reset} />, { container: document }); });
}

describe("the page for when the frame of the site broke", () => {
  it("says whose site it is and what happened, and puts the error in the console", async () => {
    await show();
    expect(document.title).toBe("Something broke on this page · The RAG Observatory");
    expect(within(screen.getByRole("banner")).getByRole("link", { name: "The RAG Observatory home" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Something broke on this page");
    expect(console.error).toHaveBeenCalledWith("[site error]", boom);
  });

  it("draws the page again when asked to, and leads home", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reset).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("link", { name: "Home page" })).toHaveAttribute("href", "/");
  });

  it.each([["dark", "dark"], ["light", "light"], ["system", "system"], [null, null]])("follows the theme that was chosen (%s)", async (chosen, shown) => {
    if (chosen) window.localStorage.setItem("rag_theme", chosen);
    await show();
    expect(document.documentElement.getAttribute("data-theme")).toBe(shown);
  });

  it("tells the server of it, with what is fetched only then", async () => {
    await show();
    const { tellOfPageError } = await import("@/lib/pageErrors");
    await vi.waitFor(() => expect(tellOfPageError).toHaveBeenCalledWith(boom));
    expect(source).toMatch(/import\("@\/lib\/pageErrors"\)\.then\(.*\)\.catch\(\(\) => \{\}\);/);
  });

  it("stands where even that cannot be had", async () => {
    vi.doMock("@/lib/pageErrors", () => { throw new Error("no such file"); });
    await show();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Something broke on this page");
    vi.doUnmock("@/lib/pageErrors");
  });

  // They are written out twice, as this page can use nothing of the other's. TopBar has the widths in the names of its classes.
  it("has a header as high as that of every page, with the name in the same place and as large", () => {
    const [bar, wrap] = ["TopBar.tsx", "wrap.ts"].map((file) => readFileSync(path.join(process.cwd(), "src/components/layout", file), "utf8"));
    expect(bar).toContain('"flex h-14 items-center min-[53.75rem]:h-[4.9375rem]"');
    expect(bar).toContain('"text-base min-[23.4375rem]:text-lg min-[53.75rem]:text-[1.375rem]"');
    expect(wrap).toContain('"mx-auto w-full max-w-[80.5rem] px-4 sm:px-6"');
    expect(source).toMatch(/\.name \{[^}]*height: 3\.5rem; font-size: 1rem;/);
    expect(source).toContain("@media (min-width: 23.4375rem) { .broken .name { font-size: 1.125rem; } }");
    expect(source).toContain("@media (min-width: 53.75rem) { .broken .name { height: 4.9375rem; font-size: 1.375rem; } }");
    expect(source).toMatch(/max-width: 80\.5rem; margin: 0 auto; padding: 0 1rem; \}/);
  });

  // The button for the rooms is 2.75rem wide, pulled 0.75rem to the left, with 0.25rem after it: the name of every page stands
  // 2.25rem further in while that button is there.
  it.each([[undefined, "53.74875rem", "min-[53.75rem]:hidden"], ["yes", "62.49875rem", "min-[62.5rem]:hidden"]])("keeps the name where the button for the rooms stands before it, as far up as that button does (pipelines as built: %s)", async (built, below, until) => {
    const [bar, menu] = ["TopBar.tsx", "RoomsMenu.tsx"].map((file) => readFileSync(path.join(process.cwd(), "src/components/layout", file), "utf8"));
    expect(bar).toContain('<RoomsMenu className={cn("-ms-3 me-1",');
    expect(bar).toContain(until);
    expect(menu).toContain("h-11 w-11");
    vi.stubEnv("PIPELINES_AS_BUILT", built);
    const { default: GlobalError } = await import("@/app/global-error");
    expect(renderToStaticMarkup(<GlobalError error={boom} reset={reset} />)).toContain(`@media (max-width: ${below}) { .broken .name { padding-left: 2.25rem; } }`);
    vi.unstubAllEnvs();
  });

  it("needs nothing of the site's own, which may be what broke", async () => {
    expect([...source.matchAll(/from "([^"]+)"/g)].map(([, from]) => from)).toEqual(["react"]);
    const { default: GlobalError } = await import("@/app/global-error");
    expect(renderToStaticMarkup(<GlobalError error={boom} reset={reset} />)).toMatch(/^<html lang="en">.*prefers-color-scheme: dark.*<\/html>$/s);
  });
});
