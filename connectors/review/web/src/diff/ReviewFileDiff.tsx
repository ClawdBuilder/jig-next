import type { DiffLineAnnotation, SelectedLineRange } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import type { FC, ReactNode } from "react";
import { useCallback, useMemo, useRef } from "react";

import type { ReviewFile } from "../review-file.js";
import { REVIEW_DIFF_CSS } from "./diffTheme.js";
import { registerReviewHighlighting, REVIEW_THEMES } from "./highlighting.js";
import { useThemeType } from "./useThemeType.js";

registerReviewHighlighting();

type ReviewFileDiffProps = {
  /** Threads and the composer, placed under the lines they belong to. `metadata` names the thread. */
  annotations?: DiffLineAnnotation<string>[];
  file: ReviewFile;
  /**
   * Called when the person picks a line with the gutter's + button or drags across line numbers. Without it the
   * diff is read-only: no + button, no line selection.
   */
  onChooseRange?: (range: SelectedLineRange) => void;
  renderAnnotation?: (annotation: DiffLineAnnotation<string>) => ReactNode;
  /** The lines to highlight while a comment is being written. */
  selectedLines?: SelectedLineRange | null;
  viewType: "split" | "unified";
};

/**
 * Renders one changed file with the diff library: syntax highlighting, word-level changes, annotations under lines, and
 * (when `onChooseRange` is given) the + button and line-range selection that start a comment.
 */
export const ReviewFileDiff: FC<ReviewFileDiffProps> = ({
  annotations,
  file,
  onChooseRange,
  renderAnnotation,
  selectedLines,
  viewType,
}) => {
  const themeType = useThemeType();
  const choose = useRef(onChooseRange);

  choose.current = onChooseRange;

  const canComment = onChooseRange !== undefined;
  const onGutterUtilityClick = useCallback((range: SelectedLineRange): void => {
    choose.current?.(range);
  }, []);
  // Dragging the + button reports through both callbacks: a single line only through the first, so a drag over line numbers
  // is the case this one handles.
  const onLineSelectionEnd = useCallback((range: SelectedLineRange | null): void => {
    if (range !== null && isSeveralLines(range)) {
      choose.current?.(range);
    }
  }, []);
  const options = useMemo(
    () => ({
      diffIndicators: "classic" as const,
      diffStyle: viewType,
      disableFileHeader: true,
      lineDiffType: "word" as const,
      overflow: "scroll" as const,
      // jsdiff, the plain JavaScript diff: the WebAssembly one is not in the build.
      parseDiffOptions: { preferredDiffLib: "jsdiff" as const },
      preferredHighlighter: "shiki-js" as const,
      theme: REVIEW_THEMES,
      themeType,
      unsafeCSS: REVIEW_DIFF_CSS,
      ...(canComment
        ? { enableGutterUtility: true, enableLineSelection: true, onGutterUtilityClick, onLineSelectionEnd }
        : {}),
    }),
    [canComment, onGutterUtilityClick, onLineSelectionEnd, themeType, viewType],
  );

  return (
    <FileDiff
      fileDiff={file}
      lineAnnotations={annotations}
      options={options}
      renderAnnotation={renderAnnotation}
      selectedLines={canComment ? (selectedLines ?? null) : undefined}
    />
  );
};

function isSeveralLines(range: SelectedLineRange): boolean {
  return range.start !== range.end || (range.endSide !== undefined && range.endSide !== range.side);
}
