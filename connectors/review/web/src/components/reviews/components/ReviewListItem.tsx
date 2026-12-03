import { getReviewLabel, shortHead } from "@web/components/reviewLabels.js";
import { Chip } from "@web/components/ui/index.js";
import type { ReviewRecord } from "@web/types.js";
import type { FC } from "react";

import { ReviewStatusBadge } from "./ReviewStatusBadge.js";

type ReviewListItemProps = {
  isActive: boolean;
  review: ReviewRecord;
};

/**
 * Renders one review record in the review index: what it is about, its status in words, and a line of counts.
 */
export const ReviewListItem: FC<ReviewListItemProps> = ({ isActive, review }) => (
  <li>
    <a className="row" href={`/review/${encodeURIComponent(review.id)}/conversation`}>
      <div>
        <div className="row-title">
          <code>{getReviewLabel(review)}</code>
          <ReviewStatusBadge approval={review.approval} status={review.status} />
          {isActive ? <Chip tone="quiet">active</Chip> : <Chip tone="quiet">read-only</Chip>}
        </div>
        <div className="row-detail">
          <span>{review.comments.length.toString()} comments</span>
          <span>{review.resolutions.length.toString()} agent responses</span>
          <span>{review.iterations.length.toString()} iterations</span>
          <span>{review.fileScope}</span>
        </div>
      </div>
      <div className="row-side">
        <div>Updated {formatDateTime(review.updatedAt)}</div>
        <div>
          HEAD <code>{shortHead(review.headSha)}</code>
        </div>
      </div>
    </a>
  </li>
);

function formatDateTime(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date(value));
}
