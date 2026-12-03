import { submitComments } from "@web/api.js";
import { Button } from "@web/components/ui/index.js";
import type { ApprovalMethod, DraftComment, ReviewRecord } from "@web/types.js";
import type { FC, KeyboardEvent, ReactNode } from "react";
import { useEffect, useId, useRef, useState } from "react";

import { ApprovalPanel } from "./ApprovalPanel.js";
import { DraftCommentList } from "./DraftCommentList.js";
import { getSubmittedComments, hasDraftComments, ReviewActionModalButtons } from "./ReviewActionModalButtons.js";
import { useApproval } from "./useApproval.js";
import { useGeneralCommentAsk } from "./useGeneralCommentAsk.js";

type ReviewActionModalProps = {
  /** True when the header's Approve button asked this modal to start an approval. */
  approveRequested?: boolean;
  drafts: DraftComment[];
  generalComment: string;
  isOpen: boolean;
  onApproveRequestHandled?: () => void;
  onClose: () => void;
  onDraftsChange: (drafts: DraftComment[]) => void;
  onGeneralCommentChange: (value: string) => void;
  onReload: () => Promise<void>;
  review: ReviewRecord;
};

/**
 * Collects final review actions in one dialog: approve, general note, or submit comments.
 */
export const ReviewActionModal: FC<ReviewActionModalProps> = (props) => {
  const { askGeneralComment, isAsking } = useGeneralCommentAsk(props);
  const titleId = useId();
  const dialog = useRef<HTMLElement>(null);

  // A modal dialog takes focus when it opens and gives it back to what opened it, so the keyboard never ends up behind it.
  useEffect(() => {
    if (!props.isOpen) {
      return undefined;
    }

    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;

    dialog.current?.focus();

    return (): void => {
      opener?.focus();
    };
  }, [props.isOpen]);
  const diffHash = props.review.iterations.at(-1)?.diffHash ?? "";
  const [approvalNeedsDecision, setApprovalNeedsDecision] = useState(false);
  const [submitError, setSubmitError] = useState<string>();
  const pendingApproval = useRef<(() => Promise<void>) | undefined>(undefined);
  const discardOnSuccess = useRef(false);
  const approval = useApproval(diffHash, async (method) => {
    // Discarding is only recorded once the approval itself succeeded. A cancelled passkey, a missing passkey or a
    // changed review leaves the drafts exactly where they were.
    if (discardOnSuccess.current) {
      discardOnSuccess.current = false;
      props.onDraftsChange([]);
      props.onGeneralCommentChange("");
    }
    await props.onReload();
    closeReviewPage(getApprovedMessage(method));
  });

  useEffect(() => {
    // A draft typed after "Discard and approve" cancels the pending discard, so the person is asked again.
    if (discardOnSuccess.current && hasDraftComments(props.drafts, props.generalComment)) {
      discardOnSuccess.current = false;
      setApprovalNeedsDecision(true);
    }
  }, [props.drafts, props.generalComment]);

  useEffect(() => {
    if (!props.isOpen || props.approveRequested !== true) return;
    props.onApproveRequestHandled?.();
    pendingApproval.current = approval.approve;
    if (hasDraftComments(props.drafts, props.generalComment)) setApprovalNeedsDecision(true);
    else void approval.approve();
  }, [props.approveRequested, props.isOpen]);

  if (!props.isOpen) {
    return undefined;
  }

  const close = (): void => {
    setApprovalNeedsDecision(false);
    setSubmitError(undefined);
    pendingApproval.current = undefined;
    discardOnSuccess.current = false;
    props.onClose();
  };

  /** Every approval path comes through here; with a draft it asks first, and never clears one. */
  const startApproval = (action: () => Promise<void>): void => {
    pendingApproval.current = action;
    // After an explicit discard, the person has already answered the question: the drafts stay until this attempt
    // succeeds, and a retry does not ask again.
    if (discardOnSuccess.current || !hasDraftComments(props.drafts, props.generalComment)) {
      void action();
      return;
    }
    setSubmitError(undefined);
    setApprovalNeedsDecision(true);
  };

  const submitReview = async (): Promise<void> => {
    const comments = getSubmittedComments(props.drafts, props.generalComment);
    if (comments.length === 0) return;
    try {
      await submitComments(comments);
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : "The comments were not submitted.");
      return;
    }
    discardOnSuccess.current = false;
    props.onDraftsChange([]);
    props.onGeneralCommentChange("");
    await props.onReload();
    closeReviewPage("Review submitted. You can close this tab.");
  };

  const discardAndApprove = (): void => {
    const action = pendingApproval.current ?? approval.approve;
    discardOnSuccess.current = true;
    setApprovalNeedsDecision(false);
    setSubmitError(undefined);
    void action();
  };

  const keepReviewing = (): void => {
    pendingApproval.current = undefined;
    discardOnSuccess.current = false;
    setApprovalNeedsDecision(false);
    setSubmitError(undefined);
  };

  const guardedApprove = (): void => {
    startApproval(approval.approve);
  };

  const guardedApproveElsewhere = (): void => {
    startApproval(approval.approveElsewhere);
  };

  const guardedRegister = (): void => {
    startApproval(approval.register);
  };

  return (
    <div className="scrim">
      <section
        aria-labelledby={titleId}
        aria-modal="true"
        className="modal"
        onKeyDown={(event) => {
          handleDialogKeyDown(event, close);
        }}
        ref={dialog}
        role="dialog"
        tabIndex={-1}
      >
        {renderModalHeader(close, titleId)}
        {renderReviewCommentField({
          isAsking,
          onAsk: askGeneralComment,
          onChange: props.onGeneralCommentChange,
          value: props.generalComment,
        })}
        <h3 className="label">Draft line comments</h3>
        {props.drafts.length === 0 ? <p className="muted">None.</p> : <DraftCommentList drafts={props.drafts} />}
        {submitError !== undefined && !approvalNeedsDecision ? (
          <p className="note note-deny" role="alert">
            {submitError}
          </p>
        ) : undefined}
        {approvalNeedsDecision ? (
          <div className="note note-ask" role="alert">
            <p>
              <b>You have draft comments.</b>
            </p>
            <p>
              Approving does not submit them. Submitting lets the agent answer; discarding removes them before the
              approval starts.
            </p>
            {submitError === undefined ? undefined : <p>{submitError}</p>}
            <div className="modal-actions">
              <Button onClick={() => void submitReview()} variant="primary">
                Submit comments
              </Button>
              <Button onClick={discardAndApprove}>Discard comments and approve</Button>
              <Button onClick={keepReviewing} variant="quiet">
                Keep reviewing
              </Button>
            </div>
          </div>
        ) : (
          <ReviewActionModalButtons
            drafts={props.drafts}
            generalComment={props.generalComment}
            onApprove={guardedApprove}
            onClose={close}
            onSubmitReview={submitReview}
            review={props.review}
          />
        )}
        <ApprovalPanel
          onApprove={guardedApprove}
          onApproveWithoutPasskey={guardedApproveElsewhere}
          onRegister={guardedRegister}
          onReset={() => {
            discardOnSuccess.current = false;
            approval.reset();
          }}
          state={approval.state}
        />
      </section>
    </div>
  );
};

