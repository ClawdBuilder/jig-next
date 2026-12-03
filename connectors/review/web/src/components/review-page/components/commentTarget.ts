// The keyboard path to a comment: the person types a start line, an optional end line and a side, and this turns the three
// answers into the same place a click on the + button or a drag would pick, or into a sentence saying what is wrong.
import {
  getThreadKey,
  isLineInDiff,
  MAX_RANGE_SPAN,
  type SelectedLine,
} from "@web/discussions/buildReviewThreads.js";
import { getReviewFilePath, type ReviewFile } from "@web/review-file.js";

export type CommentTargetInput = {
  /** The last line of a range, as typed; blank for a comment on one line. */
  end: string;
  side: "new" | "old";
  /** The first line, as typed. */
  start: string;
};

export type CommentTargetResult = { ok: true; target: SelectedLine } | { message: string; ok: false };

/** The side a file's comments most likely go on: the old side for a deleted file, else the new side. */
export function getDefaultSide(file: ReviewFile): "new" | "old" {
  return file.type === "deleted" ? "old" : "new";
}

/** The lines of one side the diff shows, as ranges ("3–7, 21–22"), or "none" when that side has no lines. */
export function describeDiffLines(file: ReviewFile, side: "new" | "old"): string {
  const ranges = file.hunks
    .map((hunk) => ({
      count: side === "old" ? hunk.deletionCount : hunk.additionCount,
      first: side === "old" ? hunk.deletionStart : hunk.additionStart,
    }))
    .filter((range) => range.count > 0)
    .map((range) =>
      range.count === 1
        ? range.first.toString()
        : `${range.first.toString()}–${(range.first + range.count - 1).toString()}`,
    );

  return ranges.length === 0 ? "none" : ranges.join(", ");
}

function parseLineNumber(text: string): number | undefined {
  return /^\d+$/.test(text.trim()) ? Number.parseInt(text.trim(), 10) : undefined;
}

/**
 * Checks the three answers against the diff of one file.
 *
 * @param file The file the comment is on.
 * @param input Start line, optional end line and side, as typed.
 * @returns The place for the composer (the same `SelectedLine` a click or drag makes), or why there is none. Both ends of
 *   a range must be lines the diff shows, because a comment can only sit under a line it shows.
 */
export function resolveCommentTarget(file: ReviewFile, input: CommentTargetInput): CommentTargetResult {
  const side = input.side;
  const sideName = side === "new" ? "new" : "old";
  const start = parseLineNumber(input.start);

  if (start === undefined || start < 1) {
    return { message: "Enter the start line as a whole number, 1 or more.", ok: false };
  }

  const endText = input.end.trim();
  const end = endText === "" ? undefined : parseLineNumber(endText);

  if (endText !== "" && (end === undefined || end < 1)) {
    return { message: "Enter the end line as a whole number, or leave it blank for one line.", ok: false };
  }

  if (end !== undefined && end < start) {
    return { message: "The end line cannot come before the start line.", ok: false };
  }

  if (end !== undefined && end - start > MAX_RANGE_SPAN) {
    return { message: `A range covers at most ${(MAX_RANGE_SPAN + 1).toString()} lines.`, ok: false };
  }

  for (const line of end === undefined || end === start ? [start] : [start, end]) {
    if (!isLineInDiff(file, side, line)) {
      return {
        message: `Line ${line.toString()} is not in the ${sideName} side of this diff. Lines shown: ${describeDiffLines(file, side)}.`,
        ok: false,
      };
    }
  }

  const endLine = end !== undefined && end > start ? end : undefined;

  return {
    ok: true,
    target: {
      ...(endLine === undefined ? {} : { endLine }),
      filePath: getReviewFilePath(file),
      line: start,
      side,
      threadKey: getThreadKey(side, endLine ?? start),
    },
  };
}
