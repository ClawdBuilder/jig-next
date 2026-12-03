import { getReviewLabel, getRoundNumber } from "@web/components/reviewLabels.js";
import { ReviewStatusBadge } from "@web/components/reviews/components/ReviewStatusBadge.js";
import type { ReviewRecord } from "@web/types.js";
import type { FC, ReactNode } from "react";
import { useEffect, useRef } from "react";

import { Chip } from "./Chip.js";

export type NavPage = "conversation" | "files" | "reviews" | "settings";

type TopBarProps = {
  /** Controls at the right of the bar (the review page's layout, Finish review and Approve). */
  actions?: ReactNode;
  /** The review the Files and Conversation links go to when this page shows none (the Reviews and Settings pages). */
  activeReviewId?: string;
  current: NavPage;
  /** Whether the shown review is the one the agent is waiting on; the others are read-only. */
  isActive?: boolean;
  /** A line under the bar, for what a person needs to know before acting. */
  note?: ReactNode;
  review?: ReviewRecord;
  /** Where the "skip to the content" link goes; the first thing the keyboard reaches. */
  skipTarget?: string;
};

/**
 * The sticky top bar every page shares: the Jig wordmark, and for a review its folder tab (what is reviewed), round and
 * status, then links to the pages with the current one marked. Its height is published as `--topbar-h`, which the rails and
 * the file headers stick below, so nothing slides over it.
 */
export const TopBar: FC<TopBarProps> = ({
  actions,
  activeReviewId,
  current,
  isActive = true,
  note,
  review,
  skipTarget = "#main",
}) => {
  const bar = useRef<HTMLElement>(null);
  const reviewId = review?.id ?? activeReviewId;

  useEffect(() => {
    const element = bar.current;

    if (element === null) {
      return undefined;
    }

    const publish = (): void => {
      document.documentElement.style.setProperty("--topbar-h", `${element.offsetHeight.toString()}px`);
    };

    publish();

    if (typeof ResizeObserver === "undefined") {
      return undefined;
    }

    const observer = new ResizeObserver(publish);

    observer.observe(element);

    return (): void => {
      observer.disconnect();
    };
  }, []);

  return (
    <>
      <a className="skip" href={skipTarget}>
        Skip to the content
      </a>
    <header className="topbar" data-kind={review === undefined ? "plain" : "review"} ref={bar}>
      <div className="topbar-main">
        <div className="topbar-ident">
          <a className="brand" href="/reviews">
            <span className="wordmark">Jig</span>
            <span className="brand-sub">review</span>
          </a>
          {review === undefined ? undefined : (
            <>
              <p className="folder-tab" title={getReviewLabel(review)}>
                {getReviewLabel(review)}
              </p>
              <span className="round">
                round <b className="num">{getRoundNumber(review).toString()}</b>
              </span>
              <ReviewStatusBadge approval={review.approval} status={review.status} />
              {isActive ? undefined : <Chip tone="quiet">read-only</Chip>}
            </>
          )}
          <nav aria-label="Review pages" className="nav">
            {reviewId === undefined ? undefined : (
              <>
                <a aria-current={current === "files" ? "page" : undefined} href={`/review/${encodeURIComponent(reviewId)}/files`}>
                  Files
                </a>
                <a
                  aria-current={current === "conversation" ? "page" : undefined}
                  href={`/review/${encodeURIComponent(reviewId)}/conversation`}
                >
                  Conversation
                </a>
              </>
            )}
            <a aria-current={current === "reviews" ? "page" : undefined} href="/reviews">
              Reviews
            </a>
            <a aria-current={current === "settings" ? "page" : undefined} href="/settings">
              Settings
            </a>
          </nav>
        </div>
        {actions === undefined ? undefined : <div className="topbar-actions">{actions}</div>}
      </div>
      {note === undefined ? undefined : <p className="topbar-note">{note}</p>}
    </header>
    </>
  );
};