/**
 * Escape closes the dialog and Tab stays inside it, as a modal dialog's keyboard contract says. Focus moves in when the dialog
 * opens and back to what opened it when it closes (see the effect in the component).
 */
function handleDialogKeyDown(event: KeyboardEvent<HTMLElement>, close: () => void): void {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    close();

    return;
  }

  if (event.key !== "Tab") {
    return;
  }

  const focusable = [
    ...event.currentTarget.querySelectorAll<HTMLElement>(
      'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
    ),
  ];
  const first = focusable.at(0);
  const last = focusable.at(-1);

  if (first === undefined || last === undefined) {
    return;
  }

  const active = document.activeElement;

  if (event.shiftKey && (active === first || active === event.currentTarget)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

function renderModalHeader(onClose: () => void, titleId: string): ReactNode {
  return (
    <div className="modal-head">
      <div>
        <h2 id={titleId}>Finish review</h2>
        <p>Approve the changes, or submit your drafted line comments for the agent.</p>
      </div>
      <Button onClick={onClose} small>
        Close
      </Button>
    </div>
  );
}

type GeneralCommentFieldOptions = {
  isAsking: boolean;
  onAsk: () => Promise<void>;
  onChange: (value: string) => void;
  value: string;
};

function renderReviewCommentField(options: GeneralCommentFieldOptions): ReactNode {
  return (
    <>
      <label className="label" htmlFor="general-comment">
        General comment
      </label>
      <textarea
        className="field"
        id="general-comment"
        onChange={(event) => {
          options.onChange(event.target.value);
        }}
        placeholder="Optional whole-review comment"
        rows={4}
        value={options.value}
      />
      <div className="modal-actions modal-actions-tight">
        <Button
          disabled={options.isAsking}
          onClick={() => {
            void options.onAsk();
          }}
          small
          title="Ask the agent now without submitting the whole review. The agent can answer or change code immediately."
          variant="quiet"
        >
          {options.isAsking ? "Asking…" : "Ask"}
        </Button>
      </div>
    </>
  );
}

function getApprovedMessage(method: ApprovalMethod): string {
  return method === "passkey"
    ? "Review approved with your passkey. You can close this tab."
    : "Review approved and confirmed in your agent session. You can close this tab.";
}

function closeReviewPage(message: string): void {
  window.close();
  window.setTimeout(() => {
    const main = document.createElement("main");

    main.className = "closed-note";
    main.textContent = message;
    document.body.replaceChildren(main);
  }, 150);
}
