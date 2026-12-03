import assert from "node:assert/strict";
import { describe, test } from "vitest";

import { parseReviewDiff } from "@web/review-file.js";
import type { ReviewRecord } from "@web/types.js";

import {
  buildSuggestionPatch,
  diffLines,
  formatSuggestion,
  getCommentLines,
  getDiffLines,
  hasSuggestion,
  parseSuggestions,
} from "./suggestions.js";

const PATCH = [
  "diff --git a/src/tax.ts b/src/tax.ts",
  "index 111..222 100644",
  "--- a/src/tax.ts",
  "+++ b/src/tax.ts",
  "@@ -3,4 +3,5 @@ const RATE = 0.2;",
  " export function taxFor(net: number): number {",
  "-  return net * RATE;",
  "+  if (net <= 0) {",
  "+    return 0;",
  "+  }",
  " }",
  "@@ -20,2 +21,2 @@",
  " // end",
  "-old tail",
  "+new tail",
  "diff --git a/src/new.ts b/src/new.ts",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/src/new.ts",
  "@@ -0,0 +1,2 @@",
  "+export const a = 1;",
  "+export const b = 2;",
  "",
].join("\n");

const files = parseReviewDiff(PATCH);
const tax = files[0];

function file(index: 0 | 1): NonNullable<typeof tax> {
  const found = files[index];
  assert.ok(found, `file ${index.toString()} is parsed`);

  return found;
}

describe("the lines of a parsed file", () => {
  test("reads new-side lines, context and added, by their line numbers", () => {
    assert.deepEqual(getDiffLines(file(0), "new", 3), ["export function taxFor(net: number): number {"]);
    assert.deepEqual(getDiffLines(file(0), "new", 4, 6), ["  if (net <= 0) {", "    return 0;", "  }"]);
  });

  test("reads old-side lines for a deletion", () => {
    assert.deepEqual(getDiffLines(file(0), "old", 4), ["  return net * RATE;"]);
    assert.deepEqual(getDiffLines(file(0), "old", 21), ["old tail"]);
  });

  test("reads the second hunk by its own numbers, without line ends", () => {
    assert.deepEqual(getDiffLines(file(0), "new", 22), ["new tail"]);
  });

  test("is undefined for a line the diff does not hold, a range that leaves it, or a side the file lacks", () => {
    assert.equal(getDiffLines(file(0), "new", 1), undefined);
    assert.equal(getDiffLines(file(0), "new", 10), undefined);
    assert.equal(getDiffLines(file(0), "new", 6, 8), undefined);
    assert.equal(getDiffLines(file(0), "new", 0), undefined);
    assert.equal(getDiffLines(file(0), "new", 5, 4), undefined);
    assert.equal(getDiffLines(file(1), "old", 1), undefined);
    assert.deepEqual(getDiffLines(file(1), "new", 1, 2), ["export const a = 1;", "export const b = 2;"]);
  });

  test("a trailing line without a newline is still a line", () => {
    const parsed = parseReviewDiff(
      ["diff --git a/x.txt b/x.txt", "--- a/x.txt", "+++ b/x.txt", "@@ -1 +1 @@", "-a", "+b", "\\ No newline at end of file", ""].join("\n"),
    );
    const only = parsed[0];
    assert.ok(only);
    assert.deepEqual(getDiffLines(only, "new", 1), ["b"]);
  });
});

describe("the suggestion block", () => {
  test("is a suggestion fence around the lines", () => {
    assert.equal(formatSuggestion(["a", "  b"]), "```suggestion\na\n  b\n```");
  });

  test("one empty line is a block with a blank line, and no lines is an empty block", () => {
    assert.equal(formatSuggestion([""]), "```suggestion\n\n```");
    assert.equal(formatSuggestion([]), "```suggestion\n```");
  });

  test("uses a longer fence when the lines hold backticks", () => {
    const block = formatSuggestion(["```ts", "x", "```"]);

    assert.ok(block.startsWith("````suggestion\n"));
    assert.deepEqual(parseSuggestions(block), [{ kind: "suggestion", lines: ["```ts", "x", "```"] }]);
  });

  test("what the button inserts parses back to the same lines", () => {
    const lines = ["  if (net <= 0) {", "", "    return 0;"];

    assert.deepEqual(parseSuggestions(formatSuggestion(lines)), [{ kind: "suggestion", lines }]);
  });
});

