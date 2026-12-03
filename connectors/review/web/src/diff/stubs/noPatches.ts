// Stands in for `@pierre/patches`, a WebAssembly diff the page never selects: the diff options ask for jsdiff
// (see vite.config.ts and src/diff/ReviewFileDiff.tsx).
const unavailable = (): never => {
  throw new Error("The review page does not use the WebAssembly diff.");
};

export const createTwoFilesPatch = unavailable;
export const diffChars = unavailable;
export const diffWordsWithSpace = unavailable;
