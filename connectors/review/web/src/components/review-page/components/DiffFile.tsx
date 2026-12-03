import type { DiffLineAnnotation, SelectedLineRange } from "@pierre/diffs";
import { Chevron } from "@web/components/ui/index.js";
import { ReviewFileDiff } from "@web/diff/ReviewFileDiff.js";
import {
  buildReviewThreads,
  getSelectedLine,
  type SelectedLine,
} from "@web/discussions/buildReviewThreads.js";
import type { ReviewThreadMap } from "@web/discussions/types.js";
import type { ReviewFile } from "@web/review-file.js";
import type { DraftComment, ReviewRecord, ReviewSettings } from "@web/types.js";
import type { FC, ReactNode } from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { resolveActiveComposerBeforeSwitch } from "./composerSwitch.js";
import { isCollapsedByDefault } from "./diffFileHelpers.js";
import { InlineCommentForm } from "./InlineCommentForm.js";
import { InlineThread } from "./InlineThread.js";
import { LineCommentForm } from "./LineCommentForm.js";
import type { FileReviewMetrics } from "./reviewMetrics.js";
import { getDiffLines } from "./suggestions.js";

type DiffFileProps = {
  drafts: DraftComment[];
  /** Whether the person has marked the file viewed; a viewed file is collapsed. */
  isViewed: boolean;
  metrics: FileReviewMetrics;
  onAddDraft: (comment: DraftComment) => void;
  onAskDraft: (comment: DraftComment) => Promise<void>;
  onRemoveDraft: (draftId: string) => void;
  onUpdateDraft: (draft: DraftComment) => void;
  onViewedChange: (filePath: string, isViewed: boolean) => void;
  review: ReviewRecord;
  viewType: ReviewSettings["diffView"];
};

/**
 * Renders one changed file: a sticky header (path, +/−, comments, Viewed, collapse, "Comment on lines…") and the diff with
 * inline commenting on a line or a range of lines, by the + button, by dragging, or by the keyboard form.
 */
