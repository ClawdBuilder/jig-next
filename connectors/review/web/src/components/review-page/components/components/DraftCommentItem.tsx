import type { DraftComment } from "@web/types.js";
import type { FC } from "react";

import { parseSuggestions } from "../suggestions.js";

type DraftCommentItemProps = {
  draft: DraftComment;
};

/**
 * Renders one draft review comment in passive draft summaries: where it is (mono) and what it says (prose). A suggestion
 * block is named, not shown: its before/after diff is in the thread on the line.
 */
export const DraftCommentItem: FC<DraftCommentItemProps> = ({ draft }) => (
  <li className="draft-item">
    <span className="draft-where">
      {draft.filePath ?? "General"}
      {draft.line === undefined ? "" : `:${draft.line.toString()}`}
      {draft.line === undefined || draft.endLine === undefined ? "" : `–${draft.endLine.toString()}`}
    </span>
    {parseSuggestions(draft.body).map((segment, index) =>
      segment.kind === "text" ? (
        <p className="draft-body" key={`text-${index.toString()}`}>
          {segment.text}
        </p>
      ) : (
        <p className="draft-note" key={`suggestion-${index.toString()}`}>
          Suggested change · {segment.lines.length.toString()} {segment.lines.length === 1 ? "line" : "lines"}
        </p>
      ),
    )}
  </li>
);
