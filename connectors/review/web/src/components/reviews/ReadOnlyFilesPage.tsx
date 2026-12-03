import { TopBar } from "@web/components/ui/index.js";
import { ReviewFileDiff } from "@web/diff/ReviewFileDiff.js";
import { getReviewFilePath, parseReviewDiff } from "@web/review-file.js";
import type { ReviewRecord } from "@web/types.js";
import type { FC } from "react";
import { useMemo } from "react";

type ReadOnlyFilesPageProps = {
  isActive: boolean;
  review: ReviewRecord;
};

/**
 * Shows a read-only diff snapshot for approved, abandoned, or otherwise inactive reviews.
 */
export const ReadOnlyFilesPage: FC<ReadOnlyFilesPageProps> = ({ isActive, review }) => {
  const files = useMemo(() => parseReviewDiff(review.iterations.at(-1)?.diff ?? ""), [review]);

  return (
    <>
      <TopBar current="files" isActive={isActive} review={review} />
      <main className="view" id="main">
        <header className="view-head">
          <h1 className="view-title">Files</h1>
          <p className="view-meta">{files.length.toString()} changed in the last round, read-only.</p>
        </header>
        <div className="view-body">
          {files.map((file) => (
            <article className="file" key={`${file.prevName ?? ""}-${file.name}`}>
              <div className="file-head">
                <h2 className="file-path" title={getReviewFilePath(file)}>
                  {getReviewFilePath(file)}
                </h2>
              </div>
              <div className="diff-body">
                <ReviewFileDiff file={file} viewType="split" />
              </div>
            </article>
          ))}
        </div>
      </main>
    </>
  );
};
