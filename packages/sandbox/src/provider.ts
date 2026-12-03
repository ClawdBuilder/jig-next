// Managed OS sandbox implementing `SandboxProvider`: probes on start, manages a per-session persistent `/tmp`,
// optionally runs the filtered proxy (injected so the pure core never imports `node:http`/`node:net`), distinguishes
// bwrap setup failure from command exit via `--json-status-fd 3`, cleans/redacts/caps output, and audits workspace
// guards before and after every command.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { createRedactor } from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig, ProtectedPath } from "@clawdbuilder/jig-policy";
import type { SandboxRunOptions, SandboxRunResult } from "@clawdbuilder/jig-protocol";
import { auditWorkspaceGuards, formatAuditReport } from "./audit.ts";
import { scrubSandboxEnv } from "./env.ts";
import { buildLinuxBwrapArgs, bwrapSetupFailed, effectiveNetworkMode, parseBwrapJsonStatus } from "./linux.ts";
import { buildMacosSandboxArgs } from "./macos.ts";
import { canonicalPath, canWritePath, computeSandboxRules, detectWsl } from "./paths.ts";
import { probeSandbox } from "./probe.ts";
import type {
    ManagedSandbox,
    SandboxAuditReport,
    SandboxProbe,
    SandboxRules,
    StreamRunOptions,
    StreamRunResult,
} from "./types.ts";

const DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024;
/** ANSI/OSC/CSI terminal control codes stripped from command output. */
const ANSI_ESCAPE = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-9;?]*[ -/]*[@-~]|[@-Z\\-_])/g;
const SANDBOX_BLOCK_HINT = /Read-only file system|Device or resource busy|Permission denied/i;

export interface ProxyLauncher {
    start(options: { allowedDomains: readonly string[]; deniedDomains: readonly string[] }): Promise<{
        socketPath?: string;
        port?: number;
        close(): Promise<void>;
    }>;
}

export interface CreateSandboxOptions {
    sessionRoot: string;
    home?: string;
    env?: NodeJS.ProcessEnv;
    config: LoadedPolicyConfig;
    configDir: string;
    stateDir: string;
    extraProtectedPaths?: readonly ProtectedPath[];
    forbiddenRootContains?: readonly string[];
    roleReadOnly?: boolean;
    platform?: NodeJS.Platform;
    wsl?: boolean;
    nodePath?: string;
    neededReadPaths?: readonly string[];
    /** Override probe for unit tests. */
    probeFn?: () => Promise<SandboxProbe>;
    /** Optional proxy launcher used when `network.mode === "filtered"`. Injected to keep core free of `node:http`. */
    proxyLauncher?: ProxyLauncher;
}

/** Strips ANSI escape codes and NUL bytes from output text. */
export function stripTerminalCodes(text: string): string {
    return text.replace(ANSI_ESCAPE, "").replace(/\0/g, "");
}

/** Keeps the last `maxBytes` UTF-8 bytes of `text`, returning `{ text, truncated }`. */
export function tailBytes(text: string, maxBytes: number): { text: string; truncated: boolean } {
    const buf = Buffer.from(text, "utf8");
    if (buf.length <= maxBytes) return { text, truncated: false };
    let start = buf.length - maxBytes;
    // Advance past UTF-8 continuation bytes so we never split a multibyte character.
    while (start < buf.length && (buf[start]! & 0xc0) === 0x80) start++;
    return { text: buf.subarray(start).toString("utf8"), truncated: true };
}

/** Picks an inner shell inside the sandbox: `/bin/bash` when present (models write bashisms), else `/bin/sh`. */
export function defaultInnerShell(preferred?: string): string {
    if (preferred !== undefined && preferred !== "" && existsSync(preferred)) return preferred;
    if (existsSync("/bin/bash")) return "/bin/bash";
    return "/bin/sh";
}

