import { getReviewFilePath, parseReviewDiff } from "@web/review-file.js";
import { describe, expect, it } from "vitest";

import { isCollapsedByDefault } from "./diffFileHelpers.js";

const addedFileDiff = `diff --git a/src/new.ts b/src/new.ts
new file mode 100644
index 0000000..1111111
--- /dev/null
+++ b/src/new.ts
@@ -0,0 +1 @@
+export const value = 1;
`;

const deletedFileDiff = `diff --git a/src/gone.ts b/src/gone.ts
deleted file mode 100644
index 1111111..0000000
--- a/src/gone.ts
+++ /dev/null
@@ -1 +0,0 @@
-export const value = 1;
`;

describe("diffFileHelpers", () => {
  it("uses the non-dev-null path for added files", () => {
    const [file] = parseReviewDiff(addedFileDiff);

    if (file === undefined) throw new Error("The fixture diff holds one file.");
    expect(getReviewFilePath(file)).toBe("src/new.ts");
  });

  it("uses the old path for deleted files", () => {
    const [file] = parseReviewDiff(deletedFileDiff);

    if (file === undefined) throw new Error("The fixture diff holds one file.");
    expect(getReviewFilePath(file)).toBe("src/gone.ts");
  });

  it("marks each file with a language the page can highlight, or plain text", () => {
    const languages = parseReviewDiff(`${addedFileDiff}${deletedFileDiff.replaceAll("gone.ts", "gone.vue")}`).map(
      (file) => file.lang,
    );

    expect(languages).toEqual(["typescript", "text"]);
  });

  it("collapses lockfiles and tool configuration, not source", () => {
    expect(isCollapsedByDefault("package-lock.json")).toBe(true);
    expect(isCollapsedByDefault(".github/workflows/ci.yml")).toBe(true);
    expect(isCollapsedByDefault("vite.config.ts")).toBe(true);
    expect(isCollapsedByDefault("src/orders.ts")).toBe(false);
  });
});
