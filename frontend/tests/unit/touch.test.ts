import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// iOS zooms the page into a field, or a list to choose from, whose letters are under 16px, and leaves it zoomed.
const SOURCE = path.resolve(__dirname, "../../src");
const SMALL = /(?<![\w:-])text-(?:xs|sm|\[(?:0\.\d+rem|1[0-5](?:\.\d+)?px)\])(?![\w-])/;

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
  .flatMap((entry) => (entry.isDirectory() ? files(path.join(dir, entry.name)) : entry.name.endsWith(".tsx") ? [path.join(dir, entry.name)] : []));

/** The opening tag that starts at `from`, braces and all. */
function tag(source: string, from: number): string {
  let depth = 0;
  for (let i = from; i < source.length; i++) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") depth -= 1;
    else if (source[i] === ">" && !depth) return source.slice(from, i + 1);
  }
  return source.slice(from);
}

const fields = files(SOURCE).flatMap((file) => {
  const source = readFileSync(file, "utf8");
  return [...source.matchAll(/<(input|textarea|select|Input|Textarea|Select)\b/g)].map((m) => ({ file: path.relative(SOURCE, file), name: m[1], tag: tag(source, m.index) }));
});

const css = () => readFileSync(path.join(SOURCE, "app/globals.css"), "utf8");

describe("letters in a field, for a finger", () => {
  it("are 16px where a field of the site's own kind has small ones for a mouse", () => {
    expect(css()).toContain("@media (pointer: coarse) { .field.text-sm { font-size: 1rem; } }");
  });

  it("are small in no field that this rule does not reach", () => {
    const small = fields.filter((one) => SMALL.test(one.tag) && !(["Input", "Textarea", "Select"].includes(one.name) && /(?<![\w:-])text-sm(?![\w-])/.test(one.tag)));
    expect(fields.length).toBeGreaterThan(10);
    expect(small.map(({ file, name }) => `${file}: <${name}>`)).toEqual([]);
  });
});

describe("the page behind a panel", () => {
  it("stays where it is on a phone, and on a tablet under a finger", () => {
    expect(css()).toContain("@media (max-width: 39.9375rem), (pointer: coarse) {\n  html:has(dialog[open]) { overflow: hidden; }\n}");
  });
});
