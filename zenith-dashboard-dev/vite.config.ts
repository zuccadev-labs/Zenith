import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  // The server writes the mount path in <base>: the same build works under any path.
  base: "./",
  plugins: [react()],
  resolve: {
    alias: { "@core": at("../zenith-dashboard-core/src") },
    // The shared package has no node_modules of its own.
    dedupe: ["react", "react-dom", "jotai", "@zuccadev-labs/zuix", "@zuccadev-labs/zuix-zicon"],
  },
  // The policy of the page has no inline style or data: script, so nothing is inlined.
  build: { target: "es2023", assetsInlineLimit: 0, modulePreload: { polyfill: false } },
  server: {
    fs: { allow: [at("."), at("../zenith-dashboard-core")] },
    proxy: { "/api": "http://127.0.0.1:4040" },
  },
  test: {
    environment: "jsdom",
    testTimeout: 20_000,
    include: ["tests/**/*.test.{ts,tsx}", "../zenith-dashboard-core/tests/src/**/*.test.{ts,tsx}"],
  },
});
