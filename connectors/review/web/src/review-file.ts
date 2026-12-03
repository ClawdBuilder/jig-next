import { type FileDiffMetadata, type ParsePatchOptions, parsePatchFiles } from "@pierre/diffs";

import { getReviewLanguage } from "./diff/languages.js";

/** One changed file of a diff, as the diff library parses it. */
export type ReviewFile = FileDiffMetadata;

/**
 * Returns the project file path represented by a parsed diff file.
 *
 * @param file Parsed diff file; for a deleted file its name is the deleted path.
 * @returns Project path for display, anchors, and comment matching.
 */
export function getReviewFilePath(file: ReviewFile): string {
  return file.name;
}

/**
 * Parses a unified diff into its changed files, each marked with the language the page can highlight it as.
 *
 * @param diff Unified diff text, such as the one `git diff` prints.
 * @param options Parser options; `throwOnError` makes a malformed diff throw instead of being logged and guessed at.
 * @returns The changed files in diff order; none when the text holds no diff.
 */
export function parseReviewDiff(diff: string, options?: ParsePatchOptions): ReviewFile[] {
  return parsePatchFiles(diff, options).flatMap((patch) =>
    patch.files.map((file) => ({ ...file, lang: getReviewLanguage(file.name) })),
  );
}
