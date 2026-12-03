import { Button } from "@web/components/ui/index.js";
import type { DraftComment, ReviewRecord } from "@web/types.js";
import type { FC, ReactNode } from "react";
import { useId } from "react";

import { DraftCommentList } from "./DraftCommentList.js";
import type { DiffStats, FileReviewMetrics } from "./reviewMetrics.js";
import { useGeneralCommentAsk } from "./useGeneralCommentAsk.js";

type ReviewSidebarProps = {
  drafts: DraftComment[];
  files: FileReviewMetrics[];
  generalComment: string;
  globalStats: DiffStats;
  onGeneralCommentChange: (value: string) => void;
  onReload: () => Promise<void>;
  review: ReviewRecord;
};

/**
 * Renders the right rail: the review summary as a definition list, the drafts, and the whole-review comment box. Threads
 * stay on their diff lines.
 */
export const ReviewSidebar: FC<ReviewSidebarProps> = ({
  drafts,
  files,
  generalComment,
  globalStats,
  onGeneralCommentChange,
  onReload,
  review,
}) => {
  const fieldId = useId();
  const { askGeneralComment, isAsking } = useGeneralCommentAsk({ generalComment, onGeneralCommentChange, onReload });

  return (
    <aside aria-label="Review summary" className="rail rail-right">
      <section className="rail-section">
        <h2 className="label">Review summary</h2>
        <dl className="summary">
          {renderSummaryRow("Files", files.length.toString())}
          {renderSummaryRow("Added", `+${globalStats.added.toString()}`, "add")}
          {renderSummaryRow("Deleted", `−${globalStats.deleted.toString()}`, "del")}
          {renderSummaryRow("Drafts", drafts.length.toString())}
          {renderSummaryRow("Messages", getTotalMessageCount(review).toString())}
        </dl>
        <p className="composer-hint">Conversations and replies stay on their diff lines.</p>
      </section>
      <section className="rail-section">
        <h2 className="label">Drafts</h2>
        {drafts.length === 0 ? (
          <p className="muted">No drafts yet. Comment on a line to start one.</p>
        ) : (
          <DraftCommentList drafts={drafts} />
        )}
      </section>
      <section className="rail-section">
        <label className="label" htmlFor={fieldId}>
          General comment
        </label>
        <textarea
          className="field"
          id={fieldId}
          onChange={(event) => {
            onGeneralCommentChange(event.target.value);
          }}
          placeholder="Optional whole-review comment"
          rows={4}
          value={generalComment}
        />
        <div className="rail-actions">
          <span className="muted">Sent with Finish review.</span>
          <Button
            disabled={isAsking || generalComment.trim().length === 0}
            onClick={() => {
              void askGeneralComment();
            }}
            small
            title="Ask the agent now without submitting the whole review. The agent can answer or change code immediately."
          >
            {isAsking ? "Asking…" : "Ask"}
          </Button>
        </div>
      </section>
    </aside>
  );
};

function getTotalMessageCount(review: ReviewRecord): number {
  return review.comments.length + review.resolutions.length;
}

function renderSummaryRow(label: string, value: string, valueClassName?: string): ReactNode {
  return (
    <div key={label}>
      <dt>{label}</dt>
      <dd className={valueClassName}>{value}</dd>
    </div>
  );
}
