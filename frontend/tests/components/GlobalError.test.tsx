import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { act, fireEvent, render, screen } from "@testing-library/react";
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
    expect(document.title).toBe("This page stopped working · The RAG Observatory");
    expect(screen.getByText("The RAG Observatory", { selector: "p" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("This page stopped working");
    expect(console.error).toHaveBeenCalledWith("[site error]", boom);
  });

  it("draws the page again when asked to, and leads home past what sends a member on to Ask", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reset).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("link", { name: "Home page" })).toHaveAttribute("href", "/#top");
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
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("This page stopped working");
    vi.doUnmock("@/lib/pageErrors");
  });

  it("needs nothing of the site's own, which may be what broke", async () => {
    expect([...source.matchAll(/from "([^"]+)"/g)].map(([, from]) => from)).toEqual(["react"]);
    const { default: GlobalError } = await import("@/app/global-error");
    expect(renderToStaticMarkup(<GlobalError error={boom} reset={reset} />)).toMatch(/^<html lang="en">.*prefers-color-scheme: dark.*<\/html>$/s);
  });
});
