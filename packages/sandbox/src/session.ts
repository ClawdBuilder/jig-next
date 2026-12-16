// Universal outer sandbox session supervisor: probes fail-closed, computes rules, starts host services (filtered proxy
// and one-shot MCP socket + gateway child), spawns the sandboxed agent argv, audits workspace guards at start and exit,
// writes an optional host attestation marker, and cleans up everything it made.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import type { LoadedPolicyConfig, ProtectedPath } from "@clawdbuilder/jig-policy";
import { auditWorkspaceGuards } from "./audit.ts";
import { canonicalPath } from "./git-discovery.ts";
import { buildLinuxBwrapArgs, bwrapSetupFailed, parseBwrapJsonStatus } from "./linux.ts";
import { buildMacosSandboxArgs } from "./macos.ts";
import {
    IN_SANDBOX_MCP_SOCK,
    makeSessionDir,
    removeSessionDir,
    startMcpSocket,
    sweepSessionDirs,
} from "./mcp-socket.ts";
import type { McpSocket } from "./mcp-socket.ts";
import { effectiveNetworkMode } from "./mode.ts";
import { computeSandboxRules } from "./paths.ts";
import { probeSandbox } from "./probe.ts";
import { startSandboxProxy } from "./proxy.ts";
import { runOuterChild } from "./session-child.ts";
import type { OuterChildRun } from "./session-child.ts";
import { buildOuterSandboxEnv, readLegacyTiocsti, trustedProgramProblem } from "./session-env.ts";
import { markerWriterFor, validateMarkerPath } from "./session-marker.ts";
import type { SandboxBackend, SandboxProbe, SandboxRules } from "./types.ts";

export interface OuterProxyLauncher {
    start(options: { allowedDomains: readonly string[]; deniedDomains: readonly string[] }): Promise<{
        socketPath?: string;
        port?: number;
        close(): Promise<void>;
    }>;
}

export interface OuterGatewayCommand {
    readonly program: string;
    readonly args?: readonly string[];
    readonly env?: NodeJS.ProcessEnv;
    readonly cwd?: string;
    readonly stderr?: "inherit" | "pipe" | "ignore";
}

export interface OuterSessionOptions {
    readonly sessionRoot: string;
    readonly cwd?: string;
    readonly home?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly config: LoadedPolicyConfig;
    readonly configDir: string;
    readonly stateDir: string;
    readonly agent: string;
    /** Program and args to run inside the sandbox. */
    readonly argv: readonly string[];
    /** Extra writable roots (e.g. an agent profile), checked by the same floor as writableRoots. */
    readonly extraWritableRoots?: readonly string[];
    readonly extraProtectedPaths?: readonly ProtectedPath[];
    readonly forbiddenRootContains?: readonly string[];
    /** Extra read-only binds inside writable roots (validated against secrets). */
    readonly extraReadOnly?: readonly string[];
    readonly roleReadOnly?: boolean;
    readonly platform?: NodeJS.Platform;
    readonly wsl?: boolean;
    readonly interactive?: boolean;
    /** Reads /proc/sys/dev/tty/legacy_tiocsti; injectable for tests. */
    readonly readTiocsti?: () => string | undefined;
    readonly gatewayCommand?: OuterGatewayCommand;
    /** Optional 0600 host marker written once bwrap reports child-pid (or Seatbelt spawns). */
    readonly markerFile?: string;
    /** Extra variables injected into the clean sandbox env (dummy credentials, session labels). */
    readonly sandboxEnv?: Readonly<Record<string, string>>;
    readonly neededReadPaths?: readonly string[];
    readonly nodePath?: string;
    readonly probeFn?: () => Promise<SandboxProbe>;
    readonly proxyLauncher?: OuterProxyLauncher;
    /** Capture stdout/stderr into the result instead of inheriting the terminal (tests/headless). */
    readonly captureOutput?: boolean;
}

export interface OuterSessionResult {
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
    readonly backend: SandboxBackend;
    readonly mode: "off" | "filtered" | "open";
    readonly audit: { readonly removed: readonly import("./types.ts").AuditEntry[] };
    readonly marker?: { readonly pid: number; readonly backend: SandboxBackend };
    readonly stdout?: string;
    readonly stderr?: string;
}

interface HostServices {
    readonly proxy?: { socketPath?: string; port?: number; close(): Promise<void> };
    readonly mcp?: McpSocket;
    readonly extraSet: Record<string, string>;
}

