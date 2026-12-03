import { Button } from "@web/components/ui/index.js";
import type { DraftComment } from "@web/types.js";
import type { FC } from "react";
import { useId, useState } from "react";

import { CommentBody } from "../CommentBody.js";

type DraftConversationMessageProps = {
  /** The lines the draft is on, for drawing a suggestion block as before and after. */
  before?: string[];
  draft: DraftComment;
  onAskDraft: (draft: DraftComment) => Promise<void>;
  onRemoveDraft: (draftId: string) => void;
  onUpdateDraft: (draft: DraftComment) => void;
};

/**
 * Renders a draft message inside its conversation thread with edit, ask, and remove actions.
 */
export const DraftConversationMessage: FC<DraftConversationMessageProps> = ({
  before,
  draft,
  onAskDraft,
  onRemoveDraft,
  onUpdateDraft,
  // eslint-disable-next-line max-lines-per-function -- Draft edit, ask, and remove behavior is one cohesive message interaction.
}) => {
  const [editedBody, setEditedBody] = useState(draft.body);
  const [isAsking, setIsAsking] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const fieldId = useId();

  return (
    <div className="msg" data-draft="" data-speaker="user">
      <div className="msg-meta">
        <span className="label">You</span>
        <span className="msg-time">draft</span>
      </div>
      {isEditing ? (
        <>
          <label className="sr-only" htmlFor={fieldId}>
            Edit the draft comment
          </label>
          <textarea
            autoFocus
            className="field"
            id={fieldId}
            onChange={(event) => {
              setEditedBody(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                cancelEdit();
              } else if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                saveEdit();
              }
            }}
            rows={3}
            value={editedBody}
          />
          <p className="composer-hint">
            <kbd>Enter</kbd> saves, <kbd>Shift+Enter</kbd> starts a new line, <kbd>Esc</kbd> cancels.
          </p>
        </>
      ) : (
        <CommentBody before={before} body={draft.body} fileName={draft.filePath} startLine={draft.line} />
      )}
      {isEditing ? (
        <div className="msg-actions">
          <Button onClick={cancelEdit} small>
            Cancel
          </Button>
          <Button onClick={saveEdit} small variant="primary">
            Save
          </Button>
        </div>
      ) : (
        <div className="msg-actions">
          <Button
            disabled={isAsking}
            onClick={() => {
              void askDraft();
            }}
            small
            title="Ask the agent now and remove this item from drafts."
          >
            {isAsking ? "Asking…" : "Ask"}
          </Button>
          <Button
            onClick={() => {
              setIsEditing(true);
            }}
            small
          >
            Edit
          </Button>
          <Button
            onClick={() => {
              onRemoveDraft(draft.id);
            }}
            small
          >
            Remove
          </Button>
        </div>
      )}
    </div>
  );

  function saveEdit(): void {
    const body = editedBody.trim();

    if (body.length === 0) {
      return;
    }

    onUpdateDraft({ ...draft, body });
    setIsEditing(false);
  }

  function cancelEdit(): void {
    setEditedBody(draft.body);
    setIsEditing(false);
  }

  async function askDraft(): Promise<void> {
    setIsAsking(true);

    try {
      await onAskDraft(draft);
    } finally {
      setIsAsking(false);
    }
  }
};
