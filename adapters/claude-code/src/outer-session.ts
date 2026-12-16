// The Claude Code outer-session profile and overlay builder. It resolves trusted host programs and the Claude profile,
// refuses managed settings that turn hooks off, writes a temporary read-only plugin overlay (keeping the
// `plugin:jig:gateway` MCP identity and pointing all hook events at the outer hook client), and computes the sandbox
// mount/protection lists and CLI arguments for `runOuterSession`. It imports no sandbox package and no network module.
import { existsSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { secretEntry, stateDir } from "@clawdbuilder/jig-policy";
import type { ProtectedPath } from "@clawdbuilder/jig-policy";
import { managedProblems } from "./launch-preflight.ts";
import {
    canonical,
    createOverlay,
    isInside,
    profileRuntimeRoots,
    resolveClaude,
    trustedProfile,
    trustedProgram,
    unlockTree,
} from "./outer-profile.ts";
import type { TrustInput } from "./outer-profile.ts";
import { GATEWAY_ALLOW_RULE } from "./plan.ts";
import { PLUGIN_ID } from "./plugin-install.ts";
import { claudeCodeProtectedPaths, claudeConfigDir } from "./protected.ts";
import type { ClaudeProtectedInput } from "./protected.ts";

export type ClaudeLlmAuth = "proxy" | "scoped-credential" | "direct";

export interface ClaudeOuterSessionOptions {
    /** The session workspace root (the outer sandbox's writable root). */
    readonly sessionRoot: string;
    readonly cwd?: string;
    /** Host environment (never the sandbox's). */
    readonly env?: NodeJS.ProcessEnv;
    /** Alias for `env`. */
    readonly hostEnv?: NodeJS.ProcessEnv;
    readonly home?: string;
    readonly configDir?: string;
    readonly stateDir?: string;
    /** Claude Code's profile folder. Default: CLAUDE_CONFIG_DIR or ~/.claude. */
    readonly claudeConfigDir?: string;
    /** Configured `claude` program; default: first trusted `claude` on PATH. */
    readonly claudeCommand?: string;
    readonly claudePath?: string;
    readonly nodePath?: string;
    /** Trusted outer hook client script. */
    readonly hookOuterPath?: string;
    readonly trustedHookOuterPath?: string;
    /** Trusted MCP bridge script. */
    readonly mcpBridgePath?: string;
    readonly trustedMcpBridgePath?: string;
    readonly inSandboxMcpSock?: string;
    /** Skills folder copied into the overlay. Default: this adapter's `skills`. */
    readonly skillsDir?: string;
    /** How Claude's model credentials reach the session. Default `proxy`. */
    readonly llmAuth?: ClaudeLlmAuth;
    /** Whether to allow Jig's gateway tools without Claude Code's own question. Default true. */
    readonly allowGatewayTools?: boolean;
    readonly userArgs?: readonly string[];
    readonly extraArgs?: readonly string[];
    readonly args?: readonly string[];
    /** Managed settings folder; null: none. Default: the platform's. */
    readonly managedDir?: string | null;
    readonly platform?: NodeJS.Platform;
    readonly tempRoot?: string;
    readonly uid?: number;
}

export interface PreparedClaudeOuterSession {
    readonly claudeCommand: string;
    readonly claudePath: string;
    readonly nodePath: string;
    readonly trustedNodePath: string;
    readonly profileDir: string;
    readonly claudeConfigDir: string;
    readonly outerPluginDir: string;
    readonly pluginDir: string;
    readonly hookOuterPath: string;
    readonly trustedHookOuterPath: string;
    readonly mcpBridgePath: string;
    readonly trustedMcpBridgePath: string;
    readonly allowGatewayTools: boolean;
    readonly userArgs: readonly string[];
    readonly args: readonly string[];
    readonly extraWritableRoots: readonly string[];
    readonly extraProtectedPaths: readonly ProtectedPath[];
    readonly forbiddenRootContains: readonly string[];
    readonly neededReadPaths: readonly string[];
    readonly sandboxEnv: Readonly<Record<string, string>>;
    readonly warnings: readonly string[];
    cleanup(): void;
}

export interface BuildClaudeOuterArgsInput {
    readonly outerPluginDir?: string;
    readonly pluginDir?: string;
    readonly allowGatewayTools?: boolean;
    readonly userArgs?: readonly string[];
    readonly extraArgs?: readonly string[];
    readonly args?: readonly string[];
}

export interface OuterClaudeProtectedInput extends ClaudeProtectedInput {
    readonly llmAuth?: ClaudeLlmAuth;
}

/** The settings layer pinned for every outer Claude Code session. Flags beat user, project and local settings. */
export const CLAUDE_OUTER_SETTINGS_PIN = {
    disableAllHooks: false,
    enabledPlugins: { [PLUGIN_ID]: false },
    sandbox: { enabled: false },
} as const;

const MANAGED_DIRS: Partial<Record<NodeJS.Platform, string>> = {
    linux: "/etc/claude-code",
    darwin: "/Library/Application Support/ClaudeCode",
};
const IN_SANDBOX_MCP_SOCK = "/tmp/.jig-mcp.sock";
const DANGEROUS_VALUE_FLAGS = new Set([
    "--settings",
    "--setting-sources",
    "--plugin-dir",
    "--mcp-config",
    "--strict-mcp-config",
]);

/** Claude's protected paths in outer mode: loadable ask paths are read-only guarded and `.credentials.json` can be
 *  omitted for explicit non-proxy llmAuth modes. */
export function outerClaudeProtectedPaths(input: OuterClaudeProtectedInput): ProtectedPath[] {
    const { llmAuth, ...rest } = input;
    const paths = claudeCodeProtectedPaths({ ...rest, outerSandbox: true });
    if ((llmAuth ?? "proxy") === "proxy") return paths;
    return paths.filter((entry) => entry.path.split(/[\\/]/).pop() !== ".credentials.json");
}

function withoutDangerousArgs(args: readonly string[]): string[] {
    const out: string[] = [];
    for (let index = 0; index < args.length; index++) {
        const arg = args[index] ?? "";
        const separator = arg.indexOf("=");
        const flag = separator < 0 ? arg : arg.slice(0, separator);
        if (DANGEROUS_VALUE_FLAGS.has(flag)) {
            if (separator < 0 && args[index + 1] !== undefined) index++;
            continue;
        }
        out.push(arg);
    }
    return out;
}

function pluginDirOf(input: BuildClaudeOuterArgsInput | PreparedClaudeOuterSession): string {
    const outer = "outerPluginDir" in input ? input.outerPluginDir : undefined;
    const plugin = "pluginDir" in input ? input.pluginDir : undefined;
    const chosen = outer ?? plugin;
    if (chosen === undefined || chosen === "") {
        throw new Error("buildClaudeOuterArgs needs the outer plugin overlay folder");
    }
    return chosen;
}

function userArgsOf(
    input: BuildClaudeOuterArgsInput | PreparedClaudeOuterSession,
    extraUserArgs: readonly string[] | undefined,
): readonly string[] {
    if (extraUserArgs !== undefined) return extraUserArgs;
    if ("userArgs" in input && input.userArgs !== undefined) return input.userArgs;
    if ("extraArgs" in input && input.extraArgs !== undefined) return input.extraArgs;
    if ("args" in input && Array.isArray(input.args)) return input.args;
    return [];
}

/** Builds the Claude Code arguments for an outer session: plugin overlay, user-only setting sources, pinned settings
 *  (hooks on, inner sandbox off, marketplace copy disabled), optional gateway allow rule, and safe user passthrough. */
export function buildClaudeOuterArgs(
    input: BuildClaudeOuterArgsInput | PreparedClaudeOuterSession,
    extraUserArgs?: readonly string[],
): string[] {
    const pluginDir = pluginDirOf(input);
    const allowGatewayTools = input.allowGatewayTools !== false;
    const userArgs = withoutDangerousArgs(userArgsOf(input, extraUserArgs));
    return [
        "--plugin-dir",
        pluginDir,
        "--setting-sources",
        "user",
        ...userArgs,
        "--settings",
        JSON.stringify(CLAUDE_OUTER_SETTINGS_PIN),
        ...(allowGatewayTools ? ["--allowedTools", GATEWAY_ALLOW_RULE] : []),
    ];
}

/** Prepares an outer Claude Code session: trusted binary/profile checks, a read-only plugin overlay, CLI args and the
 *  sandbox filesystem/profile lists. Call `cleanup()` when the session ends. */
export function prepareClaudeOuterSession(options: ClaudeOuterSessionOptions): PreparedClaudeOuterSession {
    const env = options.hostEnv ?? options.env ?? process.env;
    const home = options.home ?? (env.HOME || homedir());
    const platform = options.platform ?? process.platform;
    const uid = options.uid ?? (typeof process.getuid === "function" ? process.getuid() : undefined);
    const sessionRootReal = canonical(options.sessionRoot);
    const trust: TrustInput = { uid, sessionRootReal };
    const managedDir = options.managedDir === undefined ? (MANAGED_DIRS[platform] ?? null) : options.managedDir;
    const problems = managedProblems(managedDir);
    if (problems.length > 0) {
        throw new Error(`Jig cannot start an outer Claude Code session: ${problems.join("; ")}`);
    }
    const claudeCommand = resolveClaude(options, env, trust);
    const nodePath = trustedProgram(options.nodePath ?? process.execPath, "node", trust);
    const sourceRoot = path.resolve(import.meta.dirname, "..");
    const hookOuterPath = trustedProgram(
        options.trustedHookOuterPath ?? options.hookOuterPath ?? path.join(sourceRoot, "dist", "jig-hook-outer.mjs"),
        "the outer hook client",
        trust,
    );
    const mcpBridgePath = trustedProgram(
        options.trustedMcpBridgePath ?? options.mcpBridgePath ?? path.join(sourceRoot, "dist", "jig-mcp-bridge.mjs"),
        "the MCP bridge",
        trust,
    );
    const profile = trustedProfile(options.claudeConfigDir ?? claudeConfigDir(env, home), trust);
    const profileReal = profile.real;
    const tempRoot = options.tempRoot ?? (existsSync("/tmp") ? "/tmp" : tmpdir());
    const skillsDir = options.skillsDir ?? path.join(sourceRoot, "skills");
    const overlay = createOverlay({
        tempRoot,
        nodePath,
        hookOuterPath,
        mcpBridgePath,
        mcpSock: options.inSandboxMcpSock ?? IN_SANDBOX_MCP_SOCK,
        skillsDir,
    });
    const llmAuth: ClaudeLlmAuth = options.llmAuth ?? "proxy";
    const stateDirHost = options.stateDir !== undefined ? path.resolve(options.stateDir) : stateDir(env);
    const warnings: string[] = [];
    try {
        const extraWritableRoots = [...profileRuntimeRoots(profileReal, uid, profile.ownedByUser)];
        let credentialsReal: string | undefined;
        const credentials = path.join(profileReal, ".credentials.json");
        try {
            const real = realpathSync(credentials);
            if (statSync(real).isFile() && isInside(real, profileReal)) credentialsReal = real;
        } catch {
            credentialsReal = undefined;
        }
        if (llmAuth === "scoped-credential") {
            warnings.push(
                'Outer sandbox warning: llmAuth "scoped-credential" exposes Claude Code\'s .credentials.json to the sandbox; Bash children share this uid and can read or copy the credential.',
            );
            if (credentialsReal !== undefined) extraWritableRoots.push(credentialsReal);
        } else if (llmAuth === "direct") {
            warnings.push(
                'Outer sandbox warning: llmAuth "direct" exposes Claude Code\'s .credentials.json to the sandbox; Bash children share this uid and can read, copy or modify the credential.',
            );
            if (credentialsReal !== undefined) extraWritableRoots.push(credentialsReal);
        }
        const extraProtectedPaths = outerClaudeProtectedPaths({
            configDir: profileReal,
            pluginRoot: overlay.pluginDir,
            cwd: sessionRootReal,
            home,
            platform,
            llmAuth,
        });
        extraProtectedPaths.push(
            secretEntry(path.join(stateDirHost, "approvals"), "Jig pending approvals and previews", home, platform),
        );
        const userArgs = options.userArgs ?? options.extraArgs ?? options.args ?? [];
        const allowGatewayTools = options.allowGatewayTools !== false;
        const base = {
            claudeCommand,
            claudePath: claudeCommand,
            nodePath,
            trustedNodePath: nodePath,
            profileDir: profileReal,
            claudeConfigDir: profileReal,
            outerPluginDir: overlay.pluginDir,
            pluginDir: overlay.pluginDir,
            hookOuterPath,
            trustedHookOuterPath: hookOuterPath,
            mcpBridgePath,
            trustedMcpBridgePath: mcpBridgePath,
            allowGatewayTools,
            userArgs,
        };
        const args = buildClaudeOuterArgs(base);
        let cleaned = false;
        const cleanup = (): void => {
            if (cleaned) return;
            cleaned = true;
            unlockTree(overlay.pluginDir);
            rmSync(overlay.root, { recursive: true, force: true });
        };
        return {
            ...base,
            args,
            extraWritableRoots: [...new Set(extraWritableRoots)],
            extraProtectedPaths,
            forbiddenRootContains: [profileReal],
            neededReadPaths: [...new Set([overlay.pluginDir, hookOuterPath, mcpBridgePath, nodePath, profileReal])],
            sandboxEnv: { CLAUDE_CONFIG_DIR: profileReal },
            warnings,
            cleanup,
        };
    } catch (error) {
        unlockTree(overlay.pluginDir);
        rmSync(overlay.root, { recursive: true, force: true });
        throw error;
    }
}
