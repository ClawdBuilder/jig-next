import { Button } from "@web/components/ui/index.js";
import type { DraftComment } from "@web/types.js";
import type { ChangeEvent, FC, KeyboardEvent, RefObject } from "react";
import { useEffect, useId, useRef, useState } from "react";

import { registerActiveComposer } from "./composerSwitch.js";
import { formatSuggestion } from "./suggestions.js";

type InlineCommentFormProps = {
  autoFocus?: boolean;
  /** The last line of a range, after `line`. Absent for a comment on one line. */
  endLine?: number;
  filePath: string;
  line: number;
  onAsk?: (comment: DraftComment) => Promise<void>;
  onCancel?: () => void;
  onSubmit: (comment: DraftComment) => void;
  side: "old" | "new";
  /** True for a composer that stands alone under a line, drawn with its own outline; in a thread it is one more row. */
  standalone?: boolean;
  /**
   * The current text of the lines being commented on (the old text for a deletion), which "Suggest change" puts in a
   * suggestion block. `undefined` when the diff does not hold every one of those lines.
   */
  suggestion?: string[];
  switchKey?: string;
};

/**
 * Renders an inline comment form under the selected diff line: a text box, a "Suggest change" button that inserts the lines
 * as a suggestion block to edit, and the buttons that add, ask or cancel.
 */
export const InlineCommentForm: FC<InlineCommentFormProps> = ({
  autoFocus = true,
  endLine,
  filePath,
  line,
  onAsk,
  onCancel,
  onSubmit,
  side,
  standalone = false,
  suggestion,
  switchKey,
}) => {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fieldId = useId();

  useFocusWhenShown(textarea, autoFocus);

  const { ask, body, clearAndClose, handleKeyDown, isAsking, setBody, submit } = useInlineCommentActions({
    endLine,
    filePath,
    line,
    onAsk,
    onCancel,
    onSubmit,
    side,
    switchKey,
  });

  const suggest = (): void => {
    if (suggestion !== undefined) {
      insertAtCursor(textarea.current, body, setBody, formatSuggestion(suggestion), "block", suggestion[0]?.length);
    }
  };

  return (
    <div className="composer" data-standalone={standalone ? "" : undefined}>
      <p className="composer-title">
        <span className="label">Comment on</span>
        <code>
          {filePath}:{formatLineSpan(line, endLine)}
        </code>
        <span className="muted">{side} side</span>
      </p>
      <label className="sr-only" htmlFor={fieldId}>
        Comment on {filePath} line {formatLineSpan(line, endLine)}
      </label>
      <textarea
        className="field"
        id={fieldId}
        onChange={(event: ChangeEvent<HTMLTextAreaElement>) => {
          setBody(event.target.value);
        }}
        onKeyDown={handleKeyDown}
        placeholder="Leave a comment"
        ref={textarea}
        rows={3}
        value={body}
      />
      <p className="composer-hint">
        <kbd>Enter</kbd> adds a draft{onAsk === undefined ? "" : <>, <kbd>Shift+Enter</kbd> asks the agent now</>},{" "}
        <kbd>Alt+Enter</kbd> starts a new line, <kbd>Esc</kbd> {onCancel === undefined ? "clears" : "cancels"}.
      </p>
      <div className="composer-actions">
        <Button
          disabled={suggestion === undefined}
          onClick={suggest}
          small
          title={
            suggestion === undefined
              ? "Some of these lines are not shown in the diff, so their text is not available."
              : "Insert these lines as a suggestion block, then edit them. The agent receives the block as text."
          }
        >
          Suggest change
        </Button>
        <div>
          {onCancel === undefined ? undefined : (
            <Button onClick={clearAndClose} small>
              Cancel
            </Button>
          )}
          {onAsk === undefined ? undefined : (
            <Button
              disabled={isAsking}
              onClick={() => {
                void ask();
              }}
              small
              title="Ask the agent now without submitting the whole review. The agent can answer or change code immediately."
            >
              {isAsking ? "Asking…" : "Ask"}
            </Button>
          )}
          <Button onClick={submit} small variant="primary">
            Add comment
          </Button>
        </div>
      </div>
    </div>
  );
};

type InlineCommentActions = {
  ask: () => Promise<void>;
  body: string;
  clearAndClose: () => void;
  handleKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  isAsking: boolean;
  setBody: (body: string) => void;
  submit: () => void;
};

type InlineCommentActionOptions = Pick<
  InlineCommentFormProps,
  "endLine" | "filePath" | "line" | "onAsk" | "onCancel" | "onSubmit" | "side" | "switchKey"
>;

