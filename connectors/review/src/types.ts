// The records the review store keeps and the page shows. The web page imports these types, and nothing else from this
// folder, so the page and the server cannot drift apart. A field the page does not read may still be added here.

export type ReviewStatus = "awaiting-review" | "awaiting-agent" | "approved" | "abandoned";

/** "branch": everything since the branch left its mainline, committed or not; "staged" and "unstaged" as git says them. */
export type ReviewFileScope = "branch" | "staged" | "unstaged";

/** The person's page settings, kept in `<stateDir>/review/settings.json`. */
export type ReviewSettings = {
    diffView: "split" | "unified";
    /** The person's saved page theme. */
    theme: "system" | "light" | "dark";
};

export type ReviewComment = {
    id: string;
    body: string;
    filePath?: string;
    line?: number;
    /** The last line of a range of lines the comment covers, on the same side, after `line`; absent for one line. */
    endLine?: number;
    side?: "old" | "new";
    status: "submitted" | "resolved" | "answered";
    createdAt: string;
    submittedAt?: string;
    resolutionId?: string;
    /** When the comment was handed to the agent in a `review start` result. */
    reportedAt?: string;
};

export type ReviewResolutionLocation = {
    body?: string;
    filePath: string;
    line: number;
    side?: "old" | "new";
};

export type ReviewResolution = {
    id: string;
    commentIds: string[];
    kind: "fixed" | "answered" | "wont-fix";
    summary: string;
    beforeAfter?: string;
    addressedLocations?: ReviewResolutionLocation[];
    createdAt: string;
};

export type ReviewIteration = {
    id: number;
    createdAt: string;
    diff: string;
    diffHash: string;
    submittedCommentIds: string[];
    resolutionIds: string[];
};

/** How an approval was given. Only "passkey" is ever written by this connector: a verified WebAuthn assertion. "confirm"
 *  names an approval the person gave in the agent session, which the protocol event allows for other publishers. */
export type ApprovalMethod = "passkey" | "confirm";

/** What approving a review left behind. Written by the connector only, in a folder the agent's file tools cannot write. */
export type ReviewApproval = {
    method: ApprovalMethod;
    at: string;
    /** The passkey's SHA-256 fingerprint (hex). */
    fingerprint?: string;
};

/** One repository a review covers. */
export type ReviewRepo = {
    /** The repository's top folder, absolute and real. */
    root: string;
    /** How the review names it: the folder name, or a longer path when two share one. */
    name: string;
    /** The full commit of HEAD when the round was made; absent in a repository with no commit. */
    head?: string;
};

export type ReviewRecord = {
    id: string;
    /** What the page shows after "HEAD": the commit for one repository, else the ticket or "workspace". */
    headSha: string;
    /** Every reviewed repository's commit ("name@sha, ..."), when there is more than one. */
    heads?: string;
    fileScope: ReviewFileScope;
    /** The path the review was limited to, relative to each repository. */
    folder?: string;
    /** The ticket whose bound repositories the review covers. */
    ticket?: string;
    repos: ReviewRepo[];
    status: ReviewStatus;
    createdAt: string;
    updatedAt: string;
    approvedAt?: string;
    /** How and when the approval was given. Present exactly when the status is "approved". */
    approval?: ReviewApproval;
    /** Repository root -> full commit the approval vouches for: a branch review of a clean tree whose diff was unchanged. */
    covered?: Record<string, string>;
    /** Set when Approve was pressed in the page without a passkey: pending confirmation in the agent session. It approves
     *  nothing. */
    pageApprovedAt?: string;
    comments: ReviewComment[];
    resolutions: ReviewResolution[];
    iterations: ReviewIteration[];
};

/** What the page may know about a registered passkey: never the key itself. The fingerprint names it. */
export type PasskeySummary = {
    /** SHA-256 of the public key, as 64 lowercase hex digits. */
    fingerprint: string;
    algorithm: "ES256" | "RS256";
    createdAt: string;
    lastUsedAt?: string;
};
