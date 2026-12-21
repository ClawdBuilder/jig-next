// The agents this CLI can set up. An `AgentAdapter` says how to set Jig up in one agent; what the command line needs
// beyond that contract (reading what setup applied, and options an agent has of its own) is wrapped around it here, so
// that no command names an agent.
import { createClaudeCodeAdapter, pluginInstallSteps, readSetupManifest } from "@clawdbuilder/jig-claude-code";
import type { ClaudeCodeAdapterOptions } from "@clawdbuilder/jig-claude-code";
import { createCodexAdapter, readCodexSetupManifest } from "@clawdbuilder/jig-codex";
import { createOpenCodeAdapter, readOpenCodeSetupManifest } from "@clawdbuilder/jig-opencode";
import type { SandboxProber } from "@clawdbuilder/jig-opencode";
import { createPiAdapter, readPiSetupManifest } from "@clawdbuilder/jig-pi";
import type { AgentAdapter, AgentInstallation, SetupManifest } from "@clawdbuilder/jig-protocol";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { messageOf, UsageError } from "./errors.ts";
/** Where Jig's adapter bundles (OpenCode's plugin/gateway and Codex's gateway path) are when this code runs from the
 *  bundled CLI: beside it, in `dist/` (the CLI's build puts them there). Undefined from the sources, where the adapter
 *  finds its own `adapters/opencode/dist`. */
export function bundledOpenCodeDir(from: string = import.meta.url): string | undefined {
    const dir = path.dirname(fileURLToPath(from));
    return existsSync(path.join(dir, "jig-plugin.js")) ? dir : undefined;
}

export interface AdapterSetupOptions {
    /** Also let the agent run Jig's gateway tools without a question of its own. The gateway still asks. */
    allowGatewayTools?: boolean;
    /** Also allow these outbound network hosts inside the agent's sandbox (such as `github.com`). */
    allowedDomains?: readonly string[];
}

export interface RegisteredAdapter {
    readonly adapter: AgentAdapter;
    /** What setup applied here, which `removeSetup` takes. Without it `setup --remove` is not offered. */
    readManifest?(stateDir: string): SetupManifest | undefined;
    /** The adapter made again with setup options. Without it, those options are refused. */
    createWithOptions?(options: AdapterSetupOptions): AgentAdapter;
    /** What the person still does by hand after setup, which `setup` prints: Claude Code installs its plugin itself. */
    nextSteps?(): NextSteps;
    /** True when the adapter prunes stale managed folders, so skills sync hands it the whole set at once. */
    syncSkillsAllAtOnce?: boolean;
}

/** Commands for the person to run after setup, with what they are for. */
export interface NextSteps {
    /** One line saying what the commands do. */
    about: string;
    /** Shell commands, in order. */
    commands: string[];
    /** Another way to the same, as lines. */
    alternatives?: string[];
}

/** What `defaultAdapters` takes. All of them get `env`, `home`, `now` and `runProgram`, which runs the program it is
 *  given the name of. `skillsDir`, `allowGatewayTools` and `allowedDomains` are Claude Code's alone; OpenCode takes
 *  `--allow-gateway-tools` from `jig setup` only. */
export interface DefaultAdapterOptions {
    env?: NodeJS.ProcessEnv;
    home?: string;
    now?: () => Date;
    runProgram?: (file: string, args: readonly string[], env: NodeJS.ProcessEnv) => Promise<string>;
    skillsDir?: ClaudeCodeAdapterOptions["skillsDir"];
    allowGatewayTools?: ClaudeCodeAdapterOptions["allowGatewayTools"];
    allowedDomains?: ClaudeCodeAdapterOptions["allowedDomains"];
    /** How Pi's, OpenCode's and Codex's doctor check that Jig's OS sandbox works. Default: jig-sandbox's probe. A test
     *  gives its own. */
    probeSandbox?: SandboxProber;
}