function makeSessionTmpDir(platform: NodeJS.Platform): string {
    const uid = typeof process.getuid === "function" ? process.getuid() : 0;
    const base = platform === "linux" ? "/tmp" : tmpdir();
    const dir = path.join(base, `jig-sb-${uid}-${randomBytes(6).toString("hex")}`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return canonicalPath(dir);
}

/** One-line guidance when sandbox output shows an OS filesystem block. */
export function explainSandboxBlock(output: string): string | undefined {
    if (!SANDBOX_BLOCK_HINT.test(output)) return undefined;
    if (/\.git\/(config|hooks)/i.test(output)) {
        return "Jig's sandbox locks .git/config and .git/hooks read-only so commands cannot plant hooks or fsmonitor; use Jig's pr/workflow tools or ask the person outside the sandbox.";
    }
    if (/Read-only file system/i.test(output)) {
        return "Jig's sandbox mounts files outside the workspace read-only; if a build cache or folder must be writable, ask the person to add it to sandbox.allowWrite in jig.json.";
    }
    if (/Permission denied/i.test(output)) {
        return "Jig's sandbox hides credentials and secret files; do not work around this—use Jig's connectors or ask the person.";
    }
    return undefined;
}

/** Kills a child process group cleanly (SIGTERM, then SIGKILL after 1.5s). */
function killChildGroup(child: ChildProcess): void {
    const pid = child.pid;
    if (pid === undefined) return;
    try {
        process.kill(-pid, "SIGTERM");
    } catch {
        try {
            child.kill("SIGTERM");
        } catch {
            // Already exited.
        }
    }
    const force = setTimeout(() => {
        try {
            process.kill(-pid, "SIGKILL");
        } catch {
            // Already gone.
        }
    }, 1_500);
    force.unref();
}

interface SpawnSpec {
    program: string;
    args: string[];
    env: Record<string, string>;
    cwd: string;
    useJsonStatusFd: boolean;
}

function runSpawned(
    spec: SpawnSpec,
    options: {
        timeoutMs?: number;
        signal?: AbortSignal;
        redactor: ReturnType<typeof createRedactor>;
        onData?: (chunk: string) => void;
        /** Told of the child as soon as it is spawned, and again (with `false`) once it is gone. */
        track?: (child: ChildProcess, alive: boolean) => void;
    },
): Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
    output: string;
    timedOut: boolean;
    setupFailed: boolean;
    stderrOnly: string;
}> {
    return new Promise((resolve, reject) => {
        if (options.signal?.aborted === true) {
            reject(new Error("command cancelled before start"));
            return;
        }
        const stdio: ("ignore" | "pipe")[] = spec.useJsonStatusFd
            ? ["ignore", "pipe", "pipe", "pipe"]
            : ["ignore", "pipe", "pipe"];
        const child = spawn(spec.program, spec.args, {
            cwd: spec.cwd,
            env: spec.env,
            detached: true,
            stdio,
        });
        options.track?.(child, true);
        child.once("exit", () => options.track?.(child, false));

        let combined = "";
        let stderrOnly = "";
        let statusRaw = "";
        let timedOut = false;
        let settled = false;

        const handleChunk = (raw: Buffer, isErr: boolean): void => {
            const clean = options.redactor.text(stripTerminalCodes(raw.toString("utf8")));
            combined += clean;
            if (isErr) stderrOnly += clean;
            options.onData?.(clean);
        };

        child.stdout?.on("data", (chunk: Buffer) => handleChunk(chunk, false));
        child.stderr?.on("data", (chunk: Buffer) => handleChunk(chunk, true));
        if (spec.useJsonStatusFd && child.stdio[3] !== undefined && child.stdio[3] !== null) {
            child.stdio[3].on("data", (chunk: Buffer) => {
                statusRaw += chunk.toString("utf8");
            });
        }

        let timer: ReturnType<typeof setTimeout> | undefined;
        if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
            timer = setTimeout(() => {
                timedOut = true;
                killChildGroup(child);
            }, options.timeoutMs);
            timer.unref();
        }

        const onAbort = (): void => {
            killChildGroup(child);
        };
        options.signal?.addEventListener("abort", onAbort, { once: true });

        const cleanup = (): void => {
            if (timer !== undefined) clearTimeout(timer);
            options.signal?.removeEventListener("abort", onAbort);
        };

        child.once("error", (error) => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(error);
        });

        child.once("close", (code, sig) => {
            if (settled) return;
            settled = true;
            cleanup();
            if (options.signal?.aborted === true && !timedOut) {
                reject(new Error("command cancelled"));
                return;
            }
            const parsedStatus = spec.useJsonStatusFd ? parseBwrapJsonStatus(statusRaw) : {};
            const setupFailed = spec.useJsonStatusFd && !timedOut && bwrapSetupFailed(statusRaw, sig);
            const rawCode = parsedStatus.exitCode ?? code;
            const effectiveCode = timedOut || sig !== null || (rawCode !== null && rawCode > 128) ? null : rawCode;
            resolve({
                code: effectiveCode,
                signal: sig,
                output: combined,
                timedOut,
                setupFailed,
                stderrOnly,
            });
        });
    });
}

