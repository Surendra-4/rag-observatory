import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";
import { afterEach, expect, it, vi } from "vitest";
import library from "@/content/example/library.json";
import { versioned } from "@/lib/example/address";

afterEach(() => vi.unstubAllEnvs());
const config = async () => (await vi.importActual<{ default: NextConfig }>("../../next.config")).default;
const KEPT = "public, max-age=31536000, immutable";

it("a browser keeps the example's vectors, by an address that changes with them", async () => {
  const { env, headers } = await config();
  const file = readFileSync(path.join(__dirname, "../../public", library.vectors));
  expect(env?.EXAMPLE_VECTORS).toBe(createHash("sha256").update(file).digest("hex").slice(0, 12));
  vi.stubEnv("EXAMPLE_VECTORS", env!.EXAMPLE_VECTORS);
  expect(versioned(library.vectors)).toBe(`${library.vectors}?v=${env!.EXAMPLE_VECTORS}`);

  const kept = (await headers!()).filter(({ headers: all }) => all.some(({ value }) => value === KEPT));
  // Only with its version: an address that stays the same may not be kept for a year.
  expect(kept).toEqual([{ source: library.vectors, has: [{ type: "query", key: "v" }], headers: [{ key: "Cache-Control", value: KEPT }] }]);
});

it("no cache between the server and a person keeps an answer of the server", () => {
  const host = JSON.parse(readFileSync(path.join(__dirname, "../../../vercel.json"), "utf8")) as { headers: { source: string; headers: { key: string; value: string }[] }[] };
  expect(host.headers).toContainEqual({ source: "/api/(.*)", headers: [{ key: "Cache-Control", value: "private, no-store" }] });
});
