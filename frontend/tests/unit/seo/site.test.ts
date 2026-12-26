import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { MetadataRoute } from "next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import manifest from "@/app/manifest";

vi.mock("next/font/local", () => ({ default: () => ({ variable: "" }) }));

beforeEach(() => { vi.resetModules(); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("the address of the site", () => {
  const addressWith = async (value: string) => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", value);
    return (await import("@/lib/site")).absolute("/learn");
  };

  it.each([
    ["", "https://ragobservatory.com/learn"],
    ["https://rag.example.org", "https://rag.example.org/learn"],
    [" https://rag.example.org/ ", "https://rag.example.org/learn"],
    ["rag.example.org", "https://rag.example.org/learn"],
    ["https://rag.example.org/ask?from=mail", "https://rag.example.org/learn"],
    ["http://localhost:3000", "http://localhost:3000/learn"],
  ])("is one setting: %o", async (value, address) => { expect(await addressWith(value)).toBe(address); });

  it("is the only one that anything of the site names: the old one stands in the names of the feed alone, which stay for good", () => {
    const src = join(__dirname, "../../../src");
    const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((file) => /\.(tsx?|json|css|mjs|md)$/.test(file) && statSync(join(src, file)).isFile());
    expect(files.length).toBeGreaterThan(300);
    const named = files.flatMap((file) => readFileSync(join(src, file), "utf8").split("\n").filter((line) => line.includes("vercel.app")).map((line) => [file, line.trim()]));
    expect(named).toEqual([["lib/seo/feed.ts", "const idOf = (path: string): string => `tag:rag-observatory.vercel.app,2026-12-24:${path}`;"]]);
  });

  it("is refused when it is none, so that the build stops", async () => {
    await expect(addressWith("https://")).rejects.toThrow(/Invalid URL/);
  });
});

describe("the proof of ownership", () => {
  const proof = async () => (await import("@/app/layout")).metadata.verification;

  it("is in the head once its codes are set", async () => {
    vi.stubEnv("NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION", "of-google");
    vi.stubEnv("NEXT_PUBLIC_BING_SITE_VERIFICATION", "of-bing");
    expect(await proof()).toEqual({ google: "of-google", other: { "msvalidate.01": "of-bing" } });
  });

  it("is not there without them", async () => {
    vi.stubEnv("NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION", "");
    vi.stubEnv("NEXT_PUBLIC_BING_SITE_VERIFICATION", " ");
    const { google, ...others } = (await proof())!;
    expect(google).toBeFalsy();
    expect(others).toEqual({});
  });
});

describe("robots.txt", () => {
  const rulesOn = async (deployment: string) => {
    vi.stubEnv("VERCEL_ENV", deployment);
    const robots = (await import("@/app/robots")).default();
    return { ...robots, rules: robots.rules as Exclude<MetadataRoute.Robots["rules"], unknown[]>[] };
  };

  const WELCOME = [
    "*", "Googlebot", "Bingbot", "Applebot", "OAI-SearchBot", "ChatGPT-User", "Claude-SearchBot", "Claude-User",
    "PerplexityBot", "Perplexity-User", "Amzn-SearchBot", "Amzn-User", "Google-Extended",
  ];
  const TRAINING = ["GPTBot", "ClaudeBot", "Applebot-Extended", "Amazonbot", "CCBot"];

  it("opens every page to everyone and to each search and answer engine by its name, closes the server’s own addresses, and names the sitemap", async () => {
    const { rules, sitemap } = await rulesOn("production");
    expect(sitemap).toBe("https://ragobservatory.com/sitemap.xml");
    const names = rules.map(({ userAgent }) => userAgent);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual([...WELCOME, ...TRAINING]);
    // A crawler reads the group with its own name and no other, so each says all of it.
    for (const rule of rules.filter(({ userAgent }) => WELCOME.includes(userAgent as string))) {
      expect(rule).toEqual({ userAgent: rule.userAgent, allow: "/", disallow: "/api/" });
    }
  });

  it("turns away what collects text for models to learn from, since the license reserves that, and nothing that searches or answers", async () => {
    const { rules } = await rulesOn("production");
    for (const name of TRAINING) expect(rules.find(({ userAgent }) => userAgent === name)).toEqual({ userAgent: name, disallow: "/" });
    // The search and answer crawlers of the same companies stay welcome: a page that is not read cannot be found or cited.
    for (const name of ["Googlebot", "Google-Extended", "Applebot", "OAI-SearchBot", "ChatGPT-User", "Claude-SearchBot", "Claude-User", "Amzn-SearchBot"]) {
      expect(rules.find(({ userAgent }) => userAgent === name), name).toMatchObject({ allow: "/" });
    }
    expect(WELCOME.filter((name) => TRAINING.includes(name))).toEqual([]);
  });

  it("closes a preview build to all of them", async () => {
    expect(await rulesOn("preview")).toEqual({ rules: { userAgent: "*", disallow: "/" } });
  });
});

describe("the icons", () => {
  const file = (name: string) => readFileSync(join(__dirname, "../../../src/app", name));
  const sizeOf = (png: Buffer) => `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`;

  it("that the manifest names are there, in the sizes it says", () => {
    const { icons = [] } = manifest();
    expect(icons.map(({ src, sizes }) => [src, sizes])).toEqual(icons.map(({ src }) => [src, sizeOf(file(src))]));
    expect(icons.map(({ sizes }) => sizes)).toEqual(expect.arrayContaining(["192x192", "512x512"]));
  });

  it("have a favicon.ico in three sizes, for whoever reads no SVG, as Google Search", () => {
    const ico = file("favicon.ico");
    expect(ico.readUInt16LE(2)).toBe(1);
    const at = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => ico.readUInt32LE(6 + 16 * i + 12));
    expect(at.map((from) => sizeOf(ico.subarray(from)))).toEqual(["16x16", "32x32", "48x48"]);
  });
});

it("the manifest has the paper of the light look", async () => {
  const { viewport } = await import("@/app/layout");
  const [{ color }] = viewport.themeColor as { color: string }[];
  expect(manifest()).toMatchObject({ name: "The RAG Observatory", background_color: color, theme_color: color });
});
