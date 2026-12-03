// Builds the workbench page (src/) into dist/, which the jig-ui server serves and which is committed so an install
// needs no build. Rebuild with `npm --prefix packages/ui/web run build` after any change under src/. Also configures the
// page's tests (`npm --prefix packages/ui/web test`): plain functions and server-side rendering, so they run in Node.
import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@web": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // No source maps: the bundle is committed, and the sources are beside it.
    sourcemap: false,
    // Nothing inlined as a data: address: the page's Content-Security-Policy allows files from the server only, so an
    // inlined font (a small subset of one) would be refused.
    assetsInlineLimit: 0,
  },
  test: {
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    environment: "node",
  },
});