function interactionGate(
    interactive: boolean,
    platform: NodeJS.Platform,
    readTiocsti: () => string | undefined,
): boolean {
    if (!interactive || platform !== "linux") return true;
    const value = readTiocsti();
    if (value !== "0") {
        throw new Error(
            "OS sandbox refused interactive outer session: /proc/sys/dev/tty/legacy_tiocsti must be 0 " +
                `(it is ${value === undefined ? "unreadable" : JSON.stringify(value)}); run headless instead`,
        );
    }
    return false;
}

async function startServices(input: {
    options: OuterSessionOptions;
    platform: NodeJS.Platform;
    mode: "off" | "filtered" | "open";
    env: NodeJS.ProcessEnv;
}): Promise<HostServices> {
    const { options, platform, mode, env } = input;
    const extraSet: Record<string, string> = { ...(options.sandboxEnv ?? {}), JIG_OUTER_SANDBOX: "1" };
    let proxy: HostServices["proxy"];
    let mcp: McpSocket | undefined;
    try {
        if (mode === "filtered") {
            const launcher: OuterProxyLauncher = options.proxyLauncher ?? { start: (o) => startSandboxProxy(o) };
            try {
                proxy = await launcher.start({
                    allowedDomains: options.config.sandbox.network.allowedDomains,
                    deniedDomains: options.config.sandbox.network.deniedDomains,
                });
            } catch (error) {
                throw new Error(
                    `filtered network proxy failed to start: ${error instanceof Error ? error.message : String(error)}`,
                );
            }
            if (platform === "linux" && (proxy.socketPath === undefined || proxy.socketPath === "")) {
                throw new Error("filtered network proxy did not give a Unix socket path on Linux");
            }
            if (platform === "darwin" && (proxy.port === undefined || !Number.isInteger(proxy.port))) {
                throw new Error("filtered network proxy did not give a localhost port on macOS");
            }
            if (platform === "darwin" && proxy.port !== undefined) {
                const url = `http://127.0.0.1:${proxy.port}`;
                Object.assign(extraSet, {
                    HTTP_PROXY: url,
                    HTTPS_PROXY: url,
                    http_proxy: url,
                    https_proxy: url,
                    NO_PROXY: "",
                    no_proxy: "",
                    NODE_USE_ENV_PROXY: "1",
                });
            }
        }
        if (options.gatewayCommand !== undefined) {
            mcp = await startMcpSocket({
                program: options.gatewayCommand.program,
                ...(options.gatewayCommand.args === undefined ? {} : { args: options.gatewayCommand.args }),
                env: options.gatewayCommand.env ?? env,
                cwd: options.gatewayCommand.cwd ?? options.sessionRoot,
                stderr: options.gatewayCommand.stderr ?? "inherit",
            });
            void mcp.accepted.catch(() => undefined);
            if (extraSet.JIG_MCP_SOCKET === undefined) {
                extraSet.JIG_MCP_SOCKET = platform === "linux" ? IN_SANDBOX_MCP_SOCK : canonicalPath(mcp.socketPath);
            }
        }
        return {
            ...(proxy === undefined ? {} : { proxy }),
            ...(mcp === undefined ? {} : { mcp }),
            extraSet,
        };
    } catch (error) {
        if (mcp !== undefined) await mcp.close().catch(() => undefined);
        if (proxy !== undefined) await proxy.close().catch(() => undefined);
        throw error;
    }
}

