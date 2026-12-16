// The control protocol, shared by the daemon and its client: one JSON object per line over the Unix socket, one request
// and one reply per connection. Every request carries the token from `<stateDir>/daemon/token`. Nothing here carries a
// power above the user's account: no approval can be answered, no policy loosened, no setting written, no secret read.
import type { RunRecord, RunStatus, WatchInfo, WatchLabels } from "@clawdbuilder/jig-protocol";
import { DAEMON_PROTOCOL } from "./files.ts";

export { DAEMON_PROTOCOL };

/** The longest line either side reads. A longer one ends the connection. */
export const MAX_LINE_BYTES = 64 * 1024;

export const DAEMON_METHODS = [
    "hello",
    "status",
    "stop",
    "mint-boot-url",
    "runs.start",
    "runs.list",
    "runs.get",
    "runs.stop",
    "runs.resume",
    "watches.start",
    "watches.stop",
    "watches.resume",
] as const;
export type DaemonMethod = (typeof DAEMON_METHODS)[number];

export interface DaemonRequest {
    id: number;
    token: string;
    method: DaemonMethod;
    params?: Record<string, unknown>;
}

/** Who answers: enough for a client to tell this daemon from a stale or foreign listener, and to refuse another version. */
export interface HelloReply {
    pid: number;
    /** The nonce of `state.json`. */
    nonce: string;
    protocol: number;
    cliVersion: string;
    stateDir: string;
    configDir: string;
    origin: string;
    port: number;
    startedAt: string;
    /** What this daemon answers. Missing from a daemon of protocol 1. */
    methods?: readonly string[];
    /** The protocol its watch program speaks (`WATCH_PROTOCOL`). A gateway of another version goes by this and `methods`,
     *  not by `protocol`. Missing from a daemon of protocol 2. */
    watchProtocol?: number;
}

/** What the last tidy-up removed. Records are counted only when their cleanup is turned on. */
export interface MaintenanceReport {
    at: string;
    spills: number;
    questions: number;
    answers: number;
    presence: number;
    records?: number;
    /** Files of ended runs' output deleted. */
    streams?: number;
    /** Watches that ended long enough ago, deleted whole. */
    watches?: number;
    problems: string[];
}

export interface StatusReply extends HelloReply {
    uptimeMs: number;
    /** Pages connected to the workbench's event stream now. */
    listeners: number;
    maintenance?: MaintenanceReport;
    /** Runs that have not ended, and all runs this daemon knows. */
    runs?: { active: number; total: number };
    watches?: WatchesStatus;
}

/** The watches that have not ended, and the program that polls them. */
export interface WatchesStatus {
    open: number;
    paused: number;
    /** `idle`: not started, since nothing asks for it. `failing`: it keeps ending, and is tried again later or not at all.
     *  `missing`: this install has none. */
    program: "running" | "idle" | "failing" | "missing";
    /** Why it fails, and what did not load in it, one line each. */
    notes?: readonly string[];
}

export interface StopReply {
    stopping: true;
}

export interface MintReply {
    origin: string;
    /** A one-time address with a fresh boot token, good for five minutes. */
    url: string;
    opened: boolean;
}

export interface MintParams {
    open: boolean;
}

/** `runs.start`: the agent to start, on which ticket, in which checkout. The prompt goes to the agent on standard input. */
export interface RunStartParams {
    agent: string;
    ticket: string;
    repo: string;
    prompt?: string;
    /** The launcher's own settings for the run, such as the agent's profile folder. */
    profile?: Record<string, string>;
    allowDirty?: boolean;
    via?: "cli" | "socket";
}

export interface RunResumeParams {
    runId: string;
    prompt?: string;
    allowDirty?: boolean;
    via?: "cli" | "socket";
}

/** One run in `runs.list`. `runs.get` gives the whole record. */
export interface RunListEntry {
    runId: string;
    agent: string;
    ticket: string;
    repo: string;
    status: RunStatus;
    createdAt: string;
    endedAt?: string;
    exitReason?: string;
}

export interface RunListReply {
    /** Newest first, at most 100. */
    runs: RunListEntry[];
    /** Whether there are runs the list left out. */
    more: boolean;
}

/** `watches.start`: what a runtime asks of its `WatchBackend`. There is no origin: every watch is judged as an agent's. */
export interface WatchStartParams {
    kind: string;
    spec: unknown;
    timeoutMinutes?: number;
    stallMinutes?: number;
    labels?: WatchLabels;
}

/** `watches.stop` and `watches.resume`: whether it did something, and the watch as it is now when it is one that has not
 *  ended or was just stopped. Reading watches needs no method: they are files (`watches-files.ts`). */