/** The adapters that ship with the CLI. `options.env` is where an adapter looks when a call is given no environment. */
export function defaultAdapters(options: DefaultAdapterOptions = {}): RegisteredAdapter[] {
    // One `skillsDir` for several agents would have each replace the others' skills, so it goes to Claude Code alone.
    const {
        skillsDir: _skillsDir,
        allowGatewayTools: _allowGatewayTools,
        allowedDomains: _allowedDomains,
        ...shared
    } = options;
    // Claude Code's sandbox is its own, so the probe goes to Pi, OpenCode and Codex.
    const { probeSandbox: _probeSandbox, ...claudeOptions } = options;
    const bundleDir = bundledOpenCodeDir();
    const claude =
        bundleDir === undefined ? claudeOptions : { ...claudeOptions, pluginDir: path.join(bundleDir, "claude-code") };
    const packageSpec =
        bundleDir === undefined
            ? path.resolve(import.meta.dirname, "../../../adapters/pi")
            : path.join(bundleDir, "pi");
    const opencode = bundleDir === undefined ? shared : { ...shared, bundleDir };
    const codex = bundleDir === undefined ? shared : { ...shared, bundleDir };
    return [
        {
            adapter: createClaudeCodeAdapter(claude),
            readManifest: readSetupManifest,
            createWithOptions: (setup) => createClaudeCodeAdapter({ ...claude, ...setup }),
            nextSteps: () => {
                if (bundleDir !== undefined) {
                    return { about: "Restart Claude Code to load the bundled Jig plugin.", commands: [] };
                }
                const steps = pluginInstallSteps();
                return {
                    about: "Register the built plugin from this checkout in Claude Code.",
                    commands: steps.commands,
                    alternatives: ["Inside Claude Code:", ...steps.inClaudeCode],
                };
            },
        },
        { adapter: createPiAdapter({ ...shared, packageSpec }), readManifest: readPiSetupManifest },
        {
            adapter: createOpenCodeAdapter(opencode),
            readManifest: readOpenCodeSetupManifest,
            createWithOptions: (setup) => {
                if (setup.allowedDomains !== undefined && setup.allowedDomains.length > 0) {
                    throw new UsageError(
                        "opencode has no --allow-domain option: list the hosts in sandbox.network.allowedDomains of jig.json",
                    );
                }
                return createOpenCodeAdapter({ ...opencode, allowGatewayTools: setup.allowGatewayTools === true });
            },
        },
        {
            adapter: createCodexAdapter(codex),
            readManifest: readCodexSetupManifest,
            syncSkillsAllAtOnce: true,
        },
    ];
}

export const adapterNames = (adapters: readonly RegisteredAdapter[]): string =>
    adapters.map((one) => one.adapter.name).join(", ");

export function adapterNamed(adapters: readonly RegisteredAdapter[], name: string): RegisteredAdapter {
    const found = adapters.find((one) => one.adapter.name === name);
    if (found === undefined) {
        throw new UsageError(`unknown agent "${name}"; the agents are: ${adapterNames(adapters)}`);
    }
    return found;
}

export interface Detection {
    registered: RegisteredAdapter;
    /** Undefined when the agent was not found. */
    installation: AgentInstallation | undefined;
    /** Why looking for it failed. */
    problem?: string;
}

export function detectAll(adapters: readonly RegisteredAdapter[], env: NodeJS.ProcessEnv): Promise<Detection[]> {
    return Promise.all(
        adapters.map(async (registered): Promise<Detection> => {
            try {
                return { registered, installation: await registered.adapter.detect(env) };
            } catch (error) {
                return { registered, installation: undefined, problem: messageOf(error) };
            }
        }),
    );
}

/** A detection as a report shows it. */
export function agentReport({ registered, installation, problem }: Detection): Record<string, unknown> {
    return {
        agent: registered.adapter.name,
        detected: installation !== undefined,
        ...(installation?.version === undefined ? {} : { version: installation.version }),
        ...(installation?.configDir === undefined ? {} : { configDir: installation.configDir }),
        ...(installation?.detail === undefined ? {} : { detail: installation.detail }),
        ...(problem === undefined ? {} : { problem }),
    };
}