function spawnSpec(input: {
    platform: NodeJS.Platform;
    probe: SandboxProbe;
    rules: SandboxRules;
    options: OuterSessionOptions;
    mode: "off" | "filtered" | "open";
    scrubbed: ReturnType<typeof buildOuterSandboxEnv>;
    spawnCwd: string;
    newSession: boolean;
    proxy?: HostServices["proxy"];
    mcp?: McpSocket;
    nodePath: string;
}): { file: string; args: string[] } {
    const { platform, probe, rules, options, mode, scrubbed, spawnCwd, newSession, proxy, mcp } = input;
    if (platform === "linux") {
        const args = buildLinuxBwrapArgs({
            rules,
            scrubbed,
            mode,
            argv: options.argv,
            cwd: spawnCwd,
            supportsDisableUserns: probe.supportsDisableUserns === true,
            jsonStatusFd: 3,
            newSession,
            nodePath: input.nodePath,
            ...(proxy?.socketPath === undefined ? {} : { proxySocket: proxy.socketPath }),
            ...(mcp === undefined ? {} : { mcpSocket: mcp.socketPath }),
            ...(options.extraReadOnly === undefined ? {} : { extraReadOnly: options.extraReadOnly }),
        });
        const program = probe.program as string;
        if (options.interactive === true) {
            // Ignore terminal signals in bwrap itself so they reach the agent, while keeping bwrap alive to wait for it.
            return {
                file: "/bin/sh",
                args: ["-c", 'trap "" INT QUIT TSTP; exec "$@"', "jig-bwrap", program, ...args],
            };
        }
        return { file: program, args };
    }
    const args = buildMacosSandboxArgs({
        rules,
        mode,
        argv: options.argv,
        ...(proxy?.port === undefined ? {} : { proxyPort: proxy.port }),
        ...(mcp === undefined ? {} : { mcpSocket: mcp.socketPath }),
        ...(options.extraReadOnly === undefined ? {} : { extraReadOnly: options.extraReadOnly }),
    });
    return { file: probe.program as string, args };
}

function rulesFor(input: {
    options: OuterSessionOptions;
    platform: NodeJS.Platform;
    home: string;
    env: NodeJS.ProcessEnv;
    mode: "off" | "filtered" | "open";
    sessionTmp: string;
    nodePath: string;
}): SandboxRules {
    const { options, platform, home, env, mode, sessionTmp, nodePath } = input;
    const rules = computeSandboxRules({
        sessionRoot: options.sessionRoot,
        cwd: options.cwd ?? options.sessionRoot,
        home,
        env,
        config: options.config,
        configDir: options.configDir,
        stateDir: options.stateDir,
        sessionTmp,
        extraWritableRoots: options.extraWritableRoots,
        extraProtectedPaths: options.extraProtectedPaths,
        forbiddenRootContains: options.forbiddenRootContains,
        roleReadOnly: options.roleReadOnly,
        platform,
        wsl: options.wsl,
        neededReadPaths: [nodePath, ...(options.neededReadPaths ?? [])],
    });
    if (rules.rootProblems.length > 0) throw new Error(`OS sandbox refused: ${rules.rootProblems.join("; ")}`);
    const program = options.argv[0];
    if (program === undefined || options.argv.length === 0) throw new Error("OS sandbox refused: empty argv");
    const programProblem = trustedProgramProblem(program, rules);
    if (programProblem !== undefined) throw new Error(`OS sandbox refused program: ${programProblem}`);
    if (mode === "filtered") {
        const nodeProblem = trustedProgramProblem(nodePath, rules);
        if (nodeProblem !== undefined) throw new Error(`OS sandbox refused node path: ${nodeProblem}`);
    }
    if (options.markerFile !== undefined) validateMarkerPath(options.markerFile, rules);
    return rules;
}

function combineAudits(
    first: { removed: readonly import("./types.ts").AuditEntry[] },
    second: { removed: readonly import("./types.ts").AuditEntry[] },
): { removed: readonly import("./types.ts").AuditEntry[] } {
    const seen = new Set<string>();
    const removed: import("./types.ts").AuditEntry[] = [];
    for (const entry of [...first.removed, ...second.removed]) {
        if (seen.has(entry.originalPath)) continue;
        seen.add(entry.originalPath);
        removed.push(entry);
    }
    return { removed };
}

function resultOf(input: {
    options: OuterSessionOptions;
    platform: NodeJS.Platform;
    probe: SandboxProbe;
    mode: "off" | "filtered" | "open";
    ran: OuterChildRun;
    startAudit: { removed: readonly import("./types.ts").AuditEntry[] };
    exitAudit: { removed: readonly import("./types.ts").AuditEntry[] };
    marker: boolean;
}): OuterSessionResult {
    const { options, platform, probe, mode, ran, startAudit, exitAudit, marker } = input;
    if (ran.error !== undefined) throw new Error(`OS sandbox failed to start: ${ran.error.message}`);
    const parsed = platform === "linux" ? parseBwrapJsonStatus(ran.statusRaw) : {};
    if (platform === "linux" && bwrapSetupFailed(ran.statusRaw, ran.signal)) {
        const detail = ran.stderr.trim().split("\n")[0];
        throw new Error(
            `OS sandbox failed to start command: ${detail || "bubblewrap failed before starting the command"}`,
        );
    }
    const capture = options.captureOutput === true;
    return {
        code: parsed.exitCode ?? ran.code,
        signal: ran.signal,
        backend: probe.backend,
        mode,
        audit: combineAudits(startAudit, exitAudit),
        ...(marker ? { marker: { pid: ran.childPid ?? 0, backend: probe.backend } } : {}),
        ...(capture ? { stdout: ran.stdout, stderr: ran.stderr } : {}),
    };
}

