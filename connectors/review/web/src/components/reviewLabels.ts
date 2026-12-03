import type { ReviewRecord } from "@web/types.js";

type ReviewStatus = ReviewRecord["status"];

const COMMIT = /^[0-9a-f]{7,40}$/i;

/** A commit shortened to seven characters; anything that is not a commit (a ticket, "workspace") as it is. */
export function shortHead(head: string): string {
  return COMMIT.test(head) ? head.slice(0, 7) : head;
}

/**
 * What a review is about, for the folder tab: the ticket key when the review has one, else the repository and its short
 * head ("orders-api @ a1b2c3d"), else the repositories' names, else what the server calls the head.
 */
export function getReviewLabel(review: ReviewRecord): string {
  const ticket = review.ticket?.trim();

  if (ticket !== undefined && ticket !== "") {
    return ticket;
  }

  const [only] = review.repos;

  if (review.repos.length === 1 && only !== undefined) {
    return `${only.name} @ ${shortHead(only.head ?? review.headSha)}`;
  }

  if (review.repos.length > 1) {
    return review.repos.map((repo) => repo.name).join(", ");
  }

  return shortHead(review.headSha);
}

/** The round the review is in: how many diffs it has shown, and at least the first. */
export function getRoundNumber(review: ReviewRecord): number {
  return Math.max(1, review.iterations.at(-1)?.id ?? review.iterations.length);
}

/** The words of a review's status, as the chip says them. */
export function getStatusWords(status: ReviewStatus): string {
  return status.replace("-", " ");
}
