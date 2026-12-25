import { readFileSync } from "node:fs";
import path from "node:path";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FileLegend } from "@/components/lab/map/Legend";
import { RINGS } from "@/components/lab/map/MarkChip";
import { filesOf } from "@/components/lab/map/names";
import { LOOKS, looksFor, SHAPES, TONES } from "@/components/lab/map/tints";

const css = (file: string) => readFileSync(path.resolve(process.cwd(), "src", file), "utf8");
const page = css("app/globals.css");
const THEMES = ["light", "dark"] as const;

/** The value of a colour of the page, as three numbers, in the light and in the dark theme. */
function colour(name: string): { light: number[]; dark: number[] } {
  const [light, dark] = [...page.matchAll(new RegExp(`${name}: ([\\d ]+);`, "g"))].map((match) => match[1].split(" ").map(Number));
  return { light, dark };
}

function contrast(a: number[], b: number[]): number {
  const [light, dark] = [a, b]
    .map((rgb) => rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)))
    .map(([red, green, blue]) => 0.2126 * red + 0.7152 * green + 0.0722 * blue)
    .sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

const looks = (howMany: number) => looksFor(Array.from({ length: howMany }, (_, i) => `File ${i}.pdf`));
const different = (all: unknown[]) => new Set(all.map((one) => JSON.stringify(one))).size;

describe("how files are told apart on the map", () => {
  it("is by a shape of their own for the first eight, and by its outline for eight more, whatever their tones", () => {
    expect(new Set(SHAPES).size).toBe(8);
    expect(different(looks(8).map(({ shape }) => shape))).toBe(8);
    expect(different(looks(16).map(({ shape, fill }) => ({ shape, fill })))).toBe(16);
  });

  it("is by the tone as well where there are more files than that, before two of them look the same", () => {
    expect(different(looks(LOOKS))).toBe(LOOKS);
    expect(looks(LOOKS + 3).slice(LOOKS)).toEqual(looks(3));
  });

  it("does not rest on the shape alone for shapes that are alike when they are small", () => {
    const [disc, triangle, square, diamond, plus, down, cross, dome] = looks(8).map(({ tone, fill }) => `${tone} ${fill}`);
    for (const [a, b] of [[triangle, down], [square, diamond], [plus, cross], [disc, dome], [triangle, dome], [down, dome]]) expect(a).not.toBe(b);
    expect(new Set([disc, triangle, square, diamond]).size).toBe(4); // most maps have no more files than that
  });

  it("does not change for the files that are there when others come after them", () => {
    expect(looks(12).slice(0, 5)).toEqual(looks(5));
  });

  it("is the same in the legend as on the map", () => {
    const passages = looks(12).map((_, i) => ({ doc_id: `file-${i}`, document_name: `File ${i}.pdf`, chunk_index: 0, page_number: null, preview: "" }));
    const { container } = render(<FileLegend files={filesOf(passages)} looks={looks(12)} picked={new Set(looks(12).map((_, i) => i))} onPick={() => {}} />);
    expect([...container.querySelectorAll("[data-look]")].map((mark) => mark.getAttribute("data-look"))).toEqual(looks(12).map(({ shape, tone, fill }) => `${shape} ${tone} ${fill}`));
  });
});

describe("the one colour of the map", () => {
  it.each(THEMES)("leaves its marks to tones of ink that can be made out against the page and told from each other, in the %s theme", (theme) => {
    const tones = TONES.map((name) => colour(name)[theme]);
    for (const tone of tones) {
      expect(contrast(tone, colour("--bg")[theme])).toBeGreaterThanOrEqual(3);
      expect(Math.max(...tone) - Math.min(...tone)).toBeLessThan(32); // coral has 192, and the slate blue that was here 58
    }
    expect(contrast(tones[0], tones[1])).toBeGreaterThan(1.7);
    expect(contrast(tones[1], tones[2])).toBeGreaterThan(1.7);
  });

  it("is coral, for the question and what was found: nothing under the map brings one of its own", () => {
    expect(RINGS.found.stroke).toBe("rgb(var(--accent))");
    expect(css("components/lab/map/map.module.css")).not.toMatch(/--[\w-]+\s*:|#[\da-f]{3}|rgb|hsl/i);
    const named = ["Legend.tsx", "MarkChip.tsx", "Overlay.tsx", "MapSurface.tsx", "tints.ts", "usePalette.ts"].flatMap((file) => [...css(`components/lab/map/${file}`).matchAll(/"(--[\w-]+)"|var\((--[\w-]+)\)/g)].map(([, name, used]) => name ?? used));
    expect([...new Set(named)].sort()).toEqual(["--accent", "--bg", "--border-strong", "--fg-muted", "--ink", "--sunken"]);
  });
});
