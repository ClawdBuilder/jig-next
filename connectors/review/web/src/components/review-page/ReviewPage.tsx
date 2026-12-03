import type { ReviewFile } from "@web/review-file.js";
import type { DraftComment, ReviewRecord, ReviewSettings } from "@web/types.js";
import type { FC } from "react";
import { useMemo, useState } from "react";

import { ReviewActionModal } from "./components/ReviewActionModal.js";
import { ReviewHeader } from "./components/ReviewHeader.js";
import { ReviewPageLayout } from "./components/ReviewPageLayout.js";
import { useViewedFiles } from "./components/useViewedFiles.js";
import { useReviewPageState } from "./useReviewPageState.js";

type DraftsChangeHandler = (
  drafts: DraftComment[] | ((current: DraftComment[]) => DraftComment[]),
) => void;

type ReviewPageProps = {
  drafts: DraftComment[];
  files: ReviewFile[];
  generalComment: string;
  onDraftsChange: DraftsChangeHandler;
  onGeneralCommentChange: (value: string) => void;
  onReload: () => Promise<void>;
  review: ReviewRecord;
  settings: ReviewSettings;
};

/**
 * Renders the full review page layout.
 */
export const ReviewPage: FC<ReviewPageProps> = ({
  drafts,
  files,
  generalComment,
  onDraftsChange,
  onGeneralCommentChange,
  onReload,
  review,
  settings,
}) => {
  const [approvalRequested, setApprovalRequested] = useState(false);
  const state = useReviewPageState({
    drafts,
    files,
    onDraftsChange,
    onReload,
    review,
    settings,
  });
  const paths = useMemo(() => state.fileMetrics.map((metrics) => metrics.filePath), [state.fileMetrics]);
  // Viewed marks belong to this round's diff: the next round has another hash and starts with none.
  const viewed = useViewedFiles(review.id, review.iterations.at(-1)?.diffHash ?? "", paths);

  const openActionModal = (): void => {
    setApprovalRequested(false);
    state.setIsActionModalOpen(true);
  };

  const requestApproval = (): void => {
    setApprovalRequested(true);
    state.setIsActionModalOpen(true);
  };

  const closeActionModal = (): void => {
    setApprovalRequested(false);
    state.setIsActionModalOpen(false);
  };

  return (
    <>
      <ReviewHeader
        draftCount={drafts.length + (generalComment.trim() === "" ? 0 : 1)}
        drafts={drafts}
        onApprove={requestApproval}
        onOpenActions={openActionModal}
        onViewTypeChange={state.changeViewType}
        review={review}
        viewType={state.viewType}
      />
      <main>
        <ReviewPageLayout
          addDraft={state.addDraft}
          askDraft={state.askDraft}
          drafts={drafts}
          fileMetrics={state.fileMetrics}
          generalComment={generalComment}
          globalStats={state.globalStats}
          onGeneralCommentChange={onGeneralCommentChange}
          onReload={onReload}
          removeDraft={state.removeDraft}
          review={review}
          updateDraft={state.updateDraft}
          viewed={viewed}
          viewType={state.viewType}
        />
      </main>
      <ReviewActionModal
        approveRequested={approvalRequested}
        drafts={drafts}
        generalComment={generalComment}
        isOpen={state.isActionModalOpen}
        onApproveRequestHandled={() => {
          setApprovalRequested(false);
        }}
        onClose={closeActionModal}
        onDraftsChange={(nextDrafts) => {
          onDraftsChange(nextDrafts);
        }}
        onGeneralCommentChange={onGeneralCommentChange}
        onReload={onReload}
        review={review}
      />
    </>
  );
};
