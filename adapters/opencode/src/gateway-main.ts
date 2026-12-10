// The gateway the OpenCode plugin ships: `packages/gateway`, with Jig's own connectors built in, bundled to
// `dist/jig-gateway.mjs`. This is the one file of the adapter that may name the gateway, a connector or jig-sandbox's
// managed provider and proxy, and no other file imports it, so the plugin never takes them on.
//
// Before it serves MCP it starts jig-sandbox for this session's folder, so that `workflow test` runs in the same OS
// sandbox as OpenCode's shells. `review` is built in only while that sandbox is active with a network that is not
// "open": its page approves with buttons, and the sandbox is what keeps a command off this machine's loopback. "Look in
// browser" only shows the preview here, always (`lookApproval: false`): OpenCode's codemode and an allowed browser MCP
// server still reach loopback outside any sandbox, so the person answers in OpenCode's form.
import { createApiConnector } from "@clawdbuilder/jig-api";
import { createGitForgeConnector } from "@clawdbuilder/jig-git-forge";
import { createJiraConnector } from "@clawdbuilder/jig-jira";
import { createLogsConnector } from "@clawdbuilder/jig-logs";
import { runGatewayMain } from "@clawdbuilder/jig-gateway";
import { createMongoConnector } from "@clawdbuilder/jig-mongo";
import { createOpsConnector } from "@clawdbuilder/jig-ops";
import { loadPolicyConfig, readRolePolicy, resolveConfigFile, stateDir } from "@clawdbuilder/jig-policy";
import type { ConnectorModule } from "@clawdbuilder/jig-protocol";
import { createReviewConnector } from "@clawdbuilder/jig-review";
import { createSandbox } from "@clawdbuilder/jig-sandbox";
import { startSandboxProxy } from "@clawdbuilder/jig-sandbox/proxy";
import { createWorkflowConnector } from "@clawdbuilder/jig-workflow";
import { homedir } from "node:os";
import { opencodeConfigDir, opencodeDataDir, opencodeProtectedPaths, opencodeStateDir } from "./paths.ts";

const connectors = [
    createGitForgeConnector(),
    createLogsConnector(),
    createJiraConnector(),
    createWorkflowConnector(),
    createMongoConnector(),
    createApiConnector(),
    createOpsConnector(),
];

/** Starts the OS sandbox for the session's folder, and says whether `review` may run beside it. */
async function prepare({ cwd, configDir }: { cwd: string; configDir?: string }) {
    const env = process.env;
    const home = env.HOME || homedir();
    const resolved = resolveConfigFile({ ...(configDir === undefined ? {} : { explicitDir: configDir }), env });
    const config = loadPolicyConfig({ file: resolved.file });
    const notes: string[] = [];
    const extra: ConnectorModule[] = [];
    if (!config.sandbox.enabled) {
        notes.push("review is not offered: it needs Jig's OS sandbox, and sandbox.enabled is false in jig.json");
        return { notes };
    }
    const dirs = {
        configDir: opencodeConfigDir(env, home),
        dataDir: opencodeDataDir(env, home),
        stateDir: opencodeStateDir(env, home),
    };
    const role = readRolePolicy(env);
    const sandbox = createSandbox({
        sessionRoot: cwd,
        home,
        env,
        config,
        configDir: resolved.dir,
        stateDir: stateDir(env),
        extraProtectedPaths: opencodeProtectedPaths({
            ...dirs,
            cwd,
            home,
            ...(env.OPENCODE_DB === undefined ? {} : { database: env.OPENCODE_DB }),
        }),
        forbiddenRootContains: Object.values(dirs),
        roleReadOnly: role.kind === "unreadable" || (role.kind === "policy" && !role.policy.writes),
        proxyLauncher: { start: (options) => startSandboxProxy(options) },
    });
    await sandbox.whenReady();
    if (!sandbox.active) {
        notes.push(`review is not offered: Jig's OS sandbox is not active (${sandbox.note ?? "it did not start"})`);
    } else if (sandbox.effectiveMode === "open") {
        notes.push('review is not offered: the sandbox network is "open", so a command could reach the review page');
    } else {
        extra.push(createReviewConnector());
    }
    return { connectors: extra, sandbox, onStop: () => sandbox.stop(), notes };
}

runGatewayMain(process.argv.slice(2), { connectors, lookApproval: false, prepare }).catch((error: unknown) => {
    process.stderr.write(`jig-gateway: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
});
