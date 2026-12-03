// Stands in for Shiki's WebAssembly engine and binary (see vite.config.ts). The page highlights with the JavaScript regex
// engine, and its Content-Security-Policy allows no WebAssembly.
export function createOnigurumaEngine(): never {
  throw new Error("The review page does not use WebAssembly.");
}

export default undefined;