export interface WatchChangeReply {
    changed: boolean;
    watch?: WatchInfo;
}

export interface ReplyFor {
    hello: HelloReply;
    status: StatusReply;
    stop: StopReply;
    "mint-boot-url": MintReply;
    "runs.start": RunRecord;
    "runs.list": RunListReply;
    "runs.get": RunRecord;
    "runs.stop": RunRecord;
    "runs.resume": RunRecord;
    "watches.start": WatchInfo;
    "watches.stop": WatchChangeReply;
    "watches.resume": WatchChangeReply;
}

/** A run's start or resume checks the checkout and the agent first; a watch's may start the program that polls. */
const SLOW_METHODS: ReadonlySet<DaemonMethod> = new Set([
    "runs.start",
    "runs.resume",
    "watches.start",
    "watches.resume",
]);

/** How long a client waits for a method. */
export function methodTimeoutMs(method: DaemonMethod, base: number): number {
    return SLOW_METHODS.has(method) ? Math.max(base, 30_000) : base;
}

export type DaemonErrorCode =
    | "unauthorized"
    | "bad-request"
    | "unknown-method"
    | "stopping"
    | "failed"
    | "run-refused"
    | "watch-refused";

export interface DaemonErrorInfo {
    code: DaemonErrorCode;
    message: string;
    /** For `run-refused` and `watch-refused`: why, as a short code (`ticket-busy`, `denied`, ...). */
    reason?: string;
}

export type DaemonReply = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: DaemonErrorInfo };

export const encodeLine = (value: unknown): string => `${JSON.stringify(value)}\n`;

/** Gathers bytes into lines; a line over `max` bytes is an error, never a growing buffer. It splits bytes and not text, so
 *  a character that two chunks share stays whole. */
export class LineReader {
    private readonly max: number;
    private held: Buffer[] = [];
    private size = 0;

    constructor(max = MAX_LINE_BYTES) {
        this.max = max;
    }

    push(chunk: Buffer | string): string[] {
        let rest = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        const lines: string[] = [];
        for (let end = rest.indexOf(10); end >= 0; end = rest.indexOf(10)) {
            this.take(rest.subarray(0, end));
            lines.push(Buffer.concat(this.held).toString("utf8"));
            this.held = [];
            this.size = 0;
            rest = rest.subarray(end + 1);
        }
        if (rest.length > 0) this.take(rest);
        return lines;
    }

    private take(part: Buffer): void {
        this.size += part.length;
        if (this.size > this.max) throw new RangeError(`a line over ${this.max} bytes`);
        this.held.push(part);
    }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

function parse(line: string): unknown {
    try {
        return JSON.parse(line);
    } catch {
        return undefined;
    }
}

/** A request as the daemon reads it, or undefined when it is not one. */
export function parseRequest(line: string): DaemonRequest | undefined {
    const value = parse(line);
    if (!isRecord(value) || !Number.isSafeInteger(value.id) || typeof value.token !== "string") return undefined;
    if (!DAEMON_METHODS.includes(value.method as DaemonMethod)) return undefined;
    if (value.params !== undefined && !isRecord(value.params)) return undefined;
    return {
        id: value.id as number,
        token: value.token,
        method: value.method as DaemonMethod,
        ...(value.params === undefined ? {} : { params: value.params }),
    };
}

/** A reply as the client reads it, or undefined when it is not one. */
export function parseReply(line: string): DaemonReply | undefined {
    const value = parse(line);
    if (!isRecord(value) || !Number.isSafeInteger(value.id)) return undefined;
    if (value.ok === true) return { id: value.id as number, ok: true, result: value.result };
    if (value.ok !== false || !isRecord(value.error)) return undefined;
    const { code, message, reason } = value.error;
    if (typeof code !== "string" || typeof message !== "string") return undefined;
    const known = typeof reason === "string" && /^[a-z-]{1,32}$/.test(reason);
    return {
        id: value.id as number,
        ok: false,
        error: { code: code as DaemonErrorCode, message, ...(known ? { reason: reason as string } : {}) },
    };
}

/** Whether a `hello` reply has every field, of the right kind. */
export function isHelloReply(value: unknown): value is HelloReply {
    if (!isRecord(value)) return false;
    const texts = ["nonce", "cliVersion", "stateDir", "configDir", "origin", "startedAt"];
    return (
        Number.isSafeInteger(value.pid) &&
        Number.isSafeInteger(value.protocol) &&
        Number.isSafeInteger(value.port) &&
        texts.every((key) => typeof value[key] === "string")
    );
}
