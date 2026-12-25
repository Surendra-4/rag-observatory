/** The code as it is written, for tests that hold the words of a page against it. */

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

/** All the code in a folder, from `frontend/`: "src" is the app, "../src" the server. A path with `without` in it is left out. */
export function codeIn(folder: string, without?: string): string {
  const root = path.resolve(__dirname, "../..", folder);
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => /\.(tsx?|py)$/.test(file) && !(without && file.includes(without)));
  return files.map((file) => readFileSync(path.join(root, file), "utf8")).join("\n");
}

/** What these texts put in “…”, each name once: as a rule the name of something to press or to look for. */
export const namedIn = (texts: readonly string[]): string[] => [
  ...new Set(texts.flatMap((text) => Array.from(text.matchAll(/“([^”]+)”/g), ([, name]) => name))),
];

/** Those of the names that nothing in this code is called: no button, label or heading. */
export const calledNowhere = (names: readonly string[], code: string): string[] =>
  names.filter((name) => !new RegExp(`[>"'\`]\\s*${name}\\s*[<"'\`.]`).test(code));
