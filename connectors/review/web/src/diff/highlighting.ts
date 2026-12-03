// Registers the grammars and themes the diff library may load. Shiki's JavaScript regex engine runs them in the page: no
// WebAssembly, worker, blob: or data: URL. Each grammar is its own lazy chunk of the build, loaded when a file needs it.
// JavaScript, JSX and TypeScript are rebuilt from the TSX grammar, which they would otherwise copy (grammars/derive.ts).
import { registerCustomLanguage, registerCustomTheme } from "@pierre/diffs";

import { recolorTheme } from "./syntaxColors.js";

type LanguageLoader = Parameters<typeof registerCustomLanguage>[1];
type ThemeLoader = () => Promise<unknown>;

const LANGUAGES: Readonly<Record<string, LanguageLoader>> = {
  css: () => import("@shikijs/langs/css"),
  dockerfile: () => import("@shikijs/langs/dockerfile"),
  go: () => import("@shikijs/langs/go"),
  html: () => import("@shikijs/langs/html"),
  java: () => import("@shikijs/langs/java"),
  javascript: () => import("./grammars/javascript.js"),
  json: () => import("@shikijs/langs/json"),
  jsx: () => import("./grammars/jsx.js"),
  kotlin: () => import("@shikijs/langs/kotlin"),
  markdown: () => import("@shikijs/langs/markdown"),
  python: () => import("@shikijs/langs/python"),
  rust: () => import("@shikijs/langs/rust"),
  scss: () => import("@shikijs/langs/scss"),
  shellscript: () => import("@shikijs/langs/shellscript"),
  sql: () => import("@shikijs/langs/sql"),
  toml: () => import("@shikijs/langs/toml"),
  tsx: () => import("@shikijs/langs/tsx"),
  typescript: () => import("./grammars/typescript.js"),
  yaml: () => import("@shikijs/langs/yaml"),
};

// Pierre's themes with their colours moved until the code is readable on the page's surfaces (see syntaxColors.ts).
const THEMES: Readonly<Record<string, ThemeLoader>> = {
  "jig-dark": async () => recolorTheme((await import("@pierre/theme/pierre-dark")).default, "dark", "jig-dark"),
  "jig-light": async () => recolorTheme((await import("@pierre/theme/pierre-light")).default, "light", "jig-light"),
};

export const REVIEW_THEMES = { dark: "jig-dark", light: "jig-light" } as const;

let isRegistered = false;

/** Makes the page's grammars and themes known to the diff library. Safe to call again. */
export function registerReviewHighlighting(): void {
  if (isRegistered) {
    return;
  }

  isRegistered = true;

  for (const [name, loader] of Object.entries(LANGUAGES)) {
    registerCustomLanguage(name, loader);
  }

  for (const [name, loader] of Object.entries(THEMES)) {
    // The theme package types its themes as read-only objects; the library's loader type wants the same data as mutable.
    registerCustomTheme(name, loader as never);
  }
}
