import type { NextConfig } from "next";
import { getRedirectUrl, unstable_getResponseFromNextConfig as answerTo } from "next/experimental/testing/server";
import { describe, expect, it, vi } from "vitest";

// Addresses this site has had. Each has to lead on, in one step, with whatever came after the "?".

const SITE = "https://app.example";

async function leadsTo(address: string) {
  const { default: nextConfig } = await vi.importActual<{ default: NextConfig }>("../../next.config.mjs");
  const response = await answerTo({ url: SITE + address, nextConfig });
  return { status: response.status, to: getRedirectUrl(response)?.replace(SITE, "") ?? null };
}

describe("addresses from before", () => {
  it.each([
    ["/library", "/files"],
    ["/ingest", "/files"],
    ["/documents", "/files"],
    ["/search", "/ask?mode=passages"],
    ["/activity", "/dashboard"],
    ["/traces", "/dashboard?tab=traces"],
  ])("%s leads to %s for good", async (old, now) => {
    expect(await leadsTo(old)).toEqual({ status: 308, to: now });
  });

  it.each([
    ["/library?view=details&type=pdf", "/files?view=details&type=pdf"],
    ["/ingest?from=mail", "/files?from=mail"],
    ["/search?k=5", "/ask?k=5&mode=passages"],
  ])("%s keeps its query: %s", async (old, now) => {
    const { to } = await leadsTo(old);
    const [path, query] = (to ?? "").split("?");
    const [wantedPath, wantedQuery] = now.split("?");
    expect(path).toBe(wantedPath);
    expect(Object.fromEntries(new URLSearchParams(query))).toEqual(Object.fromEntries(new URLSearchParams(wantedQuery)));
  });
});

describe("the addresses of today", () => {
  it.each([
    "/", "/files", "/files/doc_0123456789abcdef", "/ask", "/ask?mode=passages", "/indexes", "/learn", "/findings", "/findings/chunk-size", "/dashboard?tab=traces",
    "/settings", "/account", "/about", "/privacy", "/login?next=%2Ffiles", "/signup", "/reset", "/auth/callback",
  ])("%s stays where it is", async (address) => {
    expect(await leadsTo(address)).toEqual({ status: 200, to: null });
  });
});
