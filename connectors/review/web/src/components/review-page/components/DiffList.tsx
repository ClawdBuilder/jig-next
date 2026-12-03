import type { DraftComment, ReviewRecord, ReviewSettings } from "@web/types.js";
import type { FC } from "react";

import { DiffFile } from "./DiffFile.js";
import type { FileReviewMetrics } from "./reviewMetrics.js";

type DiffListProps = {
  drafts: DraftComment[];
  files: FileReviewMetrics[];
  isViewed: (filePath: string) => boolean;
  onAddDraft: (comment: DraftComment) => void;
  onAskDraft: (comment: DraftComment) => Promise<void>;
  onRemoveDraft: (draftId: string) => void;
  onUpdateDraft: (draft: DraftComment) => void;
  onViewedChange: (filePath: string, isViewed: boolean) => void;
  review: ReviewRecord;
  viewType: ReviewSettings["diffView"];
};

/**
 * Renders all changed files in the active review iteration, in the order the file tree lists them.
 */
export const DiffList: FC<DiffListProps> = ({
  drafts,
  files,
  isViewed,
  onAddDraft,
  onAskDraft,
  onRemoveDraft,
  onUpdateDraft,
  onViewedChange,
  review,
  viewType,
}) => (
  <div>
    {files.map((metrics) => (
      <DiffFile
        drafts={drafts}
        isViewed={isViewed(metrics.filePath)}
        key={`${metrics.file.prevName ?? ""}-${metrics.file.name}`}
        metrics={metrics}
        onAddDraft={onAddDraft}
        onAskDraft={onAskDraft}
        onRemoveDraft={onRemoveDraft}
        onUpdateDraft={onUpdateDraft}
        onViewedChange={onViewedChange}
        review={review}
        viewType={viewType}
      />
    ))}
  </div>
);
