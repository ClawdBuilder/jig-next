// Jig's OpenCode plugin: `{ id: "jig", setup(ctx) }`. In `setup` it pins Jig's MCP server, then hooks every tool call
// before it runs and after, every permission question, and every shell that starts, which it hands to `jig-sh` to run
// in the OS sandbox. It loads only the policy engine and the pure part of jig-sandbox: no runtime, no gateway, no MCP
// and no network. Anything that stops a call from being judged blocks it.
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { createRedactor, loadPolicyConfig, resolveConfigFile } from "@clawdbuilder/jig-policy";
import { JIG_SERVER_NAME, jigServerEntry } from "../mcp-entry.ts";
import { guardCall, Refusal, tightenPermission } from "./guard.ts";
import type { GuardSettings } from "./guard.ts";
import type { OpenCodePlugin, OpenCodePluginContext, ToolCallBefore } from "./opencode-types.ts";
import { cleanResult, redactorFor, stripShellEnv, WITHHELD } from "./results.ts";
import { createShellSandbox } from "./sandbox.ts";
import type { ShellSandboxOptions } from "./sandbox.ts";
import { createJigTools } from "./tools.ts";
import { recordUsage } from "./usage.ts";

export const PLUGIN_ID = "jig";
const NOT_CHECKED = "Jig could not check this permission, so it is denied";

export interface OpenCodePluginOptions {
    /** The Node program that runs the gateway. OpenCode's own program is not Node. */
    nodePath: string;
    /** The gateway bundle, `jig-gateway.mjs`. */
    gatewayPath: string;
    /** The folder of `jig.json`, when it was named rather than found. */
    configDir?: string;
    /** Default: this process's environment. */
    env?: NodeJS.ProcessEnv;
    /** Default: `HOME` of the environment. */
    home?: string;
    now?: () => Date;
    /** Files of Jig's own that no tool may write: the plugin's, the gateway's, the shim's and the proxy's. */
    ownFiles?: readonly string[];
    /** `jig-sh`, the sandbox shell setup writes beside OpenCode's settings. Without it, a shell is refused while the
     *  sandbox is on. */
    shimPath?: string;
    /** The filtered-network proxy bundle, `jig-sandbox-proxy.mjs`. */
    proxyPath?: string;
    /** Checks whether the OS sandbox works. Default: jig-sandbox's probe. A test gives its own. */
    probeSandbox?: ShellSandboxOptions["probe"];
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
/** OpenCode's tools that run a shell command. */
const SHELL_TOOLS = new Set(["shell", "bash"]);

/** The tool a call names. Throws for a call that names none. */
function toolOf(call: ToolCallBefore): string {
    if (typeof call?.tool !== "string" || call.tool === "") throw new TypeError("the call names no tool");
    return call.tool;
}

/** The session's folder, from OpenCode; this process's when OpenCode gives none that is absolute. */
function folderOf(ctx: OpenCodePluginContext): string {
    const directory = ctx.location?.directory;
    return typeof directory === "string" && isAbsolute(directory) ? directory : process.cwd();
}

export function createPlugin(options: OpenCodePluginOptions): OpenCodePlugin {
    const env = options.env ?? process.env;
    const settings: GuardSettings = {
        env,
        home: options.home ?? (env.HOME || homedir()),
        now: options.now ?? (() => new Date()),
        ...(options.configDir === undefined ? {} : { configDir: options.configDir }),
        ownFiles: options.ownFiles ?? [],
    };
    const sandboxOptions: ShellSandboxOptions = {
        env,
        home: settings.home,
        nodePath: options.nodePath,
        ownFiles: settings.ownFiles,
        ...(options.configDir === undefined ? {} : { configDir: options.configDir }),
        ...(options.shimPath === undefined ? {} : { shimPath: options.shimPath }),
        ...(options.proxyPath === undefined ? {} : { proxyPath: options.proxyPath }),
        ...(options.probeSandbox === undefined ? {} : { probe: options.probeSandbox }),
    };
    const entry = jigServerEntry({
        nodePath: options.nodePath,
        gatewayPath: options.gatewayPath,
        ...(options.configDir === undefined ? {} : { configDir: options.configDir }),
    });
    return {
        id: PLUGIN_ID,
        setup(ctx) {
            // Until OpenCode has taken Jig's own entry for `jig`, a server of that name may be anyone's: no tool is
            // trusted as Jig's, and the hooks below judge every one.
            let pinned = false;
            try {
                ctx.mcp.transform((editor) => {
                    editor.set(JIG_SERVER_NAME, structuredClone(entry));
                    pinned = true;
                });
            } catch {
                // Without the pin, the hooks still go in.
            }
            const tools = createJigTools(
                () => ctx.tool.list(),
                JIG_SERVER_NAME,
                () => pinned,
            );
            const redactor = redactorFor(env);
            const sandbox = createShellSandbox(sandboxOptions);

            ctx.tool.hook("execute.before", async (call) => {
                try {
                    const tool = toolOf(call);
                    // The gateway judges its own tools, and asks its own questions in a form.
                    if (await tools.isJig(tool)) return;
                    const sandboxed = SHELL_TOOLS.has(tool) ? await sandbox.activeForShell() : false;
                    guardCall(settings, tool, call.input, call.sessionID, folderOf(ctx), sandboxed);
                } catch (error) {
                    if (error instanceof Refusal) throw error;
                    const why = createRedactor().text(messageOf(error));
                    throw new Refusal(`Jig could not judge this call, so it is blocked: ${why}`);
                }
            });

            ctx.permission.hook("evaluate", (event) => {
                try {
                    tightenPermission(settings, event, folderOf(ctx));
                } catch {
                    event.effect = "deny";
                    event.message = NOT_CHECKED;
                }
            });

            ctx.shell.hook("create.before", async (shell) => {
                try {
                    stripShellEnv(shell);
                    // The command stays as it is: OpenCode's permission rules judge it after this hook.
                    await sandbox.wrap(shell, folderOf(ctx));
                } catch (error) {
                    if (error instanceof Refusal) throw error;
                    const why = createRedactor().text(messageOf(error));
                    throw new Refusal(`Jig could not set this shell up in the OS sandbox, so it is blocked: ${why}`);
                }
            });

            ctx.tool.hook("execute.after", async (call) => {
                let tool: string;
                try {
                    tool = toolOf(call);
                } catch {
                    throw new Error(WITHHELD);
                }
                // The gateway cleans what its own tools give back.
                if (await tools.isJig(tool)) return;
                cleanResult(call, redactor);
            });

            // What each model message cost, for `jig usage`: counted from OpenCode's event stream, with no setup of its own.
            const stopCounting = recordUsage(ctx, {
                env,
                now: settings.now,
                config: () =>
                    loadPolicyConfig({
                        file: resolveConfigFile({
                            env,
                            ...(settings.configDir === undefined ? {} : { explicitDir: settings.configDir }),
                        }).file,
                    }),
            });

            return () => {
                stopCounting();
                return sandbox.cleanup();
            };
        },
    };
}
