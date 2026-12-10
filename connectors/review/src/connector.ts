// The connector as data: the `review` tool, the `review` section of jig.json, the skill, and at registration the guard on
// `<stateDir>/review`, where reviews, settings and passkeys live. One call to the factory makes one connector for one
// runtime: its review session (the open review and its local page) belongs to the runtime it was registered with.
import { stateDir as defaultStateDir } from "@clawdbuilder/jig-policy";
import type { ConnectorModule, ConnectorSectionSpec, JigApi } from "@clawdbuilder/jig-protocol";
import { fileURLToPath } from "node:url";
import { SECTION, validateReviewSection } from "./config.ts";
import { systemOpener } from "./opener.ts";
import { ReviewSession } from "./session.ts";
import type { Opener } from "./session.ts";
import { reviewDir } from "./store.ts";
import { createReviewTool } from "./tool.ts";
import type { Registered } from "./tool.ts";

export const REVIEW_VERSION = "0.2.0-beta.1";

const HEARTBEAT_MS = 15_000;
const PAGE_GONE_MS = 60_000;

export interface ReviewConnectorOptions {
    /** Opens the page in the person's browser. Default: the platform's opener. A test gives its own, so no browser opens. */
    opener?: Opener;
    /** How often a waiting `start` says it is still waiting. Default 15 seconds. */
    heartbeatMs?: number;
    /** How long every page may stay closed before a waiting `start` says the person closed it. Default one minute. */
    pageGoneMs?: number;
    now?: () => Date;
}

const reviewSection: ConnectorSectionSpec = { name: SECTION, validate: validateReviewSection };

export function createReviewConnector(options: ReviewConnectorOptions = {}): ConnectorModule {
    let registered: Registered | undefined;
    const given = (): Registered => {
        if (registered === undefined) throw new Error("review: the connector is not registered with a Jig runtime");
        return registered;
    };
    return {
        name: "review",
        version: REVIEW_VERSION,
        tools: [createReviewTool(given)],
        sections: [reviewSection],
        skillsDir: fileURLToPath(new URL("../skills", import.meta.url)),
        register(api: JigApi) {
            // A second runtime would show its reviews through the first one's page and passkeys.
            if (registered !== undefined && registered.jig !== api) {
                throw new Error("review: make one connector for each runtime with createReviewConnector()");
            }
            if (registered !== undefined) return;
            const stateDir = api.stateDir ?? defaultStateDir(process.env);
            const session = new ReviewSession({
                jig: () => api,
                stateDir,
                now: options.now ?? (() => new Date()),
                pageGoneMs: options.pageGoneMs ?? PAGE_GONE_MS,
            });
            registered = {
                jig: api,
                env: {
                    session,
                    stateDir,
                    opener: options.opener ?? systemOpener(),
                    heartbeatMs: options.heartbeatMs ?? HEARTBEAT_MS,
                },
            };
            // An approval is worth something only if the agent's file tools cannot write one, nor add a passkey.
            api.config.addProtectedPaths({ guarded: [reviewDir(stateDir)] });
        },
    };
}
