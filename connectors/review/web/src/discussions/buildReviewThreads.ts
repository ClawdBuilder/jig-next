import type { SelectedLineRange } from "@pierre/diffs";
import { getReviewFilePath, type ReviewFile } from "@web/review-file.js";
import type {
  DraftComment,
  ReviewComment,
  ReviewRecord,
  ReviewResolution,
  ReviewResolutionLocation,
} from "@web/types.js";

import type { ReviewThread, ReviewThreadMap } from "./types.js";

/** The server keeps a range only when it ends fewer than 500 lines after it starts. */
export const MAX_RANGE_SPAN = 499;

type LineItem = DraftComment | ReviewComment | ReviewResolutionLocation;

export type SelectedLine = {
  /** The last line of a range, after `line`. Absent for one line. */
  endLine?: number;
  filePath: string;
  line: number;
  side: "old" | "new";
  /** Where the composer or thread sits: `getThreadKey(side, endLine ?? line)`. */
  threadKey: string;
};

type BuildReviewThreadsOptions = {
  activeReview: ReviewRecord;
  drafts: DraftComment[];
  file: ReviewFile;
};

/**
 * Names the place a thread sits: a side of the diff and a line number on it.
 *
 * @param side Side of the diff, `old` for deleted and unchanged lines counted in the old file, else `new`.
 * @param line Line the thread sits under: the last line of a range comment.
 * @returns Key of that place in a `ReviewThreadMap`.
 */
export function getThreadKey(side: "old" | "new", line: number): string {
  return `${side}:${line.toString()}`;
}

/**
 * Builds display-only thread data for the active review diff file.
 *
 * @param options Active review, draft comments, and parsed diff file.
 * @param options.activeReview Active review record that owns comments and lifecycle state.
 * @param options.drafts Local draft comments that have not been submitted yet.
 * @param options.file Parsed diff file whose lines can host inline threads.
 * @returns Threads keyed by side and line (`getThreadKey`). A range comment's thread sits under its last line.
 */
export function buildReviewThreads({
  activeReview,
  drafts,
  file,
}: BuildReviewThreadsOptions): ReviewThreadMap {
  const filePath = getReviewFilePath(file);
  const threads: ReviewThreadMap = new Map();

  addDraftsToThreads(threads, file, filePath, drafts);
  addActiveReviewToThreads(threads, file, filePath, activeReview);
  applyThreadReviewState(threads, activeReview);

  return threads;
}

/**
 * Converts lines picked in the diff into an inline comment location.
 *
 * @param range Lines the diff library reports: a click on the + button or a drag across line numbers.
 * @param filePath Project path represented by the picked diff file.
 * @returns The location: `line` is the first line, `endLine` the last when the pick covers several lines, on the side
 *   where the pick ended. `undefined` when nothing usable was picked.
 */
export function getSelectedLine(
  range: SelectedLineRange | null,
  filePath: string,
): SelectedLine | undefined {
  if (range === null) {
    return undefined;
  }

  const first = Math.min(range.start, range.end);
  const last = Math.max(range.start, range.end);

  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1) {
    return undefined;
  }

  const side = (range.endSide ?? range.side) === "deletions" ? "old" : "new";
  const endLine = last > first ? Math.min(last, first + MAX_RANGE_SPAN) : undefined;

  return {
    ...(endLine === undefined ? {} : { endLine }),
    filePath,
    line: first,
    side,
    threadKey: getThreadKey(side, endLine ?? first),
  };
}

function addDraftsToThreads(
  threads: ReviewThreadMap,
  file: ReviewFile,
  filePath: string,
  drafts: DraftComment[],
): void {
  for (const draft of drafts.filter((draft) => isLineItemForFile(draft, filePath))) {
    getThread(threads, file, draft)?.current.drafts.push(draft);
  }
}

function addActiveReviewToThreads(
  threads: ReviewThreadMap,
  file: ReviewFile,
  filePath: string,
  review: ReviewRecord,
): void {
  const resolutionsById = getResolutionsById(review);

  for (const comment of review.comments.filter((comment) => isLineItemForFile(comment, filePath))) {
    const thread = getThread(threads, file, comment);

    if (thread === undefined) {
      continue;
    }

    thread.current.comments.push(comment);
    addCommentResolution(comment, resolutionsById, thread.current.resolutions);
  }

  addResolutionLocationsToThreads(review.resolutions, file, filePath, threads);
}

