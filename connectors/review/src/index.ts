// @clawdbuilder/jig-review: Jig's `review` tool, which shows the agent's change to the person in a local browser page,
// hands their line comments to the agent round by round, and records an approval only from their passkey. It knows no agent.
// Every public name is listed here; there is no `export *`, so adding to the surface is a line in this file.
export { validateReviewSection } from "./config.ts";
export type { ReviewSection } from "./config.ts";
export { createReviewConnector, REVIEW_VERSION } from "./connector.ts";
export type { ReviewConnectorOptions } from "./connector.ts";
export { browserCommand, openBrowserUrl } from "./opener.ts";
export type { OpenerOptions } from "./opener.ts";
export type { Opener } from "./session.ts";
export { ACTION_NAMES, TOOL_NAME } from "./schema.ts";
export type { Action } from "./schema.ts";
export type {
    ApprovalMethod,
    PasskeySummary,
    ReviewComment,
    ReviewFileScope,
    ReviewRecord,
    ReviewRepo,
    ReviewResolution,
    ReviewSettings,
    ReviewStatus,
} from "./types.ts";
