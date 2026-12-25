import { readFileSync } from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FilesPlate } from "@/components/plates/FilesPlate";
import { FindingsPlate } from "@/components/plates/FindingsPlate";
import { IndexesPlate } from "@/components/plates/IndexesPlate";
import { LearnPlate } from "@/components/plates/LearnPlate";
import { ObservatoryPlate } from "@/components/plates/ObservatoryPlate";

const PLATES = { ObservatoryPlate, FilesPlate, IndexesPlate, LearnPlate, FindingsPlate };
const css = readFileSync(path.resolve(process.cwd(), "src/components/plates/plates.module.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
/** The inks a block of the style sheet sets, by name. */
const inks = (block: string) => Object.fromEntries([...block.matchAll(/(--plate-[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value]));
const light = inks(/\n\.plate \{([^}]*)\}/.exec(`\n${css}`)![1]);
const dark = inks(/:global\(\.dark\) \.plate \{([^}]*)\}/.exec(css)![1]);

describe.each(Object.entries(PLATES))("%s", (_, Plate) => {
  it("draws itself without a script, in the size it is given", () => {
    const { container } = render(<Plate className="h-40" />);
    expect(container.firstElementChild).toHaveClass("h-40");
    const paths = [...container.querySelectorAll("path")].map((one) => one.getAttribute("d")!);
    expect(paths.length).toBeGreaterThan(20);
    for (const d of paths) expect(d).toMatch(/^M[\d\s.,MLHVCQAZmlhvcqaz-]+$/);
  });

  it("is not there for a screen reader", () => {
    const { container } = render(<Plate />);
    expect(container.querySelector("svg")!.closest("[aria-hidden='true']")).not.toBeNull();
    expect(screen.queryAllByRole("img")).toEqual([]);
    expect(container).toHaveTextContent("");
  });

  it("takes every colour from the theme", () => {
    const { container } = render(<Plate />);
    const colours = [...container.querySelectorAll("*")].flatMap((one) => ["fill", "stroke", "stop-color"].flatMap((name) => one.getAttribute(name) ?? []));
    expect(colours.length).toBeGreaterThan(20);
    for (const colour of new Set(colours)) {
      if (colour === "none") continue;
      const [, ink, gradient] = /^(?:var\((--plate-[\w-]+)\)|url\(#(.+)\))$/.exec(colour) ?? [];
      if (gradient) expect(container.querySelector(`[id="${gradient}"]`)).not.toBeNull();
      else expect(Object.keys(light)).toContain(ink);
    }
    expect(container.innerHTML).not.toMatch(/#[0-9a-f]{3,8}\b(?!-)|rgba?\(\d/i);
  });

  it("shares no name with another of its kind on the page", () => {
    const { container } = render(<><Plate /><Plate /></>);
    const ids = [...container.querySelectorAll("[id]")].map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

it("gives each colour of its own a value in both themes", () => {
  const own = (value: string) => /rgb\(\d/.test(value);
  expect(Object.keys(light).filter((name) => own(light[name]) && !(name in dark))).toEqual([]);
  expect(Object.keys(dark).filter((name) => !(name in light))).toEqual([]);
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
});

it("moves only for someone who has not asked for stillness", () => {
  const moving = /@media \(prefers-reduced-motion: no-preference\) \{([\s\S]*?)\n\}/.exec(css)![1];
  expect(css.match(/animation:/g)).toHaveLength(moving.match(/animation:/g)!.length);
});