function useInlineCommentActions(options: InlineCommentActionOptions): InlineCommentActions {
  const [body, setBody] = useState("");
  const [isAsking, setIsAsking] = useState(false);
  const createComment = (): DraftComment | undefined => createDraftComment(options, body);

  const clearAndClose = (): void => {
    setBody("");
    options.onCancel?.();
  };

  const submit = (): void => {
    submitComment({ createComment, onSubmit: options.onSubmit, setBody });
  };

  const ask = async (): Promise<void> => {
    await askComment({ createComment, onAsk: options.onAsk, setBody, setIsAsking });
  };

  useEffect(() => {
    if (options.switchKey === undefined) {
      return undefined;
    }

    return registerActiveComposer({
      addComment: submit,
      discard: clearAndClose,
      hasContent: () => body.trim().length > 0,
      id: options.switchKey,
    });
  }, [body, clearAndClose, options.switchKey, submit]);

  return {
    ask,
    body,
    clearAndClose,
    handleKeyDown: (event): void => {
      handleMessageKeyDown(event, { ask, body, clearAndClose, setBody, submit });
    },
    isAsking,
    setBody,
    submit,
  };
}

type KeyboardActionOptions = {
  ask: () => Promise<void>;
  body: string;
  clearAndClose: () => void;
  setBody: (body: string) => void;
  submit: () => void;
};

function handleMessageKeyDown(event: KeyboardEvent<HTMLTextAreaElement>, options: KeyboardActionOptions): void {
  if (event.nativeEvent.isComposing) {
    return;
  }

  if (event.key === "Escape") {
    event.preventDefault();
    options.clearAndClose();

    return;
  }

  if (event.key !== "Enter") {
    return;
  }

  event.preventDefault();

  if (event.altKey) {
    insertAtCursor(event.currentTarget, options.body, options.setBody, "\n", "text");
  } else if (event.shiftKey) {
    void options.ask();
  } else {
    options.submit();
  }
}

/**
 * Puts text where the cursor is (replacing a selection) in a controlled text box, and moves the cursor after it, or for a
 * block to the end of its first content line so the first suggested line can be edited at once.
 */
function insertAtCursor(
  field: HTMLTextAreaElement | null,
  body: string,
  setBody: (body: string) => void,
  text: string,
  kind: "block" | "text",
  firstLineLength = 0,
): void {
  const start = field?.selectionStart ?? body.length;
  const end = field?.selectionEnd ?? body.length;
  const head = body.slice(0, start);
  const tail = body.slice(end);
  const lead = kind === "block" && head.length > 0 && !head.endsWith("\n") ? "\n" : "";
  const trail = kind === "block" && tail.length > 0 && !tail.startsWith("\n") ? "\n" : "";
  const caret =
    kind === "block"
      ? head.length + lead.length + (text.indexOf("\n") + 1) + firstLineLength
      : head.length + text.length;

  setBody(head + lead + text + trail + tail);

  window.requestAnimationFrame(() => {
    field?.focus();
    field?.setSelectionRange(caret, caret);
  });
}

type SubmitCommentOptions = {
  createComment: () => DraftComment | undefined;
  onSubmit: (comment: DraftComment) => void;
  setBody: (body: string) => void;
};

function submitComment({ createComment, onSubmit, setBody }: SubmitCommentOptions): void {
  const comment = createComment();

  if (comment === undefined) {
    return;
  }

  onSubmit(comment);
  setBody("");
}

type AskCommentOptions = {
  createComment: () => DraftComment | undefined;
  onAsk?: (comment: DraftComment) => Promise<void>;
  setBody: (body: string) => void;
  setIsAsking: (isAsking: boolean) => void;
};

async function askComment({ createComment, onAsk, setBody, setIsAsking }: AskCommentOptions): Promise<void> {
  const comment = createComment();

  if (comment === undefined || onAsk === undefined) {
    return;
  }

  setIsAsking(true);

  try {
    await onAsk(comment);
    setBody("");
  } finally {
    setIsAsking(false);
  }
}

function createDraftComment(options: InlineCommentActionOptions, body: string): DraftComment | undefined {
  const trimmedBody = body.trim();

  if (trimmedBody.length === 0) {
    return undefined;
  }

  return {
    id: crypto.randomUUID(),
    body: trimmedBody,
    filePath: options.filePath,
    line: options.line,
    ...(options.endLine === undefined ? {} : { endLine: options.endLine }),
    side: options.side,
  };
}

/**
 * Focuses a field once it can take focus. A form shown under a diff line is placed by the diff library after React mounts
 * it, so the first attempt can come before the field is on screen; try again on the next frames, for a short while.
 */
function useFocusWhenShown(field: RefObject<HTMLTextAreaElement | null>, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) {
      return undefined;
    }

    let frame = 0;
    let attempts = 0;
    const focus = (): void => {
      const element = field.current;

      if (element === null) {
        return;
      }

      element.focus();
      attempts += 1;

      if (document.activeElement !== element && attempts < 30) {
        frame = window.requestAnimationFrame(focus);
      }
    };

    focus();

    return (): void => {
      window.cancelAnimationFrame(frame);
    };
  }, [enabled, field]);
}

function formatLineSpan(line: number, endLine: number | undefined): string {
  return endLine === undefined ? line.toString() : `${line.toString()}–${endLine.toString()}`;
}
