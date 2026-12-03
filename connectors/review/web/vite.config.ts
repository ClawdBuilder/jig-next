// Builds the review page (src/) into dist/, which the extension's server serves and which is committed so an install
// needs no build. Rebuild with `npm --prefix connectors/review/web run build` after any change under src/. Also
// configures the page's tests (`npm --prefix connectors/review/web test`): plain functions over diffs and keys, so they
// run in Node.
import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

import { isEqual, makeRecipe, rebuildGrammar } from "./src/diff/grammars/derive.ts";

const source = (path: string): string => fileURLToPath(new URL(`./src/${path}`, import.meta.url));

// The page rebuilds Shiki's JavaScript, JSX and TypeScript grammars from its TSX grammar (src/diff/grammars/), so dist/
// holds one copy of it where it held four. Each grammar's recipe is worked out here from the installed grammars, and the
// build stops if the rebuilt grammar is not equal to Shiki's. The HTML grammar imports the JavaScript grammar's file to
// embed it, and is given the rebuilt one instead.
const RECIPE = "virtual:review-grammar-recipe/";
const REBUILT_FROM_TSX = {
  javascript: { suffix: ".js", load: () => import("@shikijs/langs/javascript") },
  jsx: { suffix: ".js.jsx", load: () => import("@shikijs/langs/jsx") },
  typescript: { suffix: ".ts", load: () => import("@shikijs/langs/typescript") },
} as const;

function grammarsFromTsx(): Plugin {
  return {
    name: "review-grammars-from-tsx",
    enforce: "pre",
    resolveId(id, importer) {
      if (id.startsWith(RECIPE)) {
        return `\0${id}`;
      }

      if (id === "./javascript.mjs" && importer !== undefined && /@shikijs[\\/]langs[\\/]/.test(importer)) {
        return source("diff/grammars/javascript.ts");
      }

      return undefined;
    },
    async load(id) {
      if (!id.startsWith(`\0${RECIPE}`)) {
        return undefined;
      }

      const name = id.slice(RECIPE.length + 1);
      const target = Object.hasOwn(REBUILT_FROM_TSX, name) ? REBUILT_FROM_TSX[name as keyof typeof REBUILT_FROM_TSX] : undefined;
      const tsx = (await import("@shikijs/langs/tsx")).default.find((grammar) => grammar.name === "tsx");
      const grammar = (await target?.load())?.default.find((entry) => entry.name === name);

      if (target === undefined || tsx === undefined || grammar === undefined) {
        throw new Error(`No ${name} grammar to rebuild from Shiki's TSX grammar`);
      }

      const recipe = makeRecipe(tsx, grammar, ".tsx", target.suffix);

      if (!isEqual(rebuildGrammar(tsx, recipe), grammar)) {
        throw new Error(`The ${name} grammar rebuilt from TSX is not Shiki's: see src/diff/grammars/derive.ts`);
      }

      return `export default ${JSON.stringify(recipe)};`;
    },
  };
}

// The page's policy allows no WebAssembly, worker, blob: or data: URL, and the diff library would otherwise bundle every
// Shiki language and theme, a WebAssembly highlighter and a WebAssembly diff. These imports are swapped for empty stand-ins
// (src/diff/stubs/): the page registers its own languages and themes (src/diff/highlighting.ts) and uses the JavaScript
// highlighter and jsdiff, so nothing replaced here is ever called.
const withoutUnusedBackends = [
  { find: /^shiki\/langs$/, replacement: source("diff/stubs/noLanguages.ts") },
  { find: /^shiki\/wasm$/, replacement: source("diff/stubs/noWasm.ts") },
  { find: /^shiki\/engine\/oniguruma$/, replacement: source("diff/stubs/noWasm.ts") },
  { find: /^@pierre\/highlights(?:\/.*)?$/, replacement: source("diff/stubs/noHighlights.ts") },
  { find: /^@pierre\/patches$/, replacement: source("diff/stubs/noPatches.ts") },
  { find: /^@pierre\/theming\/themes$/, replacement: source("diff/stubs/noThemeCatalog.ts") },
];

export default defineConfig({
  plugins: [grammarsFromTsx(), react(), tailwindcss()],
  resolve: {
    alias: [{ find: "@web", replacement: source("") }, ...withoutUnusedBackends],
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // Nothing is inlined as a data: URL, which the page's Content-Security-Policy does not allow.
    assetsInlineLimit: 0,
    // dist/ is committed. The libraries go in a chunk of their own, so a change to the page's own code rewrites a small
    // chunk instead of the libraries with it. Grammars and themes stay out of it: each is its own chunk, loaded when a file
    // needs it.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: "vendor", test: (id: string) => /node_modules/.test(id) && !/@shikijs[\\/]langs|@pierre[\\/]theme[\\/]/.test(id) }],
        },
      },
    },
    // The library chunk is about 750 kB, served from this machine.
    chunkSizeWarningLimit: 800,
  },
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});
