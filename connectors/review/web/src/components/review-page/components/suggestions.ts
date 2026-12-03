// Suggest a change: a comment body may hold a fenced `suggestion` block, the lines the reviewer would put in place of the
// lines the comment is on. The agent gets the body text as written; the page only draws the block as a small before/after
// diff. Everything here is pure: it reads a parsed diff and strings.
import { getReviewFilePath, parseReviewDiff, type ReviewFile } from "@web/review-file.js";
import type { DraftComment, ReviewComment, ReviewRecord } from "@web/types.js";

/** A comment body, cut into the prose around its suggestion blocks and the blocks themselves, in order. */
export type BodySegment =
  | { kind: "text"; text: string }
  | { kind: "suggestion"; lines: string[] };

/** One line of the before/after comparison of a suggestion. */
export type LineChange = { text: string; type: "add" | "keep" | "remove" };

const OPENING_FENCE = /^ {0,3}(`{3,})[ \t]*suggestion[ \t]*$/;
const CLOSING_FENCE = /^ {0,3}(`{3,})[ \t]*$/;
/** Comparing more line pairs than this skips the minimal diff: the block then shows every line removed and added. */
const MAX_COMPARED_PAIRS = 250_000;

/**
 * The text of lines of one side of a diff, without their line ends, or `undefined` when any of them is not a line the diff
 * holds (a line between two hunks, past the end, or on a side the file does not have).
 *
 * @param file A file parsed from a unified diff.
 * @param side `old` for the deleted side, `new` for the added side.
 * @param start The first line, counted on that side.
 * @param end The last line; the first line alone when absent.
 */
export function getDiffLines(
  file: ReviewFile,
  side: "new" | "old",
  start: number,
  end: number = start,
): string[] | undefined {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
    return undefined;
  }

  const lines: string[] = [];

  for (let line = start; line <= end; line += 1) {
    const text = getDiffLine(file, side, line);

    if (text === undefined) {
      return undefined;
    }

    lines.push(text);
  }

  return lines;
}

function getDiffLine(file: ReviewFile, side: "new" | "old", line: number): string | undefined {
  const source = side === "old" ? file.deletionLines : file.additionLines;

  for (const hunk of file.hunks) {
    const first = side === "old" ? hunk.deletionStart : hunk.additionStart;
    const count = side === "old" ? hunk.deletionCount : hunk.additionCount;
    const index = side === "old" ? hunk.deletionLineIndex : hunk.additionLineIndex;

    if (line >= first && line < first + count) {
      const text = source[index + (line - first)];

      return text === undefined ? undefined : text.replace(/\r?\n$/, "");
    }
  }

  return undefined;
}

/**
 * The fenced block a "Suggest change" button inserts. The fence is longer than any run of backticks in the lines, so a
 * Markdown file's own fences cannot end the block early. No lines make an empty block, which suggests deleting them.
 */
