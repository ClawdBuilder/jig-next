// The host hook broker for outer sandbox sessions. Claude Code's outer hook client sends line-delimited JSON over a
// private per-session Unix socket; this broker validates every message as untrusted input, evaluates the hook with the
// host's policy engine and state folder, writes records/usage on the host, and rates/bounds work so a Bash child
// cannot DoS it. It never accepts approvals, settings or hold writes.
import { chmodSync, existsSync, mkdtempSync, realpathSync, rmSync, statSync, unlinkSync } from "node:fs";
import net from "node:net";
import type { Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { resolveConfigFile, stateDir } from "@clawdbuilder/jig-policy";
import { handleHook } from "./hook-runtime.ts";
import { claudeConfigDir, folderOption } from "./protected.ts";
import { denyOutput } from "./translate.ts";

export interface HookRateLimitOptions {
    /** Requests allowed per window (default 300). */
    max?: number;
    /** Alias for `max`. */
    maxRequests?: number;
    /** Window length in milliseconds (default 60000). */
    windowMs?: number;
    /** Burst capacity before refilling (default 60). */
    burst?: number;
}

export interface ClaudeHookBrokerOptions {
    /** Session workspace root; the host hook's CLAUDE_PROJECT_DIR. */
    sessionRoot: string;
    /** Host environment (never the sandbox's). Default: this process's. */
    env?: NodeJS.ProcessEnv;
    /** Alias for `env`. */
    hostEnv?: NodeJS.ProcessEnv;
    home?: string;
    /** Host folder holding jig.json. Default: resolved from the host environment. */
    configDir?: string;
    /** Host Jig state folder. Default: resolved from the host environment. */
    stateDir?: string;
    /** Host Claude Code profile folder. Default: CLAUDE_CONFIG_DIR or ~/.claude. */
    claudeConfigDir?: string;
    /** Extra host environment values (for example headless JIG_RUN_ID/JIG_TICKET). Critical paths cannot be overridden. */
    extraEnv?: NodeJS.ProcessEnv;
    /** Trusted plugin root to protect, when known. */
    pluginRoot?: string;
    /** Extra workspace roots the agent may run in. */
    allowedRoots?: readonly string[];
    /** Short temp root. Default /tmp when present, else the system temp folder. */
    tempRoot?: string;
    socketName?: string;
    platform?: NodeJS.Platform;
    /** Max incoming line bytes (default 512 KiB). */
    maxLineBytes?: number;
    /** Per-socket idle timeout (default 5000 ms). */
    idleTimeoutMs?: number;
    /** Rate limit settings, configurable for tests. */
    rateLimit?: HookRateLimitOptions;
    now?: () => Date;
}

export interface ClaudeHookBrokerStats {
    requests: number;
    rejected: number;
    rateLimited: number;
}

export interface RunningClaudeHookBroker {
    readonly socketDir: string;
    readonly socketPath: string;
    stats(): ClaudeHookBrokerStats;
    close(): Promise<void>;
}

const KNOWN_EVENTS = new Set([
    "SessionStart",
    "PreToolUse",
    "PostToolUse",
    "PostToolUseFailure",
    "Stop",
    "SubagentStop",
    "SessionEnd",
]);
const REJECT_REASON = "Jig rejected this hook message, so this call is blocked.";
const DEFAULT_MAX_LINE_BYTES = 512 * 1024;
const DEFAULT_IDLE_TIMEOUT_MS = 5000;

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const textOf = (value: unknown, max: number): string | undefined => {
    if (typeof value !== "string" || value === "" || value.includes("\0")) return undefined;
    return value.length > max ? value.slice(0, max) : value;
};

function isInside(child: string, parent: string): boolean {
    const rel = path.relative(parent, child);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function canonical(file: string): string {
    try {
        return realpathSync(file);
    } catch {
        return path.resolve(file);
    }
}

function safeCwd(value: unknown, allowedRoots: readonly string[]): string | undefined {
    const raw = textOf(value, 4096);
    if (raw === undefined || !path.isAbsolute(raw)) return undefined;
    const resolved = path.resolve(raw);
    let real: string;
    try {
        real = realpathSync(resolved);
        if (!statSync(real).isDirectory()) return undefined;
    } catch {
        return undefined;
    }
    return allowedRoots.some((root) => isInside(real, root)) ? real : undefined;
}

function transcriptRestrictor(projectsDir: string): (value: unknown) => string | undefined {
    let realProjects: string | undefined;
    try {
        if (statSync(projectsDir).isDirectory()) realProjects = realpathSync(projectsDir);
    } catch {
        realProjects = undefined;
    }
    return (value: unknown): string | undefined => {
        if (realProjects === undefined) return undefined;
        const raw = textOf(value, 4096);
        if (raw === undefined || !path.isAbsolute(raw) || !raw.endsWith(".jsonl")) return undefined;
        let real: string;
        try {
            real = realpathSync(raw);
            if (!statSync(real).isFile()) return undefined;
        } catch {
            return undefined;
        }
        if (!real.endsWith(".jsonl")) return undefined;
        if (real === realProjects || !isInside(real, realProjects)) return undefined;
        return real;
    };
}

interface SanitizeContext {
    readonly allowedRoots: readonly string[];
    readonly transcript: (value: unknown) => string | undefined;
}

/** Keeps only validated known payload fields; unknown events and non-objects return undefined. */
function sanitizeHookPayload(payload: Json, context: SanitizeContext): Json | undefined {
    const event = payload.hook_event_name;
    if (typeof event !== "string" || !KNOWN_EVENTS.has(event)) return undefined;
    const clean: Json = { hook_event_name: event };
    const session = textOf(payload.session_id, 256);
    if (session !== undefined) clean.session_id = session;
    const cwd = safeCwd(payload.cwd, context.allowedRoots);
    if (cwd !== undefined) clean.cwd = cwd;
    const toolName = textOf(payload.tool_name, 512);
    if (toolName !== undefined) clean.tool_name = toolName;
    if (isRecord(payload.tool_input)) clean.tool_input = payload.tool_input;
    if (payload.tool_response !== undefined) clean.tool_response = payload.tool_response;
    const transcript = context.transcript(payload.transcript_path);
    if (transcript !== undefined) clean.transcript_path = transcript;
    const agentTranscript = context.transcript(payload.agent_transcript_path);
    if (agentTranscript !== undefined) clean.agent_transcript_path = agentTranscript;
    const agentType = textOf(payload.agent_type, 256);
    if (agentType !== undefined) clean.agent_type = agentType;
    const agentId = textOf(payload.agent_id, 256);
    if (agentId !== undefined) clean.agent_id = agentId;
    return clean;
}

/** Reads the line-delimited request envelope `{ payload }` or raw hook JSON; rejects anything else. */
function parseIncoming(line: string): Json | undefined {
    let value: unknown;
    try {
        value = JSON.parse(line);
    } catch {
        return undefined;
    }
    if (!isRecord(value)) return undefined;
    if (typeof value.payload === "string") {
        let inner: unknown;
        try {
            inner = JSON.parse(value.payload);
        } catch {
            return undefined;
        }
        return isRecord(inner) ? inner : undefined;
    }
    return typeof value.hook_event_name === "string" ? value : undefined;
}

function positive(value: number | undefined, fallback: number): number {
    return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function createRateLimiter(options: HookRateLimitOptions | undefined, now: () => Date): () => boolean {
    const max = positive(options?.max ?? options?.maxRequests, 300);
    const windowMs = positive(options?.windowMs, 60_000);
    const burst = positive(options?.burst, 60);
    const perMs = max / windowMs;
    let tokens = burst;
    let last = now().getTime();
    return () => {
        const current = now().getTime();
        const elapsed = Math.max(0, current - last);
        last = current;
        tokens = Math.min(burst, tokens + elapsed * perMs);
        if (tokens >= 1) {
            tokens -= 1;
            return true;
        }
        return false;
    };
}

function hostEnvFor(options: ClaudeHookBrokerOptions, home: string, sessionRoot: string): NodeJS.ProcessEnv {
    const env = options.hostEnv ?? options.env ?? process.env;
    const state = options.stateDir !== undefined ? path.resolve(options.stateDir) : stateDir(env);
    const explicitDir =
        options.configDir !== undefined
            ? path.resolve(options.configDir)
            : folderOption(env.CLAUDE_PLUGIN_OPTION_JIG_CONFIG_DIR, home);
    const resolved = resolveConfigFile({
        ...(explicitDir === undefined ? {} : { explicitDir }),
        env,
    });
    const jigConfigDir = explicitDir ?? resolved.dir;
    const claudeDir = path.resolve(options.claudeConfigDir ?? claudeConfigDir(env, home));
    return {
        ...env,
        ...(options.extraEnv ?? {}),
        HOME: home,
        JIG_STATE_DIR: state,
        CLAUDE_CONFIG_DIR: claudeDir,
        CLAUDE_PLUGIN_OPTION_JIG_CONFIG_DIR: jigConfigDir,
        CLAUDE_PROJECT_DIR: sessionRoot,
        ...(options.pluginRoot === undefined ? {} : { CLAUDE_PLUGIN_ROOT: options.pluginRoot }),
    };
}

/** Starts the host hook broker. Rejects (fail closed) if the socket cannot be created. */
export async function startClaudeHookBroker(options: ClaudeHookBrokerOptions): Promise<RunningClaudeHookBroker> {
    if (!path.isAbsolute(options.sessionRoot)) {
        throw new Error("hook broker sessionRoot must be an absolute path");
    }
    const platform = options.platform ?? process.platform;
    const env = options.hostEnv ?? options.env ?? process.env;
    const home = options.home ?? (env.HOME || homedir());
    const now = options.now ?? (() => new Date());
    const sessionRoot = canonical(options.sessionRoot);
    const allowedRoots = [sessionRoot, ...(options.allowedRoots ?? []).map(canonical)];
    const claudeDir = path.resolve(options.claudeConfigDir ?? claudeConfigDir(env, home));
    const transcriptOf = transcriptRestrictor(path.join(claudeDir, "projects"));
    const sanitizeContext: SanitizeContext = { allowedRoots, transcript: transcriptOf };
    const hostHookEnv = hostEnvFor(options, home, sessionRoot);
    const allowRequest = createRateLimiter(options.rateLimit, now);
    const maxLineBytes = positive(options.maxLineBytes, DEFAULT_MAX_LINE_BYTES);
    const idleTimeoutMs = positive(options.idleTimeoutMs, DEFAULT_IDLE_TIMEOUT_MS);
    const tempRoot = options.tempRoot ?? (existsSync("/tmp") ? "/tmp" : tmpdir());
    const socketDir = mkdtempSync(path.join(tempRoot, "jig-s-"));
    chmodSync(socketDir, 0o700);
    const socketPath = path.join(socketDir, options.socketName ?? "hook.sock");
    const limit = platform === "darwin" ? 104 : 108;
    if (Buffer.byteLength(socketPath) >= limit) {
        rmSync(socketDir, { recursive: true, force: true });
        throw new Error(`hook socket path is too long for sun_path (${Buffer.byteLength(socketPath)} >= ${limit})`);
    }

    let requests = 0;
    let rejected = 0;
    let rateLimited = 0;
    const sockets = new Set<Socket>();

    const sendReject = (socket: Socket, state: { closing: boolean }, closeSocket = false): void => {
        rejected += 1;
        if (closeSocket) state.closing = true;
        try {
            socket.write(`${JSON.stringify({ stdout: denyOutput(REJECT_REASON), exitCode: 0 })}\n`);
            if (closeSocket) socket.end();
        } catch {
            socket.destroy();
        }
    };

    const handleLine = (socket: Socket, line: string, state: { closing: boolean }): void => {
        requests += 1;
        if (!allowRequest()) {
            rateLimited += 1;
            sendReject(socket, state);
            return;
        }
        const parsed = parseIncoming(line);
        if (parsed === undefined) {
            sendReject(socket, state);
            return;
        }
        const sanitized = sanitizeHookPayload(parsed, sanitizeContext);
        if (sanitized === undefined) {
            sendReject(socket, state);
            return;
        }
        const result = handleHook(JSON.stringify(sanitized), {
            env: hostHookEnv,
            home,
            now,
            outerSandbox: true,
        });
        const reply = {
            ...(result.stdout === undefined ? {} : { stdout: result.stdout }),
            exitCode: result.exitCode,
        };
        try {
            socket.write(`${JSON.stringify(reply)}\n`);
        } catch {
            socket.destroy();
        }
    };

    const server: net.Server = net.createServer((socket) => {
        sockets.add(socket);
        const state = { closing: false };
        let pending: Buffer = Buffer.alloc(0);
        socket.on("error", () => socket.destroy());
        socket.on("close", () => sockets.delete(socket));
        socket.setTimeout(idleTimeoutMs, () => socket.destroy());
        socket.on("data", (chunk: Buffer) => {
            if (state.closing) return;
            pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
            for (;;) {
                const index = pending.indexOf(0x0a);
                if (index < 0) break;
                const lineBuffer = pending.subarray(0, index);
                pending = pending.subarray(index + 1);
                if (lineBuffer.length > maxLineBytes) {
                    requests += 1;
                    sendReject(socket, state, true);
                    return;
                }
                const line = lineBuffer.toString("utf8").replace(/\r$/, "");
                handleLine(socket, line, state);
                if (state.closing) return;
            }
            if (pending.length > maxLineBytes) {
                requests += 1;
                pending = Buffer.alloc(0);
                sendReject(socket, state, true);
            }
        });
    });

    try {
        await new Promise<void>((resolve, reject) => {
            const onError = (error: Error): void => reject(error);
            server.once("error", onError);
            server.listen(socketPath, () => {
                server.off("error", onError);
                resolve();
            });
        });
        chmodSync(socketPath, 0o600);
    } catch (error) {
        rmSync(socketDir, { recursive: true, force: true });
        throw error;
    }
    server.on("error", () => undefined);

    let closing: Promise<void> | undefined;
    const close = (): Promise<void> => {
        if (closing !== undefined) return closing;
        closing = (async () => {
            for (const socket of sockets) socket.destroy();
            sockets.clear();
            await new Promise<void>((resolve) => {
                if (!server.listening) {
                    resolve();
                    return;
                }
                server.close(() => resolve());
            });
            try {
                unlinkSync(socketPath);
            } catch {
                // Already gone.
            }
            rmSync(socketDir, { recursive: true, force: true });
        })();
        return closing;
    };

    return {
        socketDir,
        socketPath,
        stats: () => ({ requests, rejected, rateLimited }),
        close,
    };
}
