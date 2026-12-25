import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePalette } from "@/components/lab/map/usePalette";

let without: string[];
let said: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  said = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(window, "getComputedStyle").mockReturnValue({ getPropertyValue: (name: string) => (without.includes(name) ? "" : "1 2 3") } as unknown as CSSStyleDeclaration);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const map = { current: document.createElement("div") };
const look = () => renderHook(() => usePalette(map)).result;

describe("a colour that the page's CSS does not have", () => {
  it("is grey on the map, and is named once in the console", () => {
    without = ["--fg-muted"];
    expect(look().current?.tones).toEqual(["rgb(1 2 3)", "rgb(128 128 128)", "rgb(1 2 3)"]);
    expect(look().current?.index).toBe("rgb(1 2 3)");
    expect(said.mock.calls).toEqual([["The map is drawn in grey where the page has no colour for it: --fg-muted."]]);
  });

  it("is an error while the site is being built", () => {
    vi.stubEnv("NODE_ENV", "development");
    without = ["--sunken"];
    expect(() => look()).toThrow("--sunken");
  });
});