export function formatSuggestion(lines: readonly string[]): string {
  const longestRun = Math.max(0, ...lines.flatMap((line) => (line.match(/`+/g) ?? []).map((run) => run.length)));
  const fence = "`".repeat(Math.max(3, longestRun + 1));

  return lines.length === 0
    ? `${fence}suggestion\n${fence}`
    : `${fence}suggestion\n${lines.join("\n")}\n${fence}`;
}

/**
 * Cuts a comment body at its suggestion blocks. A block that is never closed is left in the text as written. Body text
 * that is only blank lines is dropped, and a body without a block is one text segment (or none, when it is blank).
 */
export function parseSuggestions(body: string): BodySegment[] {
  const lines = body.split(/\r?\n/);
  const segments: BodySegment[] = [];
  let text: string[] = [];
  let index = 0;

  const flush = (): void => {
    const joined = text.join("\n");

    if (joined.trim().length > 0) {
      segments.push({ kind: "text", text: joined.replace(/^\n+|\n+$/g, "") });
    }

    text = [];
  };

  while (index < lines.length) {
    const line = lines[index] ?? "";
    const opening = OPENING_FENCE.exec(line);
    const close = opening === null ? -1 : findClosingFence(lines, index + 1, opening[1]?.length ?? 3);

    if (close < 0) {
      text.push(line);
      index += 1;
      continue;
    }

    flush();
    segments.push({ kind: "suggestion", lines: lines.slice(index + 1, close) });
    index = close + 1;
  }

  flush();

  return segments;
}

function findClosingFence(lines: readonly string[], from: number, fenceLength: number): number {
  for (let index = from; index < lines.length; index += 1) {
    const closing = CLOSING_FENCE.exec(lines[index] ?? "");

    if (closing !== null && (closing[1]?.length ?? 0) >= fenceLength) {
      return index;
    }
  }

  return -1;
}

/** Whether a body holds at least one closed suggestion block. */
export function hasSuggestion(body: string): boolean {
  return parseSuggestions(body).some((segment) => segment.kind === "suggestion");
}

/** The lines of `before` and `after` in order, each marked kept, removed or added (a longest-common-subsequence diff). */
export function diffLines(before: readonly string[], after: readonly string[]): LineChange[] {
  if (before.length * after.length > MAX_COMPARED_PAIRS) {
    return [
      ...before.map((text): LineChange => ({ text, type: "remove" })),
      ...after.map((text): LineChange => ({ text, type: "add" })),
    ];
  }

  const width = after.length + 1;
  const common = new Array<number>((before.length + 1) * width).fill(0);

  for (let row = before.length - 1; row >= 0; row -= 1) {
    for (let column = after.length - 1; column >= 0; column -= 1) {
      common[row * width + column] =
        before[row] === after[column]
          ? (common[(row + 1) * width + column + 1] ?? 0) + 1
          : Math.max(common[(row + 1) * width + column] ?? 0, common[row * width + column + 1] ?? 0);
    }
  }

  const changes: LineChange[] = [];
  let row = 0;
  let column = 0;

  while (row < before.length && column < after.length) {
    if (before[row] === after[column]) {
      changes.push({ text: before[row] ?? "", type: "keep" });
      row += 1;
      column += 1;
    } else if ((common[(row + 1) * width + column] ?? 0) >= (common[row * width + column + 1] ?? 0)) {
      changes.push({ text: before[row] ?? "", type: "remove" });
      row += 1;
    } else {
      changes.push({ text: after[column] ?? "", type: "add" });
      column += 1;
    }
  }

  for (; row < before.length; row += 1) changes.push({ text: before[row] ?? "", type: "remove" });
  for (; column < after.length; column += 1) changes.push({ text: after[column] ?? "", type: "add" });

  return changes;
}

type SuggestionPatchOptions = {
  after: readonly string[];
  before: readonly string[];
  /** The file's path, for the language the diff library highlights. */
  fileName: string;
  /** The line number of the first `before` line, which the gutter then shows. */
  startLine: number;
};

/** A unified diff of one hunk from `before` to `after`, for the diff library to draw, numbered from `startLine`. */
export function buildSuggestionPatch({ after, before, fileName, startLine }: SuggestionPatchOptions): string {
  const start = Math.max(1, startLine);
  const body = diffLines(before, after).map((change) => {
    const marker = change.type === "add" ? "+" : change.type === "remove" ? "-" : " ";

    return `${marker}${change.text}`;
  });

  return [
    `diff --git a/${fileName} b/${fileName}`,
    `--- a/${fileName}`,
    `+++ b/${fileName}`,
    `@@ -${start.toString()},${before.length.toString()} +${start.toString()},${after.length.toString()} @@`,
    ...body,
    "",
  ].join("\n");
}

const roundFiles = new Map<string, ReviewFile[]>();

function getRoundFiles(review: ReviewRecord, iterationIndex: number): ReviewFile[] {
  const iteration = review.iterations[iterationIndex];

  if (iteration === undefined) {
    return [];
  }

  const key = `${review.id}:${iteration.diffHash}`;
  const cached = roundFiles.get(key);

  if (cached !== undefined) {
    return cached;
  }

  const files = parseReviewDiff(iteration.diff);

  roundFiles.set(key, files);

  return files;
}

/**
 * The lines a comment was written on, as the reviewer saw them: from the round the comment was submitted in (the newest
 * round for a comment still in the page), at the comment's file, side and lines. `undefined` when it is not on a line, or
 * the diff of that round no longer holds those lines.
 */
export function getCommentLines(
  review: ReviewRecord,
  comment: Pick<DraftComment | ReviewComment, "endLine" | "filePath" | "id" | "line" | "side">,
): string[] | undefined {
  if (comment.filePath === undefined || comment.line === undefined) {
    return undefined;
  }

  const submitted = review.iterations.findIndex((iteration) => iteration.submittedCommentIds.includes(comment.id));
  const files = getRoundFiles(review, submitted < 0 ? review.iterations.length - 1 : submitted);
  const file = files.find((candidate) => getReviewFilePath(candidate) === comment.filePath);

  return file === undefined
    ? undefined
    : getDiffLines(file, comment.side ?? "new", comment.line, comment.endLine ?? comment.line);
}
