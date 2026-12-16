// The Codex outer-session builder. It resolves trusted host programs and CODEX_HOME, computes the sandbox mount and
// protection lists, and builds the Codex CLI arguments that disable Codex's inner sandbox only inside Jig's outer OS
// sandbox and pin the one-session MCP bridge. It imports no sandbox network module and no gateway.
import { chmodSync, existsSync, lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { stateDir as policyStateDir } from "@clawdbuilder/jig-policy";
import type { ProtectedPath } from "@clawdbuilder/jig-policy";
import { codexHomeDir } from "./paths.ts";
import { codexProtectedPaths } from "./protected.ts";
import type { CodexLlmAuth } from "./protected.ts";
import { tomlArray, tomlString } from "./toml.ts";
import { canonical, isInside, resolveTrustedProgram, trustedDirectory, trustedProgram } from "./trust.ts";
import type { TrustInput } from "./trust.ts";

const IN_SANDBOX_MCP_SOCK = "/tmp/.jig-mcp.sock";
const DEFAULT_BRIDGE = path.join(import.meta.dirname, "..", "dist", "jig-mcp-bridge.mjs");
const RUNTIME_SUBDIRS = ["sessions", "log", "logs", "cache", "tmp"];
const DANGEROUS_VALUE_FLAGS = new Set(["-c", "--config", "-s", "--sandbox", "-a", "--ask-for-approval", "--cd"]);
const DANGEROUS_BOOL_FLAGS = new Set(["--dangerously-bypass-approvals-and-sandbox", "--full-auto", "--yolo"]);

export interface CodexOuterSessionOptions {
    /** The session workspace root (the outer sandbox's writable root). */
    readonly sessionRoot: string;
    readonly cwd?: string;
    /** Host environment (never the sandbox's). */
    readonly env?: NodeJS.ProcessEnv;
    /** Alias for `env`. */
    readonly hostEnv?: NodeJS.ProcessEnv;
    readonly home?: string;
    /** The `jig.json` folder; accepted for symmetry with other adapters. */
    readonly configDir?: string;
    readonly stateDir?: string;
    /** Codex's home folder. Default: CODEX_HOME or ~/.codex. */
    readonly codexHomeDir?: string;
    readonly codexHome?: string;
    readonly codexConfigDir?: string;
    /** Configured `codex` program; default: first trusted `codex` on PATH. */
    readonly codexCommand?: string;
    readonly codexPath?: string;
    readonly nodePath?: string;
    readonly mcpBridgePath?: string;
    readonly trustedMcpBridgePath?: string;
    readonly inSandboxMcpSock?: string;
    readonly llmAuth?: CodexLlmAuth;
    readonly userArgs?: readonly string[];
    readonly extraArgs?: readonly string[];
    readonly args?: readonly string[];
    readonly platform?: NodeJS.Platform;
    readonly uid?: number;
}

export interface PreparedCodexOuterSession {
    readonly codexCommand: string;
    readonly codexPath: string;
    readonly codexHomeDir: string;
    readonly codexHome: string;
    readonly profileDir: string;
    readonly nodePath: string;
    readonly trustedNodePath: string;
    readonly mcpBridgePath: string;
    readonly trustedMcpBridgePath: string;
    readonly inSandboxMcpSock: string;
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

export interface BuildCodexOuterArgsInput {
    readonly nodePath?: string;
    readonly trustedNodePath?: string;
    readonly mcpBridgePath?: string;
    readonly trustedMcpBridgePath?: string;
    readonly inSandboxMcpSock?: string;
    readonly userArgs?: readonly string[];
    readonly extraArgs?: readonly string[];
    readonly args?: readonly string[];
}

function safeUserArgs(args: readonly string[]): string[] {
    const out: string[] = [];
    for (let index = 0; index < args.length; index++) {
        const arg = args[index] ?? "";
        const separator = arg.indexOf("=");
        const flag = separator < 0 ? arg : arg.slice(0, separator);
        if (DANGEROUS_VALUE_FLAGS.has(flag)) {
            if (separator < 0 && args[index + 1] !== undefined) index++;
            continue;
        }
        if (DANGEROUS_BOOL_FLAGS.has(flag)) continue;
        if (arg.startsWith("-c") && arg.length > 2) continue;
        out.push(arg);
    }
    return out;
}

function argsInputOf(
    input: BuildCodexOuterArgsInput | PreparedCodexOuterSession,
    extraUserArgs: readonly string[] | undefined,
): { node: string; bridge: string; sock: string; userArgs: readonly string[] } {
    const node = input.trustedNodePath ?? input.nodePath;
    const bridge = input.trustedMcpBridgePath ?? input.mcpBridgePath;
    if (node === undefined || node === "") throw new Error("buildCodexOuterArgs needs the trusted node path");
    if (bridge === undefined || bridge === "") throw new Error("buildCodexOuterArgs needs the trusted MCP bridge path");
    const userArgs =
        extraUserArgs ??
        ("userArgs" in input && input.userArgs !== undefined
            ? input.userArgs
            : "extraArgs" in input && input.extraArgs !== undefined
              ? input.extraArgs
              : "args" in input && input.args !== undefined
                ? input.args
                : []);
    return { node, bridge, sock: input.inSandboxMcpSock ?? IN_SANDBOX_MCP_SOCK, userArgs };
}

/** Codex arguments for an outer session: inner sandbox off only under Jig's outer sandbox, per-session MCP bridge
 *  override, and safe user passthrough. */
export function buildCodexOuterArgs(
    input: BuildCodexOuterArgsInput | PreparedCodexOuterSession,
    extraUserArgs?: readonly string[],
): string[] {
    const { node, bridge, sock, userArgs } = argsInputOf(input, extraUserArgs);
    return [
        "-c",
        `sandbox_mode=${tomlString("danger-full-access")}`,
        "-c",
        `mcp_servers.jig.command=${tomlString(node)}`,
        "-c",
        `mcp_servers.jig.args=${tomlArray([bridge, "--socket", sock])}`,
        ...safeUserArgs(userArgs),
    ];
}

function codexRuntimeRoots(homeReal: string, uid: number | undefined, ownedByUser: boolean): string[] {
    const roots: string[] = [];
    for (const name of RUNTIME_SUBDIRS) {
        const dir = path.join(homeReal, name);
        if (!existsSync(dir) && ownedByUser) {
            try {
                mkdirSync(dir, { mode: 0o700 });
                chmodSync(dir, 0o700);
            } catch {
                // A runtime folder that cannot be made is simply not mounted.
            }
        }
        let real: string;
        let stat: ReturnType<typeof statSync>;
        try {
            if (lstatSync(dir).isSymbolicLink()) continue;
            real = realpathSync(dir);
            stat = statSync(real);
        } catch {
            continue;
        }
        if (!stat.isDirectory() || !isInside(real, homeReal)) continue;
        if (uid !== undefined && stat.uid !== uid) continue;
        roots.push(real);
    }
    return [...new Set(roots)];
}

function authFileIn(homeReal: string): string | undefined {
    try {
        const real = realpathSync(path.join(homeReal, "auth.json"));
        return statSync(real).isFile() && isInside(real, homeReal) ? real : undefined;
    } catch {
        return undefined;
    }
}

function hasApiKey(env: NodeJS.ProcessEnv): boolean {
    const key = env.OPENAI_API_KEY?.trim() ?? "";
    const codexKey = env.CODEX_API_KEY?.trim() ?? "";
    return key !== "" || codexKey !== "";
}

function authWarnings(
    llmAuth: CodexLlmAuth,
    authReal: string | undefined,
    env: NodeJS.ProcessEnv,
): { warning?: string; writable?: string } {
    if (llmAuth === "scoped-credential") {
        return {
            warning:
                'Outer sandbox warning: llmAuth "scoped-credential" exposes Codex\'s auth.json to the sandbox; Bash children share this uid and can read or copy the credential.',
            ...(authReal === undefined ? {} : { writable: authReal }),
        };
    }
    if (llmAuth === "direct") {
        return {
            warning:
                'Outer sandbox warning: llmAuth "direct" exposes Codex\'s auth.json to the sandbox; Bash children share this uid and can read, copy or modify the credential.',
            ...(authReal === undefined ? {} : { writable: authReal }),
        };
    }
    if (authReal !== undefined && !hasApiKey(env)) {
        return {
            warning:
                'Outer sandbox note: Codex\'s auth.json exists and is hidden from the sandbox, and no OPENAI_API_KEY is set: Codex\'s ChatGPT OAuth login cannot authenticate through the host proxy; set an API key or choose llmAuth "scoped-credential" or "direct" explicitly.',
        };
    }
    return {};
}

/** Prepares an outer Codex session: trusted binary and CODEX_HOME checks, CLI args and the sandbox filesystem/profile
 *  lists. No temporary files are written; `cleanup()` is idempotent. */
export function prepareCodexOuterSession(options: CodexOuterSessionOptions): PreparedCodexOuterSession {
    const env = options.hostEnv ?? options.env ?? process.env;
    const home = options.home ?? (env.HOME || homedir());
    const platform = options.platform ?? process.platform;
    const uid = options.uid ?? (typeof process.getuid === "function" ? process.getuid() : undefined);
    const sessionRootReal = canonical(options.sessionRoot);
    const trust: TrustInput = { uid, sessionRootReal };
    const nodePath = trustedProgram(options.nodePath ?? process.execPath, "node", trust);
    const mcpBridgePath = trustedProgram(
        options.trustedMcpBridgePath ?? options.mcpBridgePath ?? DEFAULT_BRIDGE,
        "the MCP bridge",
        trust,
    );
    const resolved = resolveTrustedProgram("codex", options.codexCommand ?? options.codexPath, env, "codex", trust);
    if (resolved.file === undefined) throw new Error(resolved.problem ?? "codex was not found on the trusted PATH");
    const codexCommand = resolved.file;
    const codexHomeRaw = options.codexHomeDir ?? options.codexHome ?? options.codexConfigDir ?? codexHomeDir(env, home);
    const profile = trustedDirectory(codexHomeRaw, "the Codex home", trust);
    const codexHomeReal = profile.real;
    const llmAuth: CodexLlmAuth = options.llmAuth ?? "proxy";
    const stateDirHost = options.stateDir !== undefined ? path.resolve(options.stateDir) : policyStateDir(env);
    const writable = codexRuntimeRoots(codexHomeReal, uid, profile.ownedByUser);
    const auth = authWarnings(llmAuth, authFileIn(codexHomeReal), env);
    if (auth.writable !== undefined) writable.push(auth.writable);
    const extraProtectedPaths = codexProtectedPaths({
        configDir: codexHomeReal,
        cwd: sessionRootReal,
        home,
        stateDir: stateDirHost,
        llmAuth,
        platform,
    });
    const userArgs = options.userArgs ?? options.extraArgs ?? options.args ?? [];
    const inSandboxMcpSock = options.inSandboxMcpSock ?? IN_SANDBOX_MCP_SOCK;
    const base = {
        codexCommand,
        codexPath: codexCommand,
        codexHomeDir: codexHomeReal,
        codexHome: codexHomeReal,
        profileDir: codexHomeReal,
        nodePath,
        trustedNodePath: nodePath,
        mcpBridgePath,
        trustedMcpBridgePath: mcpBridgePath,
        inSandboxMcpSock,
        userArgs,
    };
    const args = buildCodexOuterArgs(base);
    return {
        ...base,
        args,
        extraWritableRoots: [...new Set(writable)],
        extraProtectedPaths,
        forbiddenRootContains: [codexHomeReal],
        neededReadPaths: [...new Set([nodePath, mcpBridgePath, codexHomeReal])],
        sandboxEnv: { CODEX_HOME: codexHomeReal },
        warnings: auth.warning === undefined ? [] : [auth.warning],
        cleanup: () => {
            // No temporary overlay: the outer CLI arguments carry the session-only overrides.
        },
    };
}
