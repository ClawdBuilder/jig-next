// The diff the page shows before Save: of the text of the person's own file, as a hand would read it.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { unifiedDiff } from "../src/ui-connection-diff.ts";

const numbered = (count: number, change: Record<number, string> = {}): string =>
    `${Array.from({ length: count }, (_, i) => change[i + 1] ?? `line ${i + 1}`).join("\n")}\n`;

describe("a unified diff", () => {
    test("is empty when the texts hold the same lines", () => {
        assert.equal(unifiedDiff("a\nb\n", "a\nb\n", "x", "y"), "");
        assert.equal(unifiedDiff("a\r\nb\r\n", "a\nb\n", "x", "y"), "", "a line ending is not a line's text");
    });

    test("shows a changed line with its context and the line numbers of both sides", () => {
        const diff = unifiedDiff(numbered(12), numbered(12, { 6: "line six, changed" }), "jig.json", "jig.json");
        assert.equal(
            diff,
            "--- jig.json\n+++ jig.json\n@@ -3,7 +3,7 @@\n line 3\n line 4\n line 5\n-line 6\n+line six, changed\n line 7\n line 8\n line 9\n",
        );
    });

    test("shows additions and removals, and joins changes that are close together into one hunk", () => {
        const diff = unifiedDiff(numbered(10), numbered(10, { 3: "three", 7: "seven" }), "a", "b");
        assert.equal(diff.match(/^@@/gm)?.length, 1);
        assert.match(diff, /-line 3\n\+three/);
        assert.match(diff, /-line 7\n\+seven/);
    });

    test("splits changes that are far apart into hunks", () => {
        const diff = unifiedDiff(numbered(30), numbered(30, { 2: "two", 28: "twenty-eight" }), "a", "b");
        assert.equal(diff.match(/^@@/gm)?.length, 2);
    });

    test("adds lines at the end and takes them from the start", () => {
        assert.equal(unifiedDiff("a\n", "a\nb\n", "x", "y"), "--- x\n+++ y\n@@ -1,1 +1,2 @@\n a\n+b\n");
        assert.equal(unifiedDiff("a\nb\n", "b\n", "x", "y"), "--- x\n+++ y\n@@ -1,2 +1,1 @@\n-a\n b\n");
    });

    test("of a file that was not there is every line added", () => {
        assert.equal(
            unifiedDiff(undefined, "{}\n", "x", "jig.json"),
            "--- /dev/null\n+++ jig.json\n@@ -0,0 +1,1 @@\n+{}\n",
        );
    });

    test("of two long texts that differ everywhere is still one hunk, not a search that never ends", () => {
        const before = Array.from({ length: 3000 }, (_, i) => `a${i}`).join("\n");
        const after = Array.from({ length: 3000 }, (_, i) => `b${i}`).join("\n");
        const diff = unifiedDiff(before, after, "x", "y");
        assert.equal(diff.match(/^@@/gm)?.length, 1);
        assert.equal(diff.split("\n").filter((line) => line.startsWith("-a")).length, 3000);
    });
});
