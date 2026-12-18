// The daemon's client: what `jig ui` and `jig daemon` use to talk to a running daemon over its Unix socket. Before it
// connects it checks the server as the server checks it: the daemon's folder is this user's and no one else's (0700),
// the socket is a socket of this user's and not a link, and the token file is private (0600). The first request is
// `hello`, whose nonce must be the one in `state.json`, so a stale socket or another listener is told apart.
// No `node:http`, and none of the UI, the runtime or the gateway: this loads in a few milliseconds.
import { lstatSync } from "node:fs";
import { connect } from "node:net";
import { daemonFileStatus, daemonPaths, NONCE, pidAlive, readPrivateText } from "./files.ts";
import type { DaemonState } from "./files.ts";
import { DAEMON_PROTOCOL, encodeLine, isHelloReply, LineReader, methodTimeoutMs, parseReply } from "./wire.ts";
import type {
    DaemonMethod,
    HelloReply,
    MintParams,
    ReplyFor,
    RunResumeParams,
    RunStartParams,
    WatchStartParams,
} from "./wire.ts";

export { DAEMON_PROTOCOL } from "./wire.ts";
export type {
    HelloReply,
    MaintenanceReport,
    MintReply,
    RunListEntry,
    RunListReply,
    RunResumeParams,
    RunStartParams,
    StatusReply,
    StopReply,
    WatchChangeReply,
    WatchesStatus,
    WatchStartParams,
} from "./wire.ts";

export type DaemonClientErrorCode =
    /** No daemon runs: no `state.json`, or its process is gone. */
    | "no-daemon"
    /** The daemon's process lives but its lock says it is not ready yet. */
    | "starting"
    /** The folder, the socket or the token is not as only the daemon makes it. */
    | "unsafe"
    /** The process lives, but the socket does not answer in time. */
    | "not-answering"
    /** Something answers on the socket that is not the daemon `state.json` names. */
    | "wrong-daemon"
    /** The daemon refused or failed the request. */
    | "refused"
    /** The daemon speaks an older protocol: it has no runs. */
    | "outdated";

export class DaemonClientError extends Error {
    readonly code: DaemonClientErrorCode;
    readonly pid: number | undefined;
    /** Why a run or a watch was refused, as a short code (`ticket-busy`, `denied`, ...). */
    readonly reason: string | undefined;

    constructor(code: DaemonClientErrorCode, message: string, pid?: number, reason?: string) {
        super(message);
        this.name = "DaemonClientError";
        this.code = code;
        this.pid = pid;
        this.reason = reason;
    }
}

export interface ClientOptions {
    /** How long a request may take, connecting included. Default: 2 s. */
    timeoutMs?: number;
    alive?: (pid: number) => boolean;
}

export interface DaemonClient {
    /** What `state.json` says. */
    readonly state: DaemonState;
    /** The `hello` reply, checked against `state.json`. */
    readonly hello: HelloReply;
    status(): Promise<ReplyFor["status"]>;
    /** Asks the daemon to stop. It answers first, then stops. */
    stop(): Promise<ReplyFor["stop"]>;
    /** A fresh one-time address, opened in the browser by the daemon unless `open` is false. */
    mintBootUrl(params: MintParams): Promise<ReplyFor["mint-boot-url"]>;
    /** The agents the daemon starts. Check `runsProblem(hello)` first: a daemon of protocol 1 has none. */
    runs: RunsClient;
    /** The watches it polls. Check `hello.methods` first. Reading them needs no socket (`./watches-files`). */
    watches: WatchesClient;
}

export interface WatchesClient {
    start(params: WatchStartParams): Promise<ReplyFor["watches.start"]>;
    stop(id: string): Promise<ReplyFor["watches.stop"]>;
    resume(id: string): Promise<ReplyFor["watches.resume"]>;
}

export interface RunsClient {
    /** Answers once the agent's process is started (`starting`); `get` says when it runs governed. */
    start(params: RunStartParams): Promise<ReplyFor["runs.start"]>;
    list(params?: { limit?: number }): Promise<ReplyFor["runs.list"]>;
    get(runId: string): Promise<ReplyFor["runs.get"]>;
    stop(runId: string): Promise<ReplyFor["runs.stop"]>;
    resume(params: RunResumeParams): Promise<ReplyFor["runs.resume"]>;
}

/** Why this daemon cannot run agents for this client, in words a person acts on, or undefined. */
export function runsProblem(hello: HelloReply): string | undefined {
    if (hello.protocol === DAEMON_PROTOCOL && (hello.methods ?? []).includes("runs.start")) return undefined;
    return `the running daemon is jig ${hello.cliVersion} (protocol ${hello.protocol}). Run \`jig-v2 daemon restart\`: running agents keep running`;
}

function checkFiles(stateDir: string): string | undefined {
    const paths = daemonPaths(stateDir);
    const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
    try {
        const dir = lstatSync(paths.dir);
        if (dir.isSymbolicLink() || !dir.isDirectory()) return `${paths.dir} is not a folder`;
        if (uid !== undefined && dir.uid !== uid) return `${paths.dir} belongs to another user`;
        if ((dir.mode & 0o077) !== 0) return `${paths.dir} can be entered by other users (it must be 0700)`;
        const socket = lstatSync(paths.socket);
        if (!socket.isSocket()) return `${paths.socket} is not a socket`;
        if (uid !== undefined && socket.uid !== uid) return `${paths.socket} belongs to another user`;
    } catch (error) {
        return `${(error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable"}: ${paths.socket}`;
    }
    return undefined;
}

