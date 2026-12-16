// The Pi extension, put together: Jig's tools are registered when Pi loads it, and everything else waits for
// `session_start`. All state is held by the function Pi calls, in the session it makes, never in the module.
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { createApiConnector } from "@clawdbuilder/jig-api";
import { daemonWatchBackend } from "@clawdbuilder/jig-daemon/watch-client";
import { createGitForgeConnector } from "@clawdbuilder/jig-git-forge";
import { createJiraConnector } from "@clawdbuilder/jig-jira";
import { createLogsConnector } from "@clawdbuilder/jig-logs";
import { createMongoConnector } from "@clawdbuilder/jig-mongo";
import { createOpsConnector } from "@clawdbuilder/jig-ops";
import type { ConnectorModule } from "@clawdbuilder/jig-protocol";
import { createReviewConnector } from "@clawdbuilder/jig-review";
import type { WatchBackendFor } from "@clawdbuilder/jig-runtime";
import type { ManagedSandbox } from "@clawdbuilder/jig-sandbox";
import { createWorkflowConnector } from "@clawdbuilder/jig-workflow";
import { registerJigBash } from "./bash.ts";
import { createToolCallHandler } from "./judge.ts";
import type { HookDeps } from "./judge.ts";
import type { PiContext, PiExtensionApi } from "./pi-types.ts";
import { createToolResultHandler, createTurnEndHandler } from "./results.ts";
import { defaultPiSandbox, startSession } from "./session.ts";
import type { ExtensionSettings, PiSandboxInput, Session } from "./session.ts";
import { registerJigTools, toolCatalog } from "./tools.ts";

export interface JigPiOptions {
    /** Default: this process's environment. */
    env?: NodeJS.ProcessEnv;
    /** Default: `HOME` of the environment. A home given here also moves the default XDG folders under it. */
    home?: string;
    now?: () => Date;
    /** The file Pi loaded the extension from. Default: this module's own file. Tests name the file they pretend to be. */
    selfSource?: string;
    /** Makes the connectors of one session. Default: `git-forge`, `logs`, `jira`, `workflow`, `review`, `mongo`, `api` and `ops`. */
    connectors?: () => ConnectorModule[];
    /** Makes the OS sandbox of one session. Default: jig-sandbox. Tests give one that needs no bwrap. */
    sandbox?: (input: PiSandboxInput) => ManagedSandbox;
    /** Makes the place where one session's background watches are kept. Default: the Jig daemon of its state folder. */
    watches?: WatchBackendFor;
    /** Opens a view-only preview page. Default: the platform's opener. */
    openBrowser?: (url: string) => Promise<boolean>;
    /** How long a question waits. Default: 10 minutes. */
    approvalTimeoutMs?: number;
}

/** Jig's built-in connectors for Pi. `review` is registered in a session only while the OS sandbox is active with a
 *  network that is not "open"; otherwise its calls are refused with the reason. */
export const builtInConnectors = (): ConnectorModule[] => [
    createGitForgeConnector(),
    createLogsConnector(),
    createJiraConnector(),
    createWorkflowConnector(),
    createReviewConnector(),
    createMongoConnector(),
    createApiConnector(),
    createOpsConnector(),
];

function realOf(file: string): string {
    try {
        return realpathSync(file);
    } catch {
        return file;
    }
}

function notify(ctx: PiContext, message: string): void {
    try {
        ctx.ui.notify(message, "error");
    } catch {
        // Nothing more to say it with.
    }
}

export function createJigPiExtension(options: JigPiOptions = {}): (pi: PiExtensionApi) => void {
    return function jigPiExtension(pi: PiExtensionApi): void {
        const env = options.env ?? process.env;
        const settings: ExtensionSettings = {
            env,
            home: options.home ?? (env.HOME || homedir()),
            homeGiven: options.home !== undefined,
            now: options.now ?? (() => new Date()),
            selfSource: realOf(options.selfSource ?? fileURLToPath(import.meta.url)),
            connectors: options.connectors ?? builtInConnectors,
            sandbox: options.sandbox ?? defaultPiSandbox,
            watches: options.watches ?? daemonWatchBackend,
            openBrowser: options.openBrowser,
            approvalTimeoutMs: options.approvalTimeoutMs,
        };
        let session: Session | undefined;
        const deps: HookDeps = { pi, settings, current: () => session };

        registerJigTools(pi, toolCatalog(settings.connectors()), deps.current, settings.now);
        // Pi's own `bash` replaced by Jig's, which runs in the OS sandbox. It is not a runtime tool: `tool_call` judges it.
        registerJigBash(pi, deps.current);

        pi.on("session_start", async (_event, ctx) => {
            const previous = session;
            session = undefined;
            await previous?.stop();
            try {
                session = await startSession(settings, ctx);
            } catch (error) {
                // Without a session every call is blocked, so the person has to hear why.
                const why = error instanceof Error ? error.message : String(error);
                notify(ctx, `Jig could not start, so it blocks every tool call: ${why}`);
            }
            return undefined;
        });
        pi.on("session_shutdown", async () => {
            const ending = session;
            session = undefined;
            await ending?.stop();
            return undefined;
        });
        pi.on("tool_call", createToolCallHandler(deps));
        pi.on("tool_result", createToolResultHandler(deps));
        pi.on("turn_end", createTurnEndHandler(deps));
    };
}
