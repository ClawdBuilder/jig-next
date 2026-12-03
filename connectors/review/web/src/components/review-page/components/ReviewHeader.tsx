import { Button, TopBar } from "@web/components/ui/index.js";
import type { DraftComment, ReviewRecord, ReviewSettings } from "@web/types.js";
import type { FC } from "react";

type ReviewHeaderProps = {
  draftCount?: number;
  drafts: DraftComment[];
  onApprove: () => void;
  onOpenActions: () => void;
  onViewTypeChange: (viewType: ReviewSettings["diffView"]) => void;
  review: ReviewRecord;
  viewType: ReviewSettings["diffView"];
};

/** Why Approve is not available, in words the person can see; undefined when it is. */
export function approvalIssue(review: ReviewRecord): string | undefined {
  if (review.status === "approved") return "Approved already; there is nothing left to approve.";
  if (review.status === "awaiting-agent")
    return "Waiting for the agent to answer the comments; approve after it replies.";
  if (review.status === "abandoned") return "This review was abandoned; there is nothing to approve.";
  if (review.pageApprovedAt !== undefined)
    return "Approve was pressed without a passkey; it is finished in your agent session.";
  return undefined;
}

/**
 * Renders the review's top bar: its identity and status, the pages, the diff view toggle and the combined review actions.
 */
export const ReviewHeader: FC<ReviewHeaderProps> = ({
  draftCount,
  drafts,
  onApprove,
  onOpenActions,
  onViewTypeChange,
  review,
  viewType,
}) => {
  const issue = approvalIssue(review);
  const count = draftCount ?? drafts.length;

  return (
    <TopBar
      actions={
        <>
          <div aria-label="Diff view" className="segmented" role="group">
            <button
              aria-pressed={viewType === "split"}
              onClick={() => {
                onViewTypeChange("split");
              }}
              type="button"
            >
              Split
            </button>
            <button
              aria-pressed={viewType === "unified"}
              onClick={() => {
                onViewTypeChange("unified");
              }}
              type="button"
            >
              Unified
            </button>
          </div>
          <Button
            disabled={review.status === "approved" || review.status === "awaiting-agent"}
            onClick={onOpenActions}
          >
            Finish review{count === 0 ? "" : ` (${count.toString()})`}
          </Button>
          <Button
            disabled={issue !== undefined}
            onClick={onApprove}
            title="Approve with your passkey, or in your agent session if you have none"
            variant="approve"
          >
            Approve{count === 0 ? "" : ` (${count.toString()})`}
          </Button>
        </>
      }
      current="files"
      note={issue}
      review={review}
      skipTarget="#files"
    />
  );
};
