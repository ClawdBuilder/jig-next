// Which language a file is highlighted as. The page registers only these grammars (see highlighting.ts), so the built page
// stays small; any other file is shown as plain text.
export const PLAIN_TEXT = "text";

const BY_EXTENSION: Readonly<Record<string, string>> = {
  bash: "shellscript",
  cjs: "javascript",
  css: "css",
  cts: "typescript",
  go: "go",
  htm: "html",
  html: "html",
  java: "java",
  js: "javascript",
  json: "json",
  jsx: "jsx",
  kt: "kotlin",
  kts: "kotlin",
  markdown: "markdown",
  md: "markdown",
  mjs: "javascript",
  mts: "typescript",
  py: "python",
  rs: "rust",
  scss: "scss",
  sh: "shellscript",
  sql: "sql",
  toml: "toml",
  ts: "typescript",
  tsx: "tsx",
  yaml: "yaml",
  yml: "yaml",
  zsh: "shellscript",
};

/** The registered language for a path, or `text` when the page has no grammar for it. */
export function getReviewLanguage(filePath: string): string {
  const fileName = filePath.split("/").at(-1) ?? filePath;

  if (fileName === "Dockerfile" || fileName.startsWith("Dockerfile.") || fileName.endsWith(".dockerfile")) {
    return "dockerfile";
  }

  const dot = fileName.lastIndexOf(".");

  return dot < 0 ? PLAIN_TEXT : (BY_EXTENSION[fileName.slice(dot + 1).toLowerCase()] ?? PLAIN_TEXT);
}