/** Runs one outer-sandboxed agent session. Rejects (fail closed) when the sandbox cannot start. */
export async function runOuterSession(options: OuterSessionOptions): Promise<OuterSessionResult> {
    const platform = options.platform ?? process.platform;
    const env = options.env ?? process.env;
    const home = options.home ?? (env.HOME || homedir());
    const mode = effectiveNetworkMode(options.config.sandbox.network.mode);
    if (options.config.problems.length > 0) {
        throw new Error("OS sandbox refused: jig.json has configuration problems — run `jig doctor`");
    }
    if (!options.config.sandbox.enabled) {
        throw new Error("OS sandbox refused: sandbox.enabled is false in jig.json");
    }
    const probe = await (options.probeFn
        ? options.probeFn()
        : probeSandbox({ env, home, platform, wsl: options.wsl, programs: options.config.sandbox.programs }));
    if (!probe.ok || probe.program === undefined) {
        const why =
            probe.fix === undefined ? (probe.reason ?? "OS sandbox unavailable") : `${probe.reason}. ${probe.fix}`;
        throw new Error(`OS sandbox refused to start an outer session: ${why}`);
    }
    const newSession = interactionGate(
        options.interactive === true,
        platform,
        options.readTiocsti ?? readLegacyTiocsti,
    );

    try {
        sweepSessionDirs();
    } catch {
        // A sweep failure never makes a session less safe.
    }
    const sessionTmp = makeSessionDir();
    let services: HostServices | undefined;
    let rules: SandboxRules | undefined;
    let exitAudited = false;
    let marker: ReturnType<typeof markerWriterFor> | undefined;
    let startAudit: { removed: readonly import("./types.ts").AuditEntry[] } = { removed: [] };
    try {
        const nodePath = options.nodePath ?? process.execPath;
        rules = rulesFor({ options, platform, home, env, mode, sessionTmp, nodePath });
        services = await startServices({ options, platform, mode, env });
        const innerTmpDir = platform === "linux" ? "/tmp" : canonicalPath(sessionTmp);
        const scrubbed = buildOuterSandboxEnv({
            hostEnv: env,
            config: options.config,
            rules,
            innerTmpDir,
            extraSet: services.extraSet,
        });
        startAudit = auditWorkspaceGuards(rules, options.stateDir);
        if (options.markerFile !== undefined) marker = markerWriterFor(options.markerFile);
        const cwd = canonicalPath(options.cwd ?? options.sessionRoot);
        const spawnCwd = existsSync(cwd) ? cwd : options.sessionRoot;
        const spec = spawnSpec({
            platform,
            probe,
            rules,
            options,
            mode,
            scrubbed,
            spawnCwd,
            newSession,
            ...(services.proxy === undefined ? {} : { proxy: services.proxy }),
            ...(services.mcp === undefined ? {} : { mcp: services.mcp }),
            nodePath,
        });
        const ran = await runOuterChild({
            spec,
            cwd: spawnCwd,
            env: scrubbed.env,
            capture: options.captureOutput === true,
            useJsonStatus: platform === "linux",
            interactive: options.interactive === true,
            onChildPid: (pid) => {
                marker?.write({
                    version: 1,
                    backend: probe.backend,
                    agent: options.agent,
                    sessionRoot: canonicalPath(options.sessionRoot),
                    pid,
                    startedAt: new Date().toISOString(),
                });
            },
        });
        const exitAudit = auditWorkspaceGuards(rules, options.stateDir);
        exitAudited = true;
        return resultOf({ options, platform, probe, mode, ran, startAudit, exitAudit, marker: marker !== undefined });
    } finally {
        if (rules !== undefined && !exitAudited) {
            try {
                auditWorkspaceGuards(rules, options.stateDir);
            } catch {
                // Audit failure never hides the session error.
            }
        }
        marker?.remove();
        if (services?.proxy !== undefined) await services.proxy.close().catch(() => undefined);
        if (services?.mcp !== undefined) await services.mcp.close().catch(() => undefined);
        removeSessionDir(sessionTmp);
    }
}