let nextId = 1;

/** One request on a connection of its own. */
function request<M extends DaemonMethod>(
    socket: string,
    token: string,
    method: M,
    params: Record<string, unknown> | undefined,
    timeoutMs: number,
    pid: number,
): Promise<unknown> {
    const id = nextId++;
    return new Promise((resolve, reject) => {
        const connection = connect(socket);
        const reader = new LineReader();
        let settled = false;
        const finish = (error: Error | undefined, value?: unknown): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            connection.destroy();
            if (error === undefined) resolve(value);
            else reject(error);
        };
        const timer = setTimeout(
            () =>
                finish(
                    new DaemonClientError(
                        "not-answering",
                        `the daemon (pid ${pid}) did not answer ${method} in time`,
                        pid,
                    ),
                ),
            timeoutMs,
        );
        connection.on("connect", () => connection.write(encodeLine({ id, token, method, params })));
        connection.on("data", (chunk: Buffer) => {
            let lines: string[];
            try {
                lines = reader.push(chunk);
            } catch {
                finish(new DaemonClientError("wrong-daemon", "the daemon's socket sent a line too long", pid));
                return;
            }
            for (const line of lines) {
                const reply = parseReply(line);
                if (reply === undefined || reply.id !== id) {
                    finish(
                        new DaemonClientError("wrong-daemon", "the daemon's socket answered with something else", pid),
                    );
                } else if (reply.ok) finish(undefined, reply.result);
                else
                    finish(
                        new DaemonClientError(
                            "refused",
                            `the daemon refused ${method}: ${reply.error.message}`,
                            pid,
                            reply.error.reason,
                        ),
                    );
            }
        });
        connection.on("error", (error: NodeJS.ErrnoException) => {
            const gone = error.code === "ECONNREFUSED" || error.code === "ENOENT";
            finish(
                new DaemonClientError(
                    "not-answering",
                    `the daemon (pid ${pid}) does not answer on its socket${gone ? "" : ` (${error.code ?? error.message})`}`,
                    pid,
                ),
            );
        });
        connection.on("close", () =>
            finish(new DaemonClientError("not-answering", `the daemon (pid ${pid}) closed the connection`, pid)),
        );
    });
}

/** Finds the daemon of a state folder, checks it, and says `hello`. Throws a `DaemonClientError`. */
export async function connectDaemon(stateDir: string, options: ClientOptions = {}): Promise<DaemonClient> {
    const alive = options.alive ?? pidAlive;
    const timeoutMs = options.timeoutMs ?? 2000;
    const found = daemonFileStatus(stateDir, alive);
    if (found.status === "starting") {
        throw new DaemonClientError("starting", `a Jig daemon (pid ${found.lock.pid}) is starting`, found.lock.pid);
    }
    if (found.status !== "running") throw new DaemonClientError("no-daemon", "no Jig daemon runs");
    const { state } = found;
    const unsafe = checkFiles(stateDir);
    if (unsafe !== undefined) {
        throw new DaemonClientError(
            "unsafe",
            `the daemon's files are not as the daemon makes them: ${unsafe}`,
            state.pid,
        );
    }
    const paths = daemonPaths(stateDir);
    const token = readPrivateText(paths.token, 1024)?.trim();
    if (token === undefined || !NONCE.test(token)) {
        throw new DaemonClientError(
            "unsafe",
            `${paths.token} is missing, or not a private file of this user's (0600)`,
            state.pid,
        );
    }
    const call = (method: DaemonMethod, params?: Record<string, unknown>): Promise<unknown> =>
        request(paths.socket, token, method, params, methodTimeoutMs(method, timeoutMs), state.pid);
    const hello = await call("hello");
    if (!isHelloReply(hello) || hello.nonce !== state.nonce || hello.pid !== state.pid) {
        throw new DaemonClientError(
            "wrong-daemon",
            `what answers on ${paths.socket} is not the daemon state.json names (pid ${state.pid})`,
            state.pid,
        );
    }
    return {
        state,
        hello,
        status: () => call("status") as Promise<ReplyFor["status"]>,
        stop: () => call("stop") as Promise<ReplyFor["stop"]>,
        mintBootUrl: (params) => call("mint-boot-url", { open: params.open }) as Promise<ReplyFor["mint-boot-url"]>,
        runs: {
            start: (params) => call("runs.start", { ...params }) as Promise<ReplyFor["runs.start"]>,
            list: (params = {}) => call("runs.list", { ...params }) as Promise<ReplyFor["runs.list"]>,
            get: (runId) => call("runs.get", { runId }) as Promise<ReplyFor["runs.get"]>,
            stop: (runId) => call("runs.stop", { runId }) as Promise<ReplyFor["runs.stop"]>,
            resume: (params) => call("runs.resume", { ...params }) as Promise<ReplyFor["runs.resume"]>,
        },
        watches: {
            start: (params) => call("watches.start", { ...params }) as Promise<ReplyFor["watches.start"]>,
            stop: (id) => call("watches.stop", { id }) as Promise<ReplyFor["watches.stop"]>,
            resume: (id) => call("watches.resume", { id }) as Promise<ReplyFor["watches.resume"]>,
        },
    };
}

/** Waits for a process to end, up to `ms`. True when it did. */
export async function waitForExit(
    pid: number,
    ms: number,
    alive: (pid: number) => boolean = pidAlive,
): Promise<boolean> {
    const end = Date.now() + ms;
    while (alive(pid)) {
        if (Date.now() >= end) return false;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return true;
}
