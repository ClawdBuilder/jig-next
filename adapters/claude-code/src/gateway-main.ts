// The gateway the Claude Code plugin ships: `packages/gateway`, with Jig's own connectors built in. It is bundled to
// `dist/jig-gateway.mjs`. This is the one file of the adapter that may name the gateway or a connector, and no other
// file imports it, so the hook never takes them on. Background watches are kept by the Jig daemon, over its client.
import { createApiConnector } from "@clawdbuilder/jig-api";
import { daemonWatchBackend } from "@clawdbuilder/jig-daemon/watch-client";
import { createGitForgeConnector } from "@clawdbuilder/jig-git-forge";
import { createJiraConnector } from "@clawdbuilder/jig-jira";
import { createLogsConnector } from "@clawdbuilder/jig-logs";
import { runGatewayMain } from "@clawdbuilder/jig-gateway";
import { createMongoConnector } from "@clawdbuilder/jig-mongo";
import { createOpsConnector } from "@clawdbuilder/jig-ops";
import { createReviewConnector } from "@clawdbuilder/jig-review";
import { createWorkflowConnector } from "@clawdbuilder/jig-workflow";

const connectors = [
    createGitForgeConnector(),
    createLogsConnector(),
    createJiraConnector(),
    createWorkflowConnector(),
    createReviewConnector(),
    createMongoConnector(),
    createApiConnector(),
    createOpsConnector(),
];

runGatewayMain(process.argv.slice(2), { connectors, watches: daemonWatchBackend }).catch((error: unknown) => {
    process.stderr.write(`jig-gateway: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
});
