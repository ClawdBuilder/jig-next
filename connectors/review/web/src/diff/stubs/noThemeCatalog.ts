// Stands in for the catalog of every Shiki and Pierre theme in `@pierre/theming/themes` (see vite.config.ts). The page
// registers the two themes it uses (src/diff/highlighting.ts), and the diff library asks for those before the catalog.
export const themes = {
  getTheme: (): undefined => undefined,
};
