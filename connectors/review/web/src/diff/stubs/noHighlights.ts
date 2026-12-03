// Stands in for `@pierre/highlights`, a WebAssembly highlighter the page never selects (see vite.config.ts).
const unavailable = (): never => {
  throw new Error("The review page does not use the Highlights highlighter.");
};

export const codeToTokens = unavailable;
export const isSupportedLanguage = unavailable;
export const registerLanguages = unavailable;
export const LiveTokenizer = unavailable;
export const themes: Record<string, never> = {};
