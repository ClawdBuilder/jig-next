import type { ReviewRecord } from "@web/types.js";
import { parseReviewDiff, type ReviewFile } from "@web/review-file.js";
import { describe, expect, it } from "vitest";

import { buildReviewThreads, getSelectedLine, getThreadKey } from "./buildReviewThreads.js";

const addedFileDiff = `diff --git a/src/new.ts b/src/new.ts
new file mode 100644
index 0000000..1111111
--- /dev/null
+++ b/src/new.ts
@@ -0,0 +1 @@
+export const value = 1;
`;

// Old lines 1-4 become new lines 1-6: old 2 is deleted, new 2-4 are inserted, the rest is context.
const changedFileDiff = `diff --git a/src/orders.ts b/src/orders.ts
index 1111111..2222222 100644
--- a/src/orders.ts
+++ b/src/orders.ts
@@ -1,4 +1,6 @@
 import { db } from "./db";
-export const total = (order: Order) => order.net;
+export const net = (order: Order) => order.net;
+export const tax = (order: Order) => order.net * 0.2;
+export const total = (order: Order) => net(order) + tax(order);
 export const id = (order: Order) => order.id;
 export const items = (order: Order) => order.items;
`;

describe("getThreadKey", () => {
  it("names a place by its side and line", () => {
    expect(getThreadKey("new", 7)).toBe("new:7");
    expect(getThreadKey("old", 2)).toBe("old:2");
  });
});

describe("getSelectedLine", () => {
  it("maps one picked line to a new-side line comment location", () => {
    expect(getSelectedLine({ end: 1, side: "additions", start: 1 }, "src/new.ts")).toEqual({
      filePath: "src/new.ts",
      line: 1,
      side: "new",
      threadKey: "new:1",
    });
  });

  it("maps a picked deleted line to the old side", () => {
    expect(getSelectedLine({ end: 2, side: "deletions", start: 2 }, "src/orders.ts")).toMatchObject({
      line: 2,
      side: "old",
      threadKey: "old:2",
    });
  });

  it("maps several picked lines to a range under its last line", () => {
    expect(getSelectedLine({ end: 7, side: "additions", start: 5 }, "src/orders.ts")).toEqual({
      endLine: 7,
      filePath: "src/orders.ts",
      line: 5,
      side: "new",
      threadKey: "new:7",
    });
  });

  it("puts the first line first when the lines were picked upwards", () => {
    expect(getSelectedLine({ end: 5, side: "additions", start: 7 }, "src/orders.ts")).toMatchObject({
      endLine: 7,
      line: 5,
    });
  });

  it("takes the side where the pick ended when it crosses both sides of a split view", () => {
    expect(
      getSelectedLine({ end: 4, endSide: "additions", side: "deletions", start: 2 }, "src/orders.ts"),
    ).toMatchObject({ endLine: 4, line: 2, side: "new" });
    expect(
      getSelectedLine({ end: 3, endSide: "deletions", side: "additions", start: 3 }, "src/orders.ts"),
    ).toMatchObject({ line: 3, side: "old" });
  });

  it("keeps a range within what the server keeps", () => {
    expect(getSelectedLine({ end: 2000, side: "additions", start: 1 }, "src/orders.ts")).toMatchObject({
      endLine: 500,
      line: 1,
    });
  });

  it("gives nothing for no pick or a line that cannot hold a comment", () => {
    expect(getSelectedLine(null, "src/orders.ts")).toBeUndefined();
    expect(getSelectedLine({ end: 0, side: "additions", start: 0 }, "src/orders.ts")).toBeUndefined();
  });
});

