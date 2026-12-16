// Universal outer sandbox session supervisor: probes fail-closed, computes rules, starts host services (filtered proxy
// and one-shot MCP socket + gateway child), spawns the sandboxed agent argv, audits workspace guards at start and exit,
// writes an optional host attestation marker, and cleans up everything it made.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import type { LoadedPolicyConfig, ProtectedPath } from "@clawdbuilder/jig-policy";
import { auditWorkspaceGuards } from "./audit.ts";
import { canonicalPath } from "./git-discovery.ts";
import { buildLinuxBwrapArgs, bwrapSetupFailed, parseBwrapJsonStatus } from "./linux.ts";
import type { LlmProxyOptions, RunningLlmProxy } from "./llm-proxy.ts";
import { buildMacosSandboxArgs } from "./macos.ts";
import { makeSessionDir, removeSessionDir, sweepSessionDirs } from "./mcp-socket.ts";
import type { McpSocket } from "./mcp-socket.ts";
import { effectiveNetworkMode } from "./mode.ts";
import { computeSandboxRules } from "./paths.ts";
import { probeSandbox } from "./probe.ts";
import { runOuterChild } from "./session-child.ts";
import type { OuterChildRun } from "./session-child.ts";
import { buildOuterSandboxEnv, readLegacyTiocsti, trustedProgramProblem } from "./session-env.ts";
import { markerWriterFor, validateMarkerPath } from "./session-marker.ts";
import { startHostServices } from "./session-services.ts";
import type { HostServices, OuterGatewayCommand, OuterProxyLauncher } from "./session-services.ts";
import type { SandboxBackend, SandboxProbe, SandboxRules } from "./types.ts";

export type { OuterGatewayCommand, OuterProxyLauncher } from "./session-services.ts";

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
    /** Optional host LLM auth proxy config, started and stopped with the session. */
    readonly llmProxy?: LlmProxyOptions;
    /** Pre-started host LLM proxy Unix socket path on Linux. */
    readonly llmSocket?: string;
    /** Pre-started host LLM proxy localhost port on macOS. */
    readonly llmPort?: number;
    /** Pre-started LLM sandbox env (template on Linux, actual base URL on macOS). */
    readonly llmEnv?: Readonly<Record<string, string>>;
    /** Host Unix socket path of the hook broker, mounted/allow-listed and exposed as JIG_HOOK_SOCKET. */
    readonly hookSocket?: string;
    /** When > 0, runs the workspace guard audit periodically while the session runs. */
    readonly auditIntervalMs?: number;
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
    llm?: RunningLlmProxy;
    nodePath: string;
}): { file: string; args: string[] } {
    const { platform, probe, rules, options, mode, scrubbed, spawnCwd, newSession, proxy, mcp, llm } = input;
    const llmSocket = llm?.socketPath ?? options.llmSocket;
    const llmEnvTemplate = llm?.envTemplate ?? options.llmEnv;
    const llmPort = llm?.port ?? options.llmPort;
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
            ...(llmSocket === undefined ? {} : { llmSocket }),
            ...(llmEnvTemplate === undefined ? {} : { llmEnvTemplate }),
            ...(options.hookSocket === undefined ? {} : { hookSocket: options.hookSocket }),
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
        ...(llmPort === undefined ? {} : { llmPort }),
        ...(options.hookSocket === undefined ? {} : { hookSocket: options.hookSocket }),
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
    needsBridgeNode: boolean;
}): SandboxRules {
    const { options, platform, home, env, mode, sessionTmp, nodePath, needsBridgeNode } = input;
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
        neededReadPaths: [
            nodePath,
            ...(options.argv[0] === undefined ? [] : [options.argv[0]]),
            ...(options.neededReadPaths ?? []),
        ],
    });
    if (rules.rootProblems.length > 0) throw new Error(`OS sandbox refused: ${rules.rootProblems.join("; ")}`);
    const program = options.argv[0];
    if (program === undefined || options.argv.length === 0) throw new Error("OS sandbox refused: empty argv");
    const programProblem = trustedProgramProblem(program, rules);
    if (programProblem !== undefined) throw new Error(`OS sandbox refused program: ${programProblem}`);
    if (mode === "filtered" || needsBridgeNode) {
        const nodeProblem = trustedProgramProblem(nodePath, rules);
        if (nodeProblem !== undefined) throw new Error(`OS sandbox refused node path: ${nodeProblem}`);
    }
    if (options.markerFile !== undefined) validateMarkerPath(options.markerFile, rules);
    return rules;
}

