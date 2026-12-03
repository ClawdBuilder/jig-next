import { getStatusWords } from "@web/components/reviewLabels.js";
import { Chip, type ChipTone } from "@web/components/ui/Chip.js";
import type { ReviewApproval, ReviewRecord } from "@web/types.js";
import type { FC } from "react";

type ReviewStatusBadgeProps = {
  approval?: ReviewApproval;
  status: ReviewRecord["status"];
};

/**
 * Displays review status consistently across list and detail pages: a chip with the status in words (awaiting review in the
 * ask pair, awaiting agent quiet, approved in the allow pair, abandoned in the deny pair).
 */
export const ReviewStatusBadge: FC<ReviewStatusBadgeProps> = ({ approval, status }) => (
  <Chip tone={getTone(status)}>{getLabel(status, approval)}</Chip>
);

function getLabel(status: ReviewRecord["status"], approval: ReviewApproval | undefined): string {
  if (status !== "approved" || approval === undefined) {
    return getStatusWords(status);
  }

  return approval.method === "passkey" ? "approved · passkey" : "approved · confirmed";
}

function getTone(status: ReviewRecord["status"]): ChipTone {
  switch (status) {
    case "approved":
      return "allow";
    case "abandoned":
      return "deny";
    case "awaiting-agent":
      return "quiet";
    case "awaiting-review":
      return "ask";
  }
}