describe("buildReviewThreads", () => {
  it("adds agent resolution threads to addressed diff locations", () => {
    const file = parseFile(addedFileDiff);
    const threads = buildReviewThreads({
      drafts: [],
      file,
      activeReview: createReview({
        resolutions: [
          {
            id: "resolution-1",
            commentIds: ["general-comment"],
            kind: "fixed",
            summary: "Updated the changed line.",
            addressedLocations: [{ filePath: "src/new.ts", line: 1, side: "new" }],
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      }),
    });

    expect(threads.has(getThreadKey("new", 1))).toBe(true);
  });

  it("keys a line comment by its side and line", () => {
    const file = parseFile(changedFileDiff);
    const threads = buildReviewThreads({
      drafts: [{ id: "d1", body: "Draft", filePath: "src/orders.ts", line: 2, side: "old" }],
      file,
      activeReview: createReview({
        comments: [comment({ id: "c1", line: 2, side: "new" })],
      }),
    });

    expect([...threads.keys()].sort()).toEqual(["new:2", "old:2"]);
    expect(threads.get("old:2")?.current.drafts).toHaveLength(1);
    expect(threads.get("new:2")?.current.comments.map((item) => item.id)).toEqual(["c1"]);
    expect(threads.get("new:2")).toMatchObject({ line: 2, side: "new" });
    expect(threads.get("new:2")?.endLine).toBeUndefined();
  });

  it("puts a range comment's thread under its last line", () => {
    const file = parseFile(changedFileDiff);
    const threads = buildReviewThreads({
      drafts: [{ id: "d1", body: "Draft", endLine: 4, filePath: "src/orders.ts", line: 2, side: "new" }],
      file,
      activeReview: createReview({ comments: [comment({ endLine: 5, id: "c1", line: 3, side: "new" })] }),
    });

    expect([...threads.keys()].sort()).toEqual(["new:4", "new:5"]);
    expect(threads.get("new:4")).toMatchObject({ endLine: 4, line: 2, side: "new" });
    expect(threads.get("new:5")).toMatchObject({ endLine: 5, line: 3, side: "new" });
  });

  it("shares one thread between comments that end on the same line, starting at the earliest line", () => {
    const file = parseFile(changedFileDiff);
    const threads = buildReviewThreads({
      drafts: [],
      file,
      activeReview: createReview({
        comments: [
          comment({ id: "c1", line: 4, side: "new" }),
          comment({ endLine: 4, id: "c2", line: 2, side: "new" }),
        ],
      }),
    });

    expect([...threads.keys()]).toEqual(["new:4"]);
    expect(threads.get("new:4")).toMatchObject({ endLine: 4, line: 2 });
    expect(threads.get("new:4")?.current.comments).toHaveLength(2);
  });

  it("keeps ranges on the old and new side apart", () => {
    const file = parseFile(changedFileDiff);
    const threads = buildReviewThreads({
      drafts: [],
      file,
      activeReview: createReview({
        comments: [
          comment({ endLine: 3, id: "c1", line: 1, side: "old" }),
          comment({ endLine: 3, id: "c2", line: 1, side: "new" }),
        ],
      }),
    });

    expect([...threads.keys()].sort()).toEqual(["new:3", "old:3"]);
  });

  it("sits a range under its first line when its last line is not in the diff", () => {
    const file = parseFile(changedFileDiff);
    const threads = buildReviewThreads({
      drafts: [],
      file,
      activeReview: createReview({ comments: [comment({ endLine: 40, id: "c1", line: 6, side: "new" })] }),
    });

    expect([...threads.keys()]).toEqual(["new:6"]);
    expect(threads.get("new:6")?.endLine).toBeUndefined();
  });

  it("leaves out comments on lines the diff does not show, or on another file", () => {
    const file = parseFile(changedFileDiff);
    const threads = buildReviewThreads({
      drafts: [{ id: "d1", body: "Draft", filePath: "src/other.ts", line: 2, side: "new" }],
      file,
      activeReview: createReview({
        comments: [
          comment({ id: "c1", line: 99, side: "new" }),
          comment({ id: "c2", line: 5, side: "old" }),
        ],
      }),
    });

    expect(threads.size).toBe(0);
  });

  it("collapses a thread with no recent activity and opens one with a draft", () => {
    const file = parseFile(changedFileDiff);
    const threads = buildReviewThreads({
      drafts: [{ id: "d1", body: "Draft", filePath: "src/orders.ts", line: 3, side: "new" }],
      file,
      activeReview: createReview({
        comments: [comment({ id: "c1", line: 2, side: "new" })],
        iterations: [
          {
            id: 1,
            createdAt: "2026-01-01T00:00:00.000Z",
            diff: changedFileDiff,
            diffHash: "h",
            submittedCommentIds: [],
            resolutionIds: [],
          },
          {
            id: 2,
            createdAt: "2026-01-01T00:00:01.000Z",
            diff: changedFileDiff,
            diffHash: "h2",
            submittedCommentIds: ["other"],
            resolutionIds: [],
          },
        ],
      }),
    });

    expect(threads.get("new:2")?.defaultCollapsed).toBe(true);
    expect(threads.get("new:3")?.defaultCollapsed).toBe(false);
  });
});

function parseFile(diff: string): ReviewFile {
  const [file] = parseReviewDiff(diff);

  if (file === undefined) throw new Error("The fixture diff holds one file.");

  return file;
}

function comment(overrides: Partial<ReviewRecord["comments"][number]>): ReviewRecord["comments"][number] {
  return {
    id: "comment",
    body: "Please look",
    filePath: "src/orders.ts",
    status: "submitted",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function createReview(overrides: Partial<ReviewRecord>): ReviewRecord {
  return {
    id: "review-1",
    headSha: "head",
    fileScope: "unstaged",
    repos: [],
    status: "awaiting-review",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    comments: [],
    resolutions: [],
    iterations: [],
    ...overrides,
  };
}