// eslint-disable-next-line max-lines-per-function -- One file's header, keyboard form, composer and threads share its state.
export const DiffFile: FC<DiffFileProps> = ({
  drafts,
  isViewed,
  metrics,
  onAddDraft,
  onAskDraft,
  onRemoveDraft,
  onUpdateDraft,
  onViewedChange,
  review,
  viewType,
}) => {
  const { anchorId, file, filePath, messages, stats } = metrics;
  const [selectedLine, setSelectedLine] = useState<SelectedLine>();
  // The person's own collapse or expand wins; until then a viewed file, or a config file, is collapsed.
  const [collapseChoice, setCollapseChoice] = useState<boolean>();
  const [lastViewed, setLastViewed] = useState(isViewed);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [focusKey, setFocusKey] = useState<string>();
  const formButton = useRef<HTMLButtonElement>(null);
  // The composer the keyboard form opened: when it closes, focus goes back to the form's button, not to nothing.
  const keyboardComposer = useRef<string | undefined>(undefined);
  const bodyId = useId();
  const formId = useId();

  if (lastViewed !== isViewed) {
    setLastViewed(isViewed);
    setCollapseChoice(undefined);
  }

  const threads = useMemo(
    () => buildReviewThreads({ activeReview: review, drafts, file }),
    [drafts, file, review],
  );
  // A line that already has a thread asks for its comment in that thread, so no separate composer opens there.
  const composerLine =
    selectedLine !== undefined && !threads.has(selectedLine.threadKey) ? selectedLine : undefined;
  const annotations = useMemo(() => getAnnotations(threads, composerLine), [composerLine, threads]);
  // Marking a file viewed never hides a comment being written.
  const isCollapsed = collapseChoice ?? ((isViewed && composerLine === undefined) || isCollapsedByDefault(filePath));

  useFocusThread(anchorId, focusKey, setFocusKey);

  const openTarget = (target: SelectedLine): void => {
    keyboardComposer.current = target.threadKey;
    resolveActiveComposerBeforeSwitch(target.threadKey);
    setCollapseChoice(false);
    setSelectedLine(target);
    setFocusKey(target.threadKey);
    setIsFormOpen(false);
  };

  const handleComposerClosed = (threadKey: string): void => {
    if (keyboardComposer.current !== threadKey) {
      return;
    }

    keyboardComposer.current = undefined;
    window.requestAnimationFrame(() => {
      formButton.current?.focus();
    });
  };

  const closeForm = (): void => {
    setIsFormOpen(false);
    formButton.current?.focus();
  };

  return (
    <article className="file" data-collapsed={isCollapsed ? "" : undefined} id={anchorId}>
      <div className="file-head">
        <button
          aria-controls={bodyId}
          aria-expanded={!isCollapsed}
          aria-label={`${isCollapsed ? "Expand" : "Collapse"} ${filePath}`}
          className="btn btn-sm btn-icon"
          onClick={() => {
            setCollapseChoice(!isCollapsed);
          }}
          type="button"
        >
          <Chevron />
        </button>
        <h3 className="file-path" title={filePath}>
          {filePath}
          {file.prevName === undefined ? undefined : <small> (from {file.prevName})</small>}
        </h3>
        <span className="file-stats">
          <span className="add">+{stats.added}</span>
          <span className="del">−{stats.deleted}</span>
          <span className="muted" title={`${messages.toString()} messages: comments, drafts and agent replies`}>
            {messages.toString()} {messages === 1 ? "comment" : "comments"}
          </span>
        </span>
        <span className="file-tools">
          <button
            aria-controls={formId}
            aria-expanded={isFormOpen}
            className="btn btn-sm"
            onClick={() => {
              setCollapseChoice(false);
              setIsFormOpen((open) => !open);
            }}
            ref={formButton}
            type="button"
          >
            Comment on lines…
          </button>
          <label className="check">
            <input
              checked={isViewed}
              className="tick"
              onChange={(event) => {
                onViewedChange(filePath, event.target.checked);
              }}
              type="checkbox"
            />
            Viewed
          </label>
        </span>
      </div>
      {isFormOpen ? <LineCommentForm file={file} id={formId} onCancel={closeForm} onOpen={openTarget} /> : undefined}
      <div className="diff-body" hidden={isCollapsed} id={bodyId}>
        {isCollapsed ? undefined : (
          <ReviewFileDiff
            annotations={annotations}
            file={file}
            onChooseRange={(range) => {
              keyboardComposer.current = undefined;
              chooseRange({ filePath, range, setSelectedLine });
            }}
            renderAnnotation={(annotation) =>
              renderAnnotation(annotation, {
                composerLine,
                file,
                onAddDraft,
                onAskDraft,
                onComposerClosed: handleComposerClosed,
                onRemoveDraft,
                onUpdateDraft,
                review,
                setSelectedLine,
                threads,
              })
            }
            selectedLines={composerLine === undefined ? null : getSelectedRange(composerLine)}
            viewType={viewType}
          />
        )}
      </div>
    </article>
  );
};

/**
 * Moves focus into the comment box of the thread or composer a keyboard pick opened: a new composer takes focus by itself,
 * but an existing thread may be collapsed or still being placed under its line, so look for it on the next frames.
 */
function useFocusThread(
  anchorId: string,
  focusKey: string | undefined,
  setFocusKey: (key: string | undefined) => void,
): void {
  useEffect(() => {
    if (focusKey === undefined) {
      return undefined;
    }

    let frame = 0;
    let attempts = 0;
    let expanded = false;
    const find = (): void => {
      const root = document.getElementById(anchorId);
      const scope = `[data-thread-key="${focusKey}"]`;
      const fields = root?.querySelectorAll<HTMLTextAreaElement>(`${scope} textarea`);
      const field = fields === undefined || fields.length === 0 ? undefined : fields.item(fields.length - 1);

      if (field !== undefined) {
        field.focus();
        field.scrollIntoView({ block: "center" });
        setFocusKey(undefined);

        return;
      }

      const head = root?.querySelector<HTMLButtonElement>(`${scope} .thread-head[aria-expanded="false"]`);

      if (head !== null && head !== undefined && !expanded) {
        expanded = true;
        head.click();
      }

      attempts += 1;

      if (attempts < 40) {
        frame = window.requestAnimationFrame(find);
      } else {
        setFocusKey(undefined);
      }
    };

    frame = window.requestAnimationFrame(find);

    return (): void => {
      window.cancelAnimationFrame(frame);
    };
  }, [anchorId, focusKey, setFocusKey]);
}

