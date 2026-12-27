import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

const SRC = path.join(__dirname, "../../src");

/** The files of ours that a file asks for by itself. Types are gone from what a browser gets, and `import()` waits until it is wanted. */
function askedFor(file: string): string[] {
  if (!/\.tsx?$/.test(file)) return [];
  return [...readFileSync(file, "utf8").matchAll(/^(?:import|export)\s+(?!type\b)(?:([^;"']*?)\s*from\s*)?["']([^"']+)["']/gm)].flatMap(([, names, from]) => {
    if (names && /^\{\s*(?:type [^,}]+,?\s*)+\}$/.test(names)) return [];
    const base = from.startsWith("@/") ? path.join(SRC, from.slice(2)) : from.startsWith(".") ? path.resolve(path.dirname(file), from) : null;
    const found = base && ["", ".ts", ".tsx", "/index.ts"].map((end) => base + end).find((name) => existsSync(name) && statSync(name).isFile());
    return found ? [found] : [];
  });
}

it("the frame of every page brings none of what only some pages need", () => {
  const all = new Set([path.join(SRC, "app/layout.tsx")]);
  for (const file of all) askedFor(file).forEach((one) => all.add(one)); // a set goes on with what is added meanwhile
  const names = [...all].map((file) => path.relative(SRC, file));
  expect(names).toContain("components/layout/useCountedPages.ts"); // or this would hold of nothing
  // The words of the glossary and of the indexes, which every first visit fetched and no frame shows, the lab, the course, the example and the posts.
  // `vectors.ts` is a few lines of arithmetic, with which the client reads what the server sends.
  expect(names.filter((name) => /^(?:content|lib\/lab|components\/lab)\/|^lib\/learn\/(?:glossary|indexes|steps|measured)\.ts$/.test(name) && name !== "lib/lab/vectors.ts")).toEqual([]);
});
