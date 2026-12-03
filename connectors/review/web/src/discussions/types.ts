import type { DraftComment, ReviewComment, ReviewResolution } from "@web/types.js";

export type ThreadResolution = {
  body?: string;
  resolution: ReviewResolution;
};

export type ReviewThread = {
  current: {
    comments: ReviewComment[];
    drafts: DraftComment[];
    resolutions: ThreadResolution[];
  };
  defaultCollapsed: boolean;
  /** The last line of a range, after `line`; the thread sits under it. Absent for a thread on one line. */
  endLine?: number;
  filePath: string;
  isAgentAnswering: boolean;
  /** The first line the thread covers. */
  line: number;
  side: "old" | "new";
};

/** Threads of one file, keyed by `getThreadKey`: the side and the line the thread sits under. */
export type ReviewThreadMap = Map<string, ReviewThread>;
