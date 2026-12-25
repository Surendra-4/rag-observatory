import { readFileSync } from "node:fs";
import path from "node:path";
import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { Crest } from "@/components/brand/Logo";

const read = (file: string) => readFileSync(path.resolve(process.cwd(), "src/app", file), "utf8");

it("the browser's icon is the crest of the header, line for line, in the colours of the light theme", () => {
  const light = read("globals.css").match(/:root \{([^}]*)\}/)![1];
  const hex = (name: string) => `#${light.match(new RegExp(`--${name}: (\\d+) (\\d+) (\\d+);`))!.slice(1).map((n) => Number(n).toString(16).padStart(2, "0")).join("")}`;
  const { container } = render(<Crest />);
  const crest = [...container.querySelectorAll("path")].map((line) => [line.getAttribute("d"), hex(line.getAttribute("fill")!.match(/--([\w-]+)/)![1])]);
  const icon = [...read("icon.svg").matchAll(/<path d="([^"]+)" fill="([^"]+)"/g)].map(([, d, fill]) => [d, fill.length === 4 ? fill.replace(/\w/g, "$&$&") : fill.toLowerCase()]);
  expect(crest).toHaveLength(4);
  expect(icon).toEqual(crest);
});
