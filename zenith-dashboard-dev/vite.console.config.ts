import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

/** The script of the JavaScript console: one classic file, because its page has no origin to load modules from. */
export default defineConfig({
  publicDir: false,
  resolve: { alias: { events: fileURLToPath(new URL("console/events.ts", import.meta.url)) } },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    target: "es2023",
    emptyOutDir: false,
    lib: {
      entry: fileURLToPath(new URL("console/sandbox.ts", import.meta.url)),
      name: "zenithConsole",
      formats: ["iife"],
      fileName: () => "js-console.js",
    },
  },
});
