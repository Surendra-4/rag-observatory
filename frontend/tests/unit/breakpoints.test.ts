import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import config from "../../tailwind.config";

const SRC = path.join(__dirname, "../../src");
const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((file) => /\.(tsx?|css)$/.test(file));

/**
 * The layout is measured in letters, so the widths at which it changes are too. In pixels, somebody who has set larger letters
 * in the browser would get the layout of a wide window with everything in it too large: the header ran 400 px past the edge.
 */
describe("the widths at which the layout changes", () => {
  it("are in rem everywhere, in the classes, the stylesheets and the scripts", () => {
    expect(files.length).toBeGreaterThan(300);
    const inPixels = files.flatMap((file) => [...readFileSync(path.join(SRC, file), "utf8").matchAll(/\b(?:min|max)-\[[\d.]+px\]:|\((?:min|max)-width: ?[\d.]+px\)/g)].map(([found]) => `${file}: ${found}`));
    expect(inPixels).toEqual([]);
  });

  it("are Tailwind's own, which has to have them in the same measure", () => {
    expect(config.theme?.screens).toEqual({ sm: "40rem", md: "48rem", lg: "64rem", xl: "80rem", "2xl": "96rem" });
  });
});
