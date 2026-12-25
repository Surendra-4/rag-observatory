import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { codeIn } from "../../setup/appCode";

/** The stylesheet as it is written. The tests of the parts run without it. */
const css = readFileSync(path.resolve(process.cwd(), "src/app/globals.css"), "utf8");
const rule = (selector: string) => css.slice(css.indexOf(`${selector} {`)).match(/\{([^}]*)\}/)?.[1] ?? "";

describe("the browser's own parts", () => {
  it("empties a search field with a cross of ours, in a colour of the theme, instead of the browser's blue one", () => {
    const cross = rule('input[type="search"]::-webkit-search-cancel-button');
    expect(cross).toMatch(/appearance: none/);
    expect(cross).toMatch(/mask: url\("data:image\/svg\+xml/);
    expect(cross).toMatch(/background: rgb\(var\(--fg-muted\)\)/);
    expect(cross).toMatch(/cursor: pointer/);
  });
});

/** How much of the light that falls on it a colour gives back, and how far apart two of them are (WCAG). */
const light = (rgb: string) => {
  const [r, g, b] = rgb.split(" ").map((n) => Number(n) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (one: string, other: string) => {
  const [dark, bright] = [light(one), light(other)].sort((a, b) => a - b);
  return (bright + 0.05) / (dark + 0.05);
};

describe.each([[":root", "214 60 22", "255 252 247"], [".dark", "255 122 82", "22 16 32"]])("the colours of the press (%s)", (theme, coral, paper) => {
  const of = (name: string) => rule(theme).match(new RegExp(`--${name}: (\\d+ \\d+ \\d+);`))?.[1] ?? "";

  it("are coral on its paper", () => {
    expect([of("accent"), of("bg")]).toEqual([coral, paper]);
  });

  it.each([
    ["fg", "bg"], ["fg", "surface-raised"], ["fg-muted", "bg"], ["fg-muted", "surface-raised"], ["fg-muted", "sunken"], ["accent", "bg"], ["accent-fg", "accent"], ["accent-fg", "accent-strong"],
    ["accent-text", "bg"], ["accent-text", "surface-raised"], ["accent-text", "accent-soft"], ["marker-fg", "marker"], ["selection-fg", "selection"], ["danger", "bg"], ["success", "bg"], ["warning", "bg"],
  ])("can be read: %s on %s", (text, ground) => {
    expect(contrast(of(text), of(ground))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(["bg", "surface", "surface-raised", "sunken", "accent-soft"])("have a focus ring that is seen on %s", (ground) => {
    expect(rule(":focus-visible")).toMatch(/outline: 2px solid rgb\(var\(--accent\)\); outline-offset: 2px/);
    expect(contrast(of("accent"), of(ground))).toBeGreaterThanOrEqual(3);
  });

  it("tell what is selected from what is cited", () => {
    expect(rule("::selection")).toMatch(/background: rgb\(var\(--selection\)\)/);
    expect(of("selection")).toMatch(/^\d+ \d+ \d+$/);
    expect(of("selection")).not.toBe(of("marker"));
  });
});

it("never sets a focus ring in another colour than coral", () => {
  expect(codeIn("src").match(/focus(?:-visible|-within)?:(?:(?:after|before):)?(?:outline|ring|border)-(?:fg|ink|border|black|white|current)[\w-]*/g)).toBeNull();
});

it("has one measure and one leading for text to read", () => {
  expect(rule(".reading")).toMatch(/max-width: var\(--measure\); font-size: 1\.0625rem; line-height: 1\.7;/);
  for (const folder of ["src/components/findings", "src/components/learn"]) {
    const code = codeIn(folder);
    expect(code).toMatch(/"reading\b/);
    expect(code.match(/(?<!min-width: ?)\b3[46]rem\b(?!\))|leading-\[1\.(?:65|7)\]/g), folder).toBeNull();
  }
  // Privacy too, whose tables are wider than its text: what is read has the measure, not the page.
  const privacy = codeIn("src/components/privacy");
  expect(privacy).toMatch(/text-\[1\.0625rem\] leading-\[1\.7\] \[&_:is\(p,ul\)\]:max-w-\[var\(--measure\)\]/);
  expect(privacy).not.toMatch(/36\.5rem|leading-\[1\.65\]/);
});

it("never has the browser make up a bold Castoro, which has one weight", () => {
  expect(rule("  body")).toMatch(/font-synthesis: none/);
  expect(rule("  h1, h2")).toMatch(/font-display font-normal/);
});
