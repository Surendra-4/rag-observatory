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
  headers: async () => [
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
