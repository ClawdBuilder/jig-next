// Host-side per-session one-shot Unix socket for the outer sandbox's MCP gateway. A private 0700 directory under a short
// temp root holds a 0600 socket. On the first connection the listener is closed and its host path unlinked, so no
// second connection can reach it; the accepted connection is piped to a host child program (or an injected handler).
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdtempSync, readdirSync, rmSync, unlinkSync } from "node:fs";
import net from "node:net";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

export { IN_SANDBOX_MCP_SOCK } from "./types.ts";

/** Prefix of every per-session socket/temp directory, so stale ones can be swept on start. */
export const SESSION_DIR_PREFIX = "jig-s-";

export interface McpSocketOptions {
    /** Host program to start as the gateway once a connection is accepted. */
    program?: string;
    args?: readonly string[];
    env?: NodeJS.ProcessEnv;
    cwd?: string;
    /** How the gateway's stderr is handled (default `inherit`). */
    stderr?: "inherit" | "pipe" | "ignore";
    /** Test hook: handle the accepted socket without spawning a child. */
    onConnection?: (socket: Socket) => void | Promise<void>;
    /** Short temp root. Default `/tmp` when present, else the system temp folder. */
    tempRoot?: string;
    /** Socket file name inside the private directory. Default `mcp.sock`. */
    socketName?: string;
    /** Platform override for the `sun_path` length check in tests. */
    platform?: NodeJS.Platform;
}

export interface AcceptedMcp {
    readonly socket: Socket;
    readonly child?: ChildProcess;
}

export interface McpSocket {
    /** Private 0700 directory holding the socket. */
    readonly socketDir: string;
    /** Host Unix socket path (0600, valid until the first accept). */
    readonly socketPath: string;
    /** Resolves once the first connection is accepted. Rejects on a server error or close before accept. */
    readonly accepted: Promise<AcceptedMcp>;
    /** Closes the listener, connection and child, and removes the private directory. Safe to call twice. */
    close(): Promise<void>;
}

function sunPathLimit(platform: NodeJS.Platform): number {
    if (platform === "darwin") return 104;
    return 108;
}

function defaultTempRoot(): string {
    return existsSync("/tmp") ? "/tmp" : tmpdir();
}

/** Creates a private per-session directory under the short temp root. */
export function makeSessionDir(tempRoot: string = defaultTempRoot()): string {
    const dir = mkdtempSync(path.join(tempRoot, SESSION_DIR_PREFIX));
    chmodSync(dir, 0o700);
    return dir;
}

/** Removes a session directory if it is a private directory created by Jig. */
export function removeSessionDir(dir: string): void {
    try {
        const stat = lstatSync(dir);
        if (!stat.isDirectory() || stat.isSymbolicLink()) return;
    } catch {
        return;
    }
    rmSync(dir, { recursive: true, force: true });
}

/** Removes stale `jig-s-*` session directories older than `maxAgeMs` owned by this process's user. */
export function sweepSessionDirs(
    tempRoot: string = defaultTempRoot(),
    maxAgeMs = 24 * 60 * 60 * 1000,
    now: () => number = Date.now,
): string[] {
    const removed: string[] = [];
    const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
    let entries: string[];
    try {
        entries = readdirSync(tempRoot);
    } catch {
        return removed;
    }
    for (const name of entries) {
        if (!name.startsWith(SESSION_DIR_PREFIX)) continue;
        const dir = path.join(tempRoot, name);
        try {
            const stat = lstatSync(dir);
            if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
            if (uid !== undefined && stat.uid !== uid) continue;
            if (now() - stat.mtimeMs < maxAgeMs) continue;
            rmSync(dir, { recursive: true, force: true });
            removed.push(dir);
        } catch {
            // Gone or not ours.
        }
    }
    return removed;
}

