import type { NextConfig } from "next";
import { serverAsBuilt } from "./src/lib/serverAsBuilt";

/** The pages that have a Markdown copy, and where it is (`src/lib/seo/markdown.ts`). A slug has no dot, so `/findings/feed.xml` is none. */
const COPIES = [
  { page: "/", copy: "/index.md" },
  { page: "/learn", copy: "/learn.md" },
  { page: "/learn/:slug([a-z0-9-]+)", copy: "/learn/:slug/markdown" },
  { page: "/findings/:slug([a-z0-9-]+)", copy: "/findings/:slug/markdown" },
];
/** An `Accept` header that names Markdown and does not refuse it with "q=0". No browser names it, and "anything" is not enough. */
const MARKDOWN_WANTED = "(?:.*,)?\\s*text/markdown(?!\\s*;\\s*q=0(?:\\.0*)?\\s*(?:,|$)).*";
/**
 * Tells every cache that these addresses have two answers. The first four are what Next.js itself says of a page. `next start`
 * writes those over this on a page, but never on a copy, so no cache can take a copy for the page.
 */
const VARY = "rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch, Accept";

/** Whether the server has pipelines, where the build knows it. Where it does not, the browser finds out (`src/lib/serverSays.ts`). */
const pipelines = serverAsBuilt()?.hasPipelines;
/** The pages that are there only with pipelines (`OnlyWithPipelines`). On a server without them these addresses answer as every other without a page. */
const NO_PAGES = pipelines === false ? ["/build", "/evaluate", "/p"] : [];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Then the two rooms stand in the menu from the first paint, and do not push the others aside when the server has answered.
  env: pipelines ? { PIPELINES_AS_BUILT: "yes" } : {},
  // Allow the frontend to be served either by `next start` or exported as
  // static assets (for desktop packaging via Tauri/Electron).
  // Set OUTPUT=export at build time to switch.
  output: process.env.OUTPUT === "export" ? "export" : undefined,
  // No image optimization domains — local-first, no remote images.
  images: {
    unoptimized: true,
  },
  // Addresses pages used to have. Each goes straight to today's, in one step.
  redirects: async () => [
    { source: "/library", destination: "/files", permanent: true },
    { source: "/search", destination: "/ask?mode=passages", permanent: true },
    { source: "/ingest", destination: "/files", permanent: true },
    { source: "/documents", destination: "/files", permanent: true },
    { source: "/activity", destination: "/dashboard", permanent: true },
    { source: "/traces", destination: "/dashboard?tab=traces", permanent: true },
  ],
  rewrites: async () => ({
    beforeFiles: [
      ...NO_PAGES.map((page) => ({ source: page, destination: "/no-page-here" })),
      // The same address gives its Markdown copy to a program that asks for one, before the page itself is looked up.
      ...COPIES.map(({ page, copy }) => ({ source: page, destination: copy, has: [{ type: "header" as const, key: "accept", value: MARKDOWN_WANTED }] })),
    ],
    // The copy of a post or a chapter has an address of its own as well: that of its page, with ".md" at its end.
    afterFiles: ["/findings", "/learn"].map((under) => ({ source: `${under}/:slug.md`, destination: `${under}/:slug/markdown` })),
  }),
  headers: async () => [
    ...COPIES.map(({ page }) => ({ source: page, headers: [{ key: "Vary", value: VARY }] })),
    {
      source: "/(.*)",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "X-Frame-Options", value: "DENY" },
      ],
    },
  ],
};

export default nextConfig;
