export function isCollapsedByDefault(filePath: string): boolean {
  const segments = filePath.split("/");
  const fileName = segments.at(-1) ?? filePath;

  return (
    segments.some((segment) => segment.startsWith(".")) ||
    fileName.endsWith(".lock") ||
    [
      "package.json",
      "package-lock.json",
      "pnpm-lock.yaml",
      "tsconfig.json",
      "tsconfig.tsbuildinfo",
      "yarn.lock",
    ].includes(fileName) ||
    /(^|\.)config\.[cm]?[jt]s$/.test(fileName) ||
    /^(eslint|postcss|prettier|tailwind|vite)\.config\.[cm]?[jt]s$/.test(fileName)
  );
}
