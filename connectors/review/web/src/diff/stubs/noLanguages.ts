// Stands in for Shiki's `shiki/langs` (see vite.config.ts): the page registers its own languages, so the catalog of
// every bundled grammar stays out of the build. A language that is not registered is shown as plain text.
export const bundledLanguages: Record<string, never> = {};