/** Starts the host one-shot MCP socket. */
export async function startMcpSocket(options: McpSocketOptions = {}): Promise<McpSocket> {
    const platform = options.platform ?? process.platform;
    const tempRoot = options.tempRoot ?? defaultTempRoot();
    const socketDir = makeSessionDir(tempRoot);
    const socketPath = path.join(socketDir, options.socketName ?? "mcp.sock");
    const limit = sunPathLimit(platform);
    if (Buffer.byteLength(socketPath) >= limit) {
        removeSessionDir(socketDir);
        throw new Error(`MCP socket path is too long for sun_path (${Buffer.byteLength(socketPath)} >= ${limit})`);
    }
    let acceptedResolve: ((value: AcceptedMcp) => void) | undefined;
    let acceptedReject: ((error: Error) => void) | undefined;
    const accepted = new Promise<AcceptedMcp>((resolve, reject) => {
        acceptedResolve = resolve;
        acceptedReject = reject;
    });
    let connection: Socket | undefined;
    let child: ChildProcess | undefined;
    let taken = false;
    let closed = false;
    let closing: Promise<void> | undefined;
    let exited: Promise<void> | undefined;
    let activeServer: net.Server | undefined;

    const cleanup = async (): Promise<void> => {
        const serverInstance = activeServer;
        await new Promise<void>((resolve) => {
            if (serverInstance === undefined || !serverInstance.listening) {
                resolve();
                return;
            }
            serverInstance.close(() => resolve());
        });
        try {
            unlinkSync(socketPath);
        } catch {
            // Already unlinked or gone.
        }
        connection?.destroy();
        connection = undefined;
        if (child !== undefined && child.exitCode === null && child.signalCode === null) {
            child.stdin?.end();
            child.kill("SIGTERM");
            const deadline = Promise.withResolvers<void>();
            const timer = setTimeout(deadline.resolve, 500);
            try {
                await Promise.race([exited ?? Promise.resolve(), deadline.promise]);
            } finally {
                // A quick gateway exit should not keep the supervisor alive for the rest of the grace period.
                clearTimeout(timer);
            }
            if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        }
        child = undefined;
        removeSessionDir(socketDir);
    };

    const server: net.Server = net.createServer((socket) => {
        if (taken || closed) {
            socket.destroy();
            return;
        }
        taken = true;
        connection = socket;
        // Close the listener at once: one connection for the whole session, nothing else can be accepted.
        server.close();
        try {
            unlinkSync(socketPath);
        } catch {
            // Node's close already unlinked it or it is gone.
        }
        if (options.onConnection !== undefined) {
            try {
                const handled = options.onConnection(socket);
                if (handled instanceof Promise) handled.catch(() => socket.destroy());
            } catch {
                socket.destroy();
            }
            acceptedResolve?.({ socket });
            return;
        }
        if (options.program === undefined) {
            socket.destroy();
            acceptedReject?.(new Error("no MCP connection handler or gateway program"));
            return;
        }
        const spawned = spawn(options.program, [...(options.args ?? [])], {
            cwd: options.cwd,
            env: options.env ?? process.env,
            stdio: ["pipe", "pipe", options.stderr ?? "inherit"],
        });
        child = spawned;
        exited = new Promise<void>((resolve) => {
            spawned.once("exit", () => resolve());
            spawned.once("error", () => resolve());
        });
        spawned.on("error", () => socket.destroy());
        if (spawned.stdin !== null) {
            spawned.stdin.on("error", () => socket.destroy());
            socket.on("error", () => spawned.stdin?.destroy());
            socket.on("close", () => spawned.stdin?.end());
            socket.pipe(spawned.stdin);
        }
        spawned.stdout?.pipe(socket);
        spawned.once("close", (code, signal) => {
            if (socket.destroyed) return;
            if (code === 0 && signal === null) socket.end();
            else socket.destroy();
        });
        acceptedResolve?.({ socket, child: spawned });
    });

    activeServer = server;
    server.on("error", (error) => {
        if (!taken) acceptedReject?.(error);
        void cleanup();
    });
    try {
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(socketPath, () => {
                server.off("error", reject);
                resolve();
            });
        });
        chmodSync(socketPath, 0o600);
    } catch (error) {
        removeSessionDir(socketDir);
        throw error;
    }

    return {
        socketDir,
        socketPath,
        accepted,
        close() {
            if (closing !== undefined) return closing;
            closed = true;
            closing = cleanup();
            return closing;
        },
    };
}