function buildSpawnSpec(input: {
    probe: SandboxProbe;
    rules: SandboxRules;
    scrubbed: ReturnType<typeof scrubSandboxEnv>;
    mode: "off" | "filtered" | "open";
    command: string;
    innerShell: string;
    spawnCwd: string;
    proxyHandle?: { socketPath?: string; port?: number };
    nodePath: string;
}): SpawnSpec {
    const program = input.probe.program!;
    if (input.probe.backend === "bwrap") {
        const args = buildLinuxBwrapArgs({
            rules: input.rules,
            scrubbed: input.scrubbed,
            mode: input.mode,
            command: input.command,
            innerShell: input.innerShell,
            cwd: input.spawnCwd,
            supportsDisableUserns: input.probe.supportsDisableUserns === true,
            jsonStatusFd: 3,
            ...(input.proxyHandle?.socketPath === undefined ? {} : { proxySocket: input.proxyHandle.socketPath }),
            nodePath: input.nodePath,
        });
        return { program, args, env: input.scrubbed.env, cwd: input.spawnCwd, useJsonStatusFd: true };
    }
    const args = buildMacosSandboxArgs({
        rules: input.rules,
        mode: input.mode,
        command: input.command,
        innerShell: input.innerShell,
        ...(input.proxyHandle?.port === undefined ? {} : { proxyPort: input.proxyHandle.port }),
    });
    return { program, args, env: input.scrubbed.env, cwd: input.spawnCwd, useJsonStatusFd: false };
}

function macProxyEnv(
    platform: NodeJS.Platform,
    mode: "off" | "filtered" | "open",
    proxyPort: number | undefined,
    extra: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
    const out: Record<string, string> = { ...(extra ?? {}) };
    if (platform === "darwin" && mode === "filtered" && proxyPort !== undefined) {
        const proxyUrl = `http://127.0.0.1:${proxyPort}`;
        out.HTTP_PROXY = proxyUrl;
        out.HTTPS_PROXY = proxyUrl;
        out.http_proxy = proxyUrl;
        out.https_proxy = proxyUrl;
        out.NO_PROXY = "";
        out.no_proxy = "";
        out.NODE_USE_ENV_PROXY = "1";
    }
    return out;
}

function appendAuditText(output: string, auditText: string): string {
    if (auditText === "") return output;
    const sep = output === "" || output.endsWith("\n") ? "" : "\n";
    return `${output}${sep}${auditText}\n`;
}

function finalizeRun(
    ran: Awaited<ReturnType<typeof runSpawned>>,
    rules: SandboxRules,
    stateDir: string,
    maxOutputBytes: number | undefined,
    startedAt: number,
): StreamRunResult {
    if (ran.setupFailed) {
        const detail = ran.stderrOnly.trim().split("\n")[0] ?? "bubblewrap failed before starting the command";
        throw new Error(`OS sandbox failed to start command: ${detail}`);
    }
    const audit = auditWorkspaceGuards(rules, stateDir);
    const fullOutput = appendAuditText(ran.output, formatAuditReport(audit));
    const hint = ran.code !== 0 ? explainSandboxBlock(fullOutput) : undefined;
    const capped = tailBytes(fullOutput, maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES);
    return {
        code: ran.code,
        output: capped.text,
        fullOutput,
        timedOut: ran.timedOut,
        truncated: capped.truncated,
        wallTimeSeconds: (Date.now() - startedAt) / 1000,
        audit,
        ...(hint === undefined ? {} : { hint }),
    };
}

