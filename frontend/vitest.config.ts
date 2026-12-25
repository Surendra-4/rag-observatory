import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    globals: true,
    environment: "happy-dom",
    setupFiles: ["./tests/setup/vitest.setup.ts"],
    css: false,
    include: ["tests/**/*.test.{ts,tsx}"],
    // Some tests build real indexes or draw a real map. On a busy machine that passes the default of five seconds.
    testTimeout: 60_000,
  },
});