function startPeriodicAudit(
    rules: SandboxRules,
    stateDir: string,
    intervalMs: number | undefined,
    removed: import("./types.ts").AuditEntry[],
): ReturnType<typeof setInterval> | undefined {
    if (intervalMs === undefined || intervalMs <= 0) return undefined;
    const timer = setInterval(() => {
        try {
            const report = auditWorkspaceGuards(rules, stateDir);
            removed.push(...report.removed);
        } catch {
            // A periodic audit failure never breaks or weakens the session.
        }
    }, intervalMs);
    timer.unref();
    return timer;
}

function combineAudits(...reports: readonly { removed: readonly import("./types.ts").AuditEntry[] }[]): {
    removed: readonly import("./types.ts").AuditEntry[];
} {
    const seen = new Set<string>();
    const removed: import("./types.ts").AuditEntry[] = [];
    for (const entry of reports.flatMap((report) => [...report.removed])) {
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
    periodicAudit: { removed: readonly import("./types.ts").AuditEntry[] };
    marker: boolean;
}): OuterSessionResult {
    const { options, platform, probe, mode, ran, startAudit, exitAudit, periodicAudit, marker } = input;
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
        audit: combineAudits(startAudit, exitAudit, periodicAudit),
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
    const needsBridgeNode =
        platform === "linux" &&
        (options.llmProxy !== undefined || (options.llmSocket !== undefined && options.llmSocket !== ""));
    let services: HostServices | undefined;
    let rules: SandboxRules | undefined;
    let exitAudited = false;
    let marker: ReturnType<typeof markerWriterFor> | undefined;
    let auditTimer: ReturnType<typeof setInterval> | undefined;
    const periodicRemoved: import("./types.ts").AuditEntry[] = [];
    let startAudit: { removed: readonly import("./types.ts").AuditEntry[] } = { removed: [] };
    try {
        const nodePath = options.nodePath ?? process.execPath;
        rules = rulesFor({ options, platform, home, env, mode, sessionTmp, nodePath, needsBridgeNode });
        services = await startHostServices({
            sessionRoot: options.sessionRoot,
            config: options.config,
            platform,
            mode,
            env,
            ...(options.sandboxEnv === undefined ? {} : { sandboxEnv: options.sandboxEnv }),
            ...(options.proxyLauncher === undefined ? {} : { proxyLauncher: options.proxyLauncher }),
            ...(options.llmProxy === undefined ? {} : { llmProxy: options.llmProxy }),
            ...(options.llmEnv === undefined ? {} : { llmEnv: options.llmEnv }),
            ...(options.gatewayCommand === undefined ? {} : { gatewayCommand: options.gatewayCommand }),
            ...(options.hookSocket === undefined ? {} : { hookSocket: options.hookSocket }),
        });
        const innerTmpDir = platform === "linux" ? "/tmp" : canonicalPath(sessionTmp);
        const scrubbed = buildOuterSandboxEnv({
            hostEnv: env,
            config: options.config,
            rules,
            innerTmpDir,
            extraSet: services.extraSet,
        });
        startAudit = auditWorkspaceGuards(rules, options.stateDir);
        auditTimer = startPeriodicAudit(rules, options.stateDir, options.auditIntervalMs, periodicRemoved);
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
            ...(services.llm === undefined ? {} : { llm: services.llm }),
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
        return resultOf({
            options,
            platform,
            probe,
            mode,
            ran,
            startAudit,
            exitAudit,
            periodicAudit: { removed: periodicRemoved },
            marker: marker !== undefined,
        });
    } finally {
        if (auditTimer !== undefined) clearInterval(auditTimer);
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
        if (services?.llm !== undefined) await services.llm.close().catch(() => undefined);
        removeSessionDir(sessionTmp);
    }
}