type ChooseRangeOptions = {
  filePath: string;
  range: SelectedLineRange;
  setSelectedLine: (line: SelectedLine | undefined) => void;
};

function chooseRange({ filePath, range, setSelectedLine }: ChooseRangeOptions): void {
  const line = getSelectedLine(range, filePath);

  if (line === undefined) {
    return;
  }

  resolveActiveComposerBeforeSwitch(line.threadKey);
  setSelectedLine(line);
}

/** The lines the composer is for, in the diff library's terms, so they stay highlighted while the comment is written. */
function getSelectedRange(line: SelectedLine): SelectedLineRange {
  const side = line.side === "old" ? "deletions" : "additions";

  return { end: line.endLine ?? line.line, side, start: line.line };
}

/**
 * One annotation per thread, and one for the composer, each under the last line of what it covers. The metadata is the
 * thread key, which `renderAnnotation` looks up.
 */
function getAnnotations(
  threads: ReviewThreadMap,
  composerLine: SelectedLine | undefined,
): DiffLineAnnotation<string>[] {
  const annotations = [...threads.entries()].map(([key, thread]) =>
    toAnnotation(key, thread.side, thread.endLine ?? thread.line),
  );

  if (composerLine !== undefined) {
    annotations.push(toAnnotation(composerLine.threadKey, composerLine.side, composerLine.endLine ?? composerLine.line));
  }

  return annotations.sort(
    (left, right) => left.side.localeCompare(right.side) || left.lineNumber - right.lineNumber,
  );
}

function toAnnotation(key: string, side: "old" | "new", lineNumber: number): DiffLineAnnotation<string> {
  return { lineNumber, metadata: key, side: side === "old" ? "deletions" : "additions" };
}

type AnnotationOptions = {
  composerLine: SelectedLine | undefined;
  file: ReviewFile;
  onAddDraft: (comment: DraftComment) => void;
  onAskDraft: (comment: DraftComment) => Promise<void>;
  onComposerClosed: (threadKey: string) => void;
  onRemoveDraft: (draftId: string) => void;
  onUpdateDraft: (draft: DraftComment) => void;
  review: ReviewRecord;
  setSelectedLine: (line: SelectedLine | undefined) => void;
  threads: ReviewThreadMap;
};

function renderAnnotation(annotation: DiffLineAnnotation<string>, options: AnnotationOptions): ReactNode {
  const thread = options.threads.get(annotation.metadata);

  if (thread !== undefined) {
    return (
      <InlineThread
        file={options.file}
        key={annotation.metadata}
        onAddDraft={options.onAddDraft}
        onAskDraft={options.onAskDraft}
        onRemoveDraft={options.onRemoveDraft}
        onUpdateDraft={options.onUpdateDraft}
        review={options.review}
        thread={thread}
        threadKey={annotation.metadata}
      />
    );
  }

  const { composerLine } = options;

  if (composerLine === undefined || composerLine.threadKey !== annotation.metadata) {
    return undefined;
  }

  return (
    <div data-thread-key={annotation.metadata} key={annotation.metadata}>
      <InlineCommentForm
        endLine={composerLine.endLine}
        filePath={composerLine.filePath}
        line={composerLine.line}
        onAsk={async (comment) => {
          await options.onAskDraft(comment);
          options.setSelectedLine(undefined);
          options.onComposerClosed(composerLine.threadKey);
        }}
        onCancel={() => {
          options.setSelectedLine(undefined);
          options.onComposerClosed(composerLine.threadKey);
        }}
        onSubmit={(comment) => {
          options.onAddDraft(comment);
          options.setSelectedLine(undefined);
          options.onComposerClosed(composerLine.threadKey);
        }}
        side={composerLine.side}
        standalone
        suggestion={getDiffLines(
          options.file,
          composerLine.side,
          composerLine.line,
          composerLine.endLine ?? composerLine.line,
        )}
        switchKey={composerLine.threadKey}
      />
    </div>
  );
}
