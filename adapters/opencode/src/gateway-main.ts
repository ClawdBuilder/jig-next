// The gateway the OpenCode plugin ships: `packages/gateway`, with Jig's own connectors built in, bundled to
// `dist/jig-gateway.mjs`. This is the one file of the adapter that may name the gateway or a connector, and no other
// file imports it, so the plugin never takes them on.
//
// The review connector is not built in yet: its browser page approves with buttons, and OpenCode has no OS sandbox to
// keep a command off this machine's loopback. For the same reason "Look in browser" only shows the preview here
// (`lookApproval: false`), and the person answers in OpenCode's form.
import { createGitForgeConnector } from "@clawdbuilder/jig-git-forge";
import { createJiraConnector } from "@clawdbuilder/jig-jira";
import { createLogsConnector } from "@clawdbuilder/jig-logs";
import { runGatewayMain } from "@clawdbuilder/jig-gateway";
import { createWorkflowConnector } from "@clawdbuilder/jig-workflow";

const connectors = [createGitForgeConnector(), createLogsConnector(), createJiraConnector(), createWorkflowConnector()];

runGatewayMain(process.argv.slice(2), { connectors, lookApproval: false }).catch((error: unknown) => {
    process.stderr.write(`jig-gateway: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
});
