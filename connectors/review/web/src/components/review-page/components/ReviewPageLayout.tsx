import type { DraftComment, ReviewRecord, ReviewSettings } from "@web/types.js";
import type { FC } from "react";

import { DiffList } from "./DiffList.js";
import { FileExplorer } from "./FileExplorer.js";
import type { DiffStats, FileReviewMetrics } from "./reviewMetrics.js";
import { ReviewSidebar } from "./ReviewSidebar.js";

type ReviewPageLayoutProps = {
  addDraft: (draft: DraftComment) => void;
  askDraft: (draft: DraftComment) => Promise<void>;
  drafts: DraftComment[];
  fileMetrics: FileReviewMetrics[];
  generalComment: string;
  globalStats: DiffStats;
  onGeneralCommentChange: (value: string) => void;
  onReload: () => Promise<void>;
  removeDraft: (draftId: string) => void;
  review: ReviewRecord;
  updateDraft: (draft: DraftComment) => void;
  viewed: {
    count: number;
    isViewed: (filePath: string) => boolean;
    setViewed: (filePath: string, isViewed: boolean) => void;
  };
  viewType: ReviewSettings["diffView"];
};

/**
 * Renders the three-column review workspace: the file tree on the left, the files, and the summary on the right.
 */
export const ReviewPageLayout: FC<ReviewPageLayoutProps> = ({
  addDraft,
  askDraft,
  drafts,
  fileMetrics,
  generalComment,
  globalStats,
  onGeneralCommentChange,
  onReload,
  removeDraft,
  review,
  updateDraft,
  viewed,
  viewType,
}) => (
  <div className="workspace">
    <FileExplorer
      files={fileMetrics}
      isViewed={viewed.isViewed}
      onViewedChange={viewed.setViewed}
      viewedCount={viewed.count}
    />
    <div className="files-col" id="files" tabIndex={-1}>
      {fileMetrics.length === 0 ? (
        <p className="empty">This round has no changed files.</p>
      ) : (
        <DiffList
          drafts={drafts}
          files={fileMetrics}
          isViewed={viewed.isViewed}
          onAddDraft={addDraft}
          onAskDraft={askDraft}
          onRemoveDraft={removeDraft}
          onUpdateDraft={updateDraft}
          onViewedChange={viewed.setViewed}
          review={review}
          viewType={viewType}
        />
      )}
    </div>
    <ReviewSidebar
      drafts={drafts}
      files={fileMetrics}
      generalComment={generalComment}
      globalStats={globalStats}
      onGeneralCommentChange={onGeneralCommentChange}
      onReload={onReload}
      review={review}
    />
  </div>
);