describe("parsing a body", () => {
  test("a body without a block is one text segment", () => {
    assert.deepEqual(parseSuggestions("Please guard the zero case."), [
      { kind: "text", text: "Please guard the zero case." },
    ]);
    assert.equal(hasSuggestion("Please guard the zero case."), false);
  });

  test("a blank body has no segments", () => {
    assert.deepEqual(parseSuggestions("  \n\n"), []);
  });

  test("keeps the prose before and after the block, in order", () => {
    const body = ["Guard it:", "", "```suggestion", "  return 0;", "```", "", "Then the rest is fine."].join("\n");

    assert.deepEqual(parseSuggestions(body), [
      { kind: "text", text: "Guard it:" },
      { kind: "suggestion", lines: ["  return 0;"] },
      { kind: "text", text: "Then the rest is fine." },
    ]);
    assert.equal(hasSuggestion(body), true);
  });

  test("finds several blocks, and an empty block means delete", () => {
    const body = ["```suggestion", "a", "```", "and", "```suggestion", "```"].join("\n");

    assert.deepEqual(parseSuggestions(body), [
      { kind: "suggestion", lines: ["a"] },
      { kind: "text", text: "and" },
      { kind: "suggestion", lines: [] },
    ]);
  });

  test("leaves a block that is never closed as text, and an ordinary code fence alone", () => {
    const open = "Try:\n```suggestion\nreturn 0;";
    const code = "See:\n```ts\nreturn 0;\n```";

    assert.deepEqual(parseSuggestions(open), [{ kind: "text", text: open }]);
    assert.deepEqual(parseSuggestions(code), [{ kind: "text", text: code }]);
  });

  test("accepts Windows line ends and a fence with trailing spaces", () => {
    assert.deepEqual(parseSuggestions("```suggestion  \r\nx\r\n```  \r\n"), [{ kind: "suggestion", lines: ["x"] }]);
  });
});

describe("the before and after", () => {
  test("keeps unchanged lines as context between changes", () => {
    assert.deepEqual(diffLines(["a", "b", "c"], ["a", "x", "c"]), [
      { text: "a", type: "keep" },
      { text: "b", type: "remove" },
      { text: "x", type: "add" },
      { text: "c", type: "keep" },
    ]);
  });

  test("handles pure additions and pure deletions", () => {
    assert.deepEqual(diffLines(["a"], ["a", "b"]), [
      { text: "a", type: "keep" },
      { text: "b", type: "add" },
    ]);
    assert.deepEqual(diffLines(["a", "b"], []), [
      { text: "a", type: "remove" },
      { text: "b", type: "remove" },
    ]);
  });

  test("builds a patch the diff library parses, numbered from the first line", () => {
    const patch = buildSuggestionPatch({
      after: ["  return 0;"],
      before: ["  return net * RATE;"],
      fileName: "src/tax.ts",
      startLine: 4,
    });
    const [parsed] = parseReviewDiff(patch, { throwOnError: true });

    assert.ok(parsed);
    assert.equal(parsed.name, "src/tax.ts");
    assert.match(patch, /^@@ -4,1 \+4,1 @@$/m);
    assert.deepEqual(getDiffLines(parsed, "old", 4), ["  return net * RATE;"]);
    assert.deepEqual(getDiffLines(parsed, "new", 4), ["  return 0;"]);
  });

  test("a deleting block is a patch with only removals", () => {
    const patch = buildSuggestionPatch({ after: [], before: ["a", "b"], fileName: "x.txt", startLine: 7 });

    assert.match(patch, /^@@ -7,2 \+7,0 @@$/m);
    assert.match(patch, /^-a$/m);
    assert.doesNotMatch(patch, /^\+[^+]/m);
  });
});

describe("the lines a comment was written on", () => {
  const review: ReviewRecord = {
    id: "r1",
    headSha: "abc",
    fileScope: "branch",
    repos: [],
    status: "awaiting-review",
    createdAt: "2026-11-07T00:00:00.000Z",
    updatedAt: "2026-11-07T00:00:00.000Z",
    comments: [],
    resolutions: [],
    iterations: [
      { id: 1, createdAt: "2026-11-07T00:00:00.000Z", diff: PATCH, diffHash: "one", submittedCommentIds: ["c1"], resolutionIds: [] },
      {
        id: 2,
        createdAt: "2026-11-07T01:00:00.000Z",
        diff: PATCH.replace("  return 0;", "  return -1;"),
        diffHash: "two",
        submittedCommentIds: [],
        resolutionIds: [],
      },
    ],
  };

  test("come from the round the comment was submitted in", () => {
    assert.deepEqual(getCommentLines(review, { id: "c1", filePath: "src/tax.ts", line: 5, side: "new" }), ["    return 0;"]);
  });

  test("come from the newest round for a comment not yet submitted", () => {
    assert.deepEqual(getCommentLines(review, { id: "draft", filePath: "src/tax.ts", line: 5, side: "new" }), ["    return -1;"]);
  });

  test("cover a range, and default to the new side", () => {
    assert.deepEqual(getCommentLines(review, { id: "c1", filePath: "src/new.ts", line: 1, endLine: 2 }), [
      "export const a = 1;",
      "export const b = 2;",
    ]);
  });

  test("are undefined for a general comment, an unknown file or a line outside the diff", () => {
    assert.equal(getCommentLines(review, { id: "g" }), undefined);
    assert.equal(getCommentLines(review, { id: "c1", filePath: "nope.ts", line: 1 }), undefined);
    assert.equal(getCommentLines(review, { id: "c1", filePath: "src/tax.ts", line: 99 }), undefined);
  });
});
