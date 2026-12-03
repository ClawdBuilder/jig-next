import { TopBar } from "@web/components/ui/index.js";
import type { ReviewRecord } from "@web/types.js";
import type { FC, ReactNode } from "react";

import { ReviewListItem } from "./components/ReviewListItem.js";

type ReviewListPageProps = {
  activeReviewId?: string;
  reviews: ReviewRecord[];
};

/**
 * Lists persisted reviews so users can open the active one to continue working, or inspect approved and abandoned records
 * read-only. The active review comes first.
 */
export const ReviewListPage: FC<ReviewListPageProps> = ({ activeReviewId, reviews }) => {
  const active = reviews.filter((review) => review.id === activeReviewId);
  const earlier = reviews.filter((review) => review.id !== activeReviewId);

  return (
    <>
      <TopBar activeReviewId={activeReviewId} current="reviews" />
      <main className="view" id="main">
        <header className="view-head">
          <h1 className="view-title">Reviews</h1>
          <p className="view-meta">
            Open the active review to continue working, or inspect approved and abandoned records read-only.
          </p>
        </header>
        {reviews.length === 0 ? (
          <p className="empty">No reviews found.</p>
        ) : (
          <>
            <dl className="tally">
              <div>
                <dt>Reviews</dt>
                <dd>{reviews.length.toString()}</dd>
              </div>
              <div>
                <dt>Active</dt>
                <dd>{active.length.toString()}</dd>
              </div>
            </dl>
            {renderGroup("Active", active, activeReviewId)}
            {renderGroup("Earlier", earlier, activeReviewId)}
          </>
        )}
      </main>
    </>
  );
};

function renderGroup(title: string, reviews: ReviewRecord[], activeReviewId: string | undefined): ReactNode {
  if (reviews.length === 0) {
    return undefined;
  }

  return (
    <section aria-label={title} className="group">
      <h2 className="group-title label">{title}</h2>
      <ul className="rows">
        {reviews.map((review) => (
          <ReviewListItem isActive={review.id === activeReviewId} key={review.id} review={review} />
        ))}
      </ul>
    </section>
  );
}