function addResolutionLocationsToThreads(
  resolutions: ReviewResolution[],
  file: ReviewFile,
  filePath: string,
  threads: ReviewThreadMap,
): void {
  for (const resolution of resolutions) {
    for (const location of resolution.addressedLocations ?? []) {
      if (!isLineItemForFile(location, filePath)) {
        continue;
      }

      const thread = getThread(threads, file, location);

      if (thread !== undefined) {
        addUniqueResolution(thread.current.resolutions, { body: location.body, resolution });
      }
    }
  }
}

function addCommentResolution(
  comment: ReviewComment,
  resolutionsById: Map<string, ReviewResolution>,
  resolutions: ReviewThread["current"]["resolutions"],
): void {
  const resolution =
    comment.resolutionId === undefined ? undefined : resolutionsById.get(comment.resolutionId);

  if (resolution !== undefined) {
    addUniqueResolution(resolutions, { resolution });
  }
}

function addUniqueResolution(
  resolutions: ReviewThread["current"]["resolutions"],
  item: ReviewThread["current"]["resolutions"][number],
): void {
  if (!resolutions.some((existing) => existing.resolution.id === item.resolution.id)) {
    resolutions.push(item);
  }
}

/**
 * Finds or starts the thread an item belongs to: the one under the item's last line, or under its first line when
 * the last one is not in the diff. An item whose lines are not in the diff has no thread.
 */
function getThread(
  threads: ReviewThreadMap,
  file: ReviewFile,
  item: LineItem,
): ReviewThread | undefined {
  if (item.line === undefined) {
    return undefined;
  }

  const side = item.side ?? "new";
  const anchor = getAnchorLine(file, side, item.line, getEndLine(item));

  if (anchor === undefined) {
    return undefined;
  }

  const key = getThreadKey(side, anchor);
  const thread = threads.get(key) ?? createThread(file, side, item.line);

  // One thread per place: a range that shares its last line with another comment shares its thread, which then
  // starts at the earliest first line.
  thread.line = Math.min(thread.line, item.line);

  if (anchor > thread.line) {
    thread.endLine = anchor;
  }

  threads.set(key, thread);

  return thread;
}

function createThread(file: ReviewFile, side: "old" | "new", line: number): ReviewThread {
  return {
    current: { comments: [], drafts: [], resolutions: [] },
    defaultCollapsed: false,
    filePath: getReviewFilePath(file),
    isAgentAnswering: false,
    line,
    side,
  };
}

function applyThreadReviewState(threads: ReviewThreadMap, review: ReviewRecord): void {
  for (const thread of threads.values()) {
    thread.defaultCollapsed = !hasRecentThreadActivity(thread, review);
    thread.isAgentAnswering = review.status === "awaiting-agent";
  }
}

function hasRecentThreadActivity(thread: ReviewThread, review: ReviewRecord): boolean {
  const iteration = getRecentDiscussionIteration(review);

  if (iteration === undefined) {
    return false;
  }

  const recentCommentIds = new Set(iteration.submittedCommentIds);
  const recentResolutionIds = new Set(iteration.resolutionIds);

  return (
    thread.current.drafts.length > 0 ||
    thread.current.comments.some((comment) => recentCommentIds.has(comment.id)) ||
    thread.current.resolutions.some((item) => recentResolutionIds.has(item.resolution.id))
  );
}

function getRecentDiscussionIteration(
  review: ReviewRecord,
): ReviewRecord["iterations"][number] | undefined {
  return [...review.iterations]
    .reverse()
    .find(
      (iteration) => iteration.submittedCommentIds.length > 0 || iteration.resolutionIds.length > 0,
    );
}

function getEndLine(item: LineItem): number | undefined {
  return "endLine" in item ? item.endLine : undefined;
}

/** The line a thread sits under: the range's last line if the diff shows it, else its first line if the diff shows that. */
function getAnchorLine(
  file: ReviewFile,
  side: "old" | "new",
  line: number,
  endLine: number | undefined,
): number | undefined {
  if (endLine !== undefined && endLine > line && isLineInDiff(file, side, endLine)) {
    return endLine;
  }

  return isLineInDiff(file, side, line) ? line : undefined;
}

/** Whether a line of one side is among the lines the diff shows: a hunk's changed lines and the context around them. */
export function isLineInDiff(file: ReviewFile, side: "old" | "new", line: number): boolean {
  return file.hunks.some((hunk) => {
    const start = side === "old" ? hunk.deletionStart : hunk.additionStart;
    const count = side === "old" ? hunk.deletionCount : hunk.additionCount;

    return line >= start && line < start + count;
  });
}

function getResolutionsById(review: ReviewRecord): Map<string, ReviewResolution> {
  return new Map(review.resolutions.map((resolution) => [resolution.id, resolution]));
}

function isLineItemForFile(item: LineItem, filePath: string): boolean {
  return item.filePath === filePath && item.line !== undefined;
}
