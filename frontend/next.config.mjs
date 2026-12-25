/** The pages that have a Markdown copy, and where it is (`src/lib/seo/markdown.ts`). A slug has no dot, so `/findings/feed.xml` is none. */
const COPIES = [
  { page: "/", copy: "/index.md" },
  { page: "/learn", copy: "/learn.md" },
  { page: "/findings/:slug([a-z0-9-]+)", copy: "/findings/:slug/markdown" },
];
/** An `Accept` header that names Markdown and does not refuse it with "q=0". No browser names it, and "anything" is not enough. */
const MARKDOWN_WANTED = "(?:.*,)?\\s*text/markdown(?!\\s*;\\s*q=0(?:\\.0*)?\\s*(?:,|$)).*";
/**
 * Tells every cache that these addresses have two answers. The first four are what Next.js itself says of a page. `next start`
 * writes those over this on a page, but never on a copy, so no cache can take a copy for the page.
 */
const VARY = "rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch, Accept";

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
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
    // The same address gives its Markdown copy to a program that asks for one, before the page itself is looked up.
    beforeFiles: COPIES.map(({ page, copy }) => ({ source: page, destination: copy, has: [{ type: "header", key: "accept", value: MARKDOWN_WANTED }] })),
    // The copy of a post has an address of its own as well: the post's, with ".md" at its end.
    afterFiles: [{ source: "/findings/:slug.md", destination: "/findings/:slug/markdown" }],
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
