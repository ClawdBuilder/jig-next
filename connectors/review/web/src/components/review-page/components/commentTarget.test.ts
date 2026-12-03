import assert from "node:assert/strict";
import { describe, test } from "vitest";

import { parseReviewDiff } from "@web/review-file.js";

import { describeDiffLines, getDefaultSide, resolveCommentTarget } from "./commentTarget.js";

const PATCH = [
  "diff --git a/src/tax.ts b/src/tax.ts",
  "--- a/src/tax.ts",
  "+++ b/src/tax.ts",
  "@@ -3,3 +3,4 @@",
  " export function taxFor(net: number): number {",
  "-  return net * RATE;",
  "+  if (net <= 0) {",
  "+    return 0;",
  " }",
  "@@ -20,2 +21,2 @@",
  " // end",
  "-old tail",
  "+new tail",
  "diff --git a/src/gone.ts b/src/gone.ts",
  "deleted file mode 100644",
  "--- a/src/gone.ts",
  "+++ /dev/null",
  "@@ -1,2 +0,0 @@",
  "-a",
  "-b",
  "",
].join("\n");

const files = parseReviewDiff(PATCH);
const tax = files[0];
const gone = files[1];

function need<T>(value: T | undefined): T {
  assert.ok(value !== undefined);

  return value;
}

describe("picking a place with the keyboard", () => {
  test("a start line alone is a comment on one line, on the side asked for", () => {
    const result = resolveCommentTarget(need(tax), { end: "", side: "new", start: "4" });

    assert.deepEqual(result, {
      ok: true,
      target: { filePath: "src/tax.ts", line: 4, side: "new", threadKey: "new:4" },
    });
  });

  test("a range sits under its last line, like a drag does", () => {
    const result = resolveCommentTarget(need(tax), { end: "6", side: "new", start: "4" });

    assert.deepEqual(result, {
      ok: true,
      target: { endLine: 6, filePath: "src/tax.ts", line: 4, side: "new", threadKey: "new:6" },
    });
  });

  test("an end line equal to the start is still one line", () => {
    const result = resolveCommentTarget(need(tax), { end: "4", side: "new", start: "4" });

    assert.ok(result.ok);
    assert.equal(result.target.endLine, undefined);
    assert.equal(result.target.threadKey, "new:4");
  });

  test("the old side picks deleted lines by their old numbers", () => {
    const result = resolveCommentTarget(need(tax), { end: "", side: "old", start: "4" });

    assert.ok(result.ok);
    assert.equal(result.target.side, "old");
    assert.equal(result.target.threadKey, "old:4");
  });

  test("ignores spaces around the numbers", () => {
    assert.ok(resolveCommentTarget(need(tax), { end: " 6 ", side: "new", start: " 4 " }).ok);
  });
});

describe("what the form refuses", () => {
  test("a start that is not a whole number of 1 or more", () => {
    for (const start of ["", "x", "0", "-3", "2.5", "1e2"]) {
      const result = resolveCommentTarget(need(tax), { end: "", side: "new", start });

      assert.equal(result.ok, false, start);
    }
  });

  test("an end that is not a number, or comes before the start", () => {
    const text = resolveCommentTarget(need(tax), { end: "x", side: "new", start: "4" });
    const before = resolveCommentTarget(need(tax), { end: "3", side: "new", start: "4" });

    assert.equal(text.ok, false);
    assert.equal(before.ok, false);
    assert.match(before.ok ? "" : before.message, /cannot come before/);
  });

  test("a line the diff does not show, naming the lines it does show", () => {
    const result = resolveCommentTarget(need(tax), { end: "", side: "new", start: "10" });

    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.message, /Line 10 is not in the new side/);
    assert.match(result.ok ? "" : result.message, /3–6, 21–22/);
  });

  test("a range whose end is outside the diff", () => {
    const result = resolveCommentTarget(need(tax), { end: "12", side: "new", start: "4" });

    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.message, /Line 12/);
  });

  test("a range longer than the server keeps", () => {
    const result = resolveCommentTarget(need(tax), { end: "900", side: "new", start: "4" });

    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.message, /at most 500 lines/);
  });

  test("a deleted file has no new side", () => {
    const result = resolveCommentTarget(need(gone), { end: "", side: "new", start: "1" });

    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.message, /none/);
  });
});

describe("the form's defaults and hints", () => {
  test("a deleted file starts on the old side, any other on the new side", () => {
    assert.equal(getDefaultSide(need(gone)), "old");
    assert.equal(getDefaultSide(need(tax)), "new");
  });

  test("lists the lines of a side as ranges", () => {
    assert.equal(describeDiffLines(need(tax), "new"), "3–6, 21–22");
    assert.equal(describeDiffLines(need(tax), "old"), "3–5, 20–21");
    assert.equal(describeDiffLines(need(gone), "new"), "none");
  });
});