/** Creates a session-scoped OS sandbox implementing `SandboxProvider`. */
export function createSandbox(options: CreateSandboxOptions): ManagedSandbox {
    const env = options.env ?? process.env;
    const home = options.home ?? (env.HOME || homedir());
    const platform = options.platform ?? process.platform;
    const wsl = options.wsl ?? detectWsl(platform);
    const sessionTmp = makeSessionTmpDir(platform);
    const effectiveMode = effectiveNetworkMode(options.config.sandbox.network.mode);
    const everGrantedRoots = new Set<string>([sessionTmp]);
    /** Sandboxed commands still running, so that `stop` can end them with the session. */
    const children = new Set<ChildProcess>();
    const track = (child: ChildProcess, alive: boolean): void => {
        if (alive) children.add(child);
        else children.delete(child);
    };

    let probeResult: SandboxProbe | undefined;
    let proxyHandle: { socketPath?: string; port?: number; close(): Promise<void> } | undefined;
    let proxyProblem: string | undefined;
    let stopped = false;

    const rulesFor = (cwd: string, extraWritableRoots?: readonly string[]): SandboxRules => {
        const rules = computeSandboxRules({
            sessionRoot: options.sessionRoot,
            cwd,
            home,
            env,
            config: options.config,
            configDir: options.configDir,
            stateDir: options.stateDir,
            sessionTmp,
            extraWritableRoots,
            extraProtectedPaths: options.extraProtectedPaths,
            forbiddenRootContains: options.forbiddenRootContains,
            roleReadOnly: options.roleReadOnly,
            platform,
            wsl,
            neededReadPaths: [options.nodePath ?? process.execPath, ...(options.neededReadPaths ?? [])],
        });
        for (const root of rules.writableRoots) everGrantedRoots.add(root);
        return rules;
    };

    const initialRules = rulesFor(options.sessionRoot);

    const readyPromise = (async (): Promise<void> => {
        if (!options.config.sandbox.enabled) {
            probeResult = { ok: false, backend: "none", reason: "sandbox.enabled is false in jig.json" };
            return;
        }
        if (options.config.problems.length > 0) {
            probeResult = {
                ok: false,
                backend: "none",
                reason: "jig.json has configuration problems, so the sandbox refuses to run commands",
                fix: "Run `jig doctor` and fix the configuration problems",
            };
            return;
        }
        if (initialRules.rootProblems.length > 0) {
            probeResult = {
                ok: false,
                backend: "none",
                reason: initialRules.rootProblems.join("; "),
                fix: "Start the session inside a project folder (not your home folder, /, or a folder containing Jig/agent config or state)",
            };
            return;
        }
        probeResult = await (options.probeFn
            ? options.probeFn()
            : probeSandbox({ env, home, platform, wsl, programs: options.config.sandbox.programs }));
        if (!probeResult.ok) return;
        if (effectiveMode === "filtered") {
            if (options.proxyLauncher === undefined) {
                proxyProblem = "filtered network mode requires a proxy launcher";
            } else {
                try {
                    proxyHandle = await options.proxyLauncher.start({
                        allowedDomains: options.config.sandbox.network.allowedDomains,
                        deniedDomains: options.config.sandbox.network.deniedDomains,
                    });
                } catch (error) {
                    proxyProblem = `filtered network proxy failed to start: ${error instanceof Error ? error.message : String(error)}`;
                }
            }
        }
        // Stateless startup sweep of any leftover guarded items.
        auditWorkspaceGuards(initialRules, options.stateDir);
    })();

    const isActive = (): boolean =>
        !stopped &&
        options.config.sandbox.enabled &&
        options.config.problems.length === 0 &&
        initialRules.rootProblems.length === 0 &&
        probeResult?.ok === true &&
        proxyProblem === undefined;

    const noteText = (): string | undefined => {
        if (!options.config.sandbox.enabled) return "OS sandbox is disabled by sandbox.enabled: false in jig.json";
        if (proxyProblem !== undefined) return proxyProblem;
        if (probeResult !== undefined && !probeResult.ok) {
            return probeResult.fix === undefined ? probeResult.reason : `${probeResult.reason}. ${probeResult.fix}`;
        }
        return undefined;
    };

    const exec = async (command: string, runOptions: StreamRunOptions): Promise<StreamRunResult> => {
        await readyPromise;
        if (stopped) throw new Error("sandbox is stopped");
        if (command.includes("\0")) throw new Error("command contains NUL byte");
        if (!isActive() || probeResult?.program === undefined) {
            const why = noteText() ?? "OS sandbox is not active";
            throw new Error(`OS sandbox refused to run command: ${why}`);
        }
        const rules = rulesFor(runOptions.cwd, runOptions.writableRoots);
        if (rules.rootProblems.length > 0) {
            throw new Error(`OS sandbox refused to run command: ${rules.rootProblems.join("; ")}`);
        }
        // Pre-command sweep so a previously killed command's planted files are cleaned first.
        auditWorkspaceGuards(rules, options.stateDir);

        const innerTmpDir = platform === "linux" ? "/tmp" : sessionTmp;
        const scrubbed = scrubSandboxEnv(env, {
            config: options.config,
            secretPaths: rules.allSecrets,
            innerTmpDir,
            extraSet: macProxyEnv(platform, effectiveMode, proxyHandle?.port, runOptions.extraEnv),
        });
        const redactor = createRedactor();
        for (const value of scrubbed.redactedValues) redactor.register(value);

        const realCwd = canonicalPath(runOptions.cwd);
        const spawnCwd = existsSync(realCwd) ? realCwd : options.sessionRoot;
        const spec = buildSpawnSpec({
            probe: probeResult,
            rules,
            scrubbed,
            mode: effectiveMode,
            command,
            innerShell: defaultInnerShell(runOptions.shell),
            spawnCwd,
            ...(proxyHandle === undefined ? {} : { proxyHandle }),
            nodePath: options.nodePath ?? process.execPath,
        });

        const started = Date.now();
        let completed = false;
        try {
            const ran = await runSpawned(spec, {
                ...(runOptions.timeoutMs === undefined ? {} : { timeoutMs: runOptions.timeoutMs }),
                ...(runOptions.signal === undefined ? {} : { signal: runOptions.signal }),
                redactor,
                ...(runOptions.onData === undefined ? {} : { onData: runOptions.onData }),
                track,
            });
            const result = finalizeRun(ran, rules, options.stateDir, runOptions.maxOutputBytes, started);
            completed = true;
            return result;
        } finally {
            if (!completed) auditWorkspaceGuards(rules, options.stateDir);
        }
    };

    return {
        get active() {
            return isActive();
        },
        get backend() {
            return probeResult?.backend ?? "none";
        },
        get mode() {
            return isActive() ? effectiveMode : undefined;
        },
        get effectiveMode() {
            return effectiveMode;
        },
        get note() {
            return noteText();
        },
        get sessionTmp() {
            return sessionTmp;
        },
        get proxySocket() {
            return proxyHandle?.socketPath;
        },
        get proxyPort() {
            return proxyHandle?.port;
        },
        canWrite(targetPath: string): boolean {
            // Fail closed on WSL unless interop is proven blocked.
            if (wsl && probeResult?.wslInteropBlocked !== true) return true;
            if (!isActive()) return true;
            return canWritePath(initialRules, targetPath, everGrantedRoots);
        },
        allowedFolders: () => [...initialRules.writableRoots],
        whenReady: () => readyPromise,
        async probe(): Promise<SandboxProbe> {
            await readyPromise;
            return probeResult ?? { ok: false, backend: "none", reason: "probe did not complete" };
        },
        exec,
        async run(command: string, runOptions: SandboxRunOptions): Promise<SandboxRunResult> {
            const res = await exec(command, runOptions);
            return { code: res.code, output: res.output, timedOut: res.timedOut, truncated: res.truncated };
        },
        sweep(): SandboxAuditReport {
            return auditWorkspaceGuards(initialRules, options.stateDir);
        },
        async stop(): Promise<void> {
            if (stopped) return;
            stopped = true;
            for (const child of children) killChildGroup(child);
            children.clear();
            await proxyHandle?.close().catch(() => undefined);
            proxyHandle = undefined;
            rmSync(sessionTmp, { recursive: true, force: true });
        },
    };
}
