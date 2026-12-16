// Runs: one coding agent the daemon started on one ticket in one checkout, and the ticket it works on. The daemon writes
// `<stateDir>/runs/<runId>.json` (`RunRecord`); readers such as `jig status` and the workbench read it. A record holds
// identities, times and numbers only. What the agent said or read lives in a secret folder, never here.

/** A ticket as the person named it. `tracker` and `site` stay unset until something has asked a tracker. */
export interface TicketRef {
    readonly key: string;
    readonly tracker?: string;
    readonly site?: string;
}

/** Who asked for something, as far as Jig can tell. The daemon cannot tell a person from a script holding its token,
 *  so this says how the request came, not who made it. */
export interface ActorRef {
    readonly via: "cli" | "socket";
}

/** `starting` until the agent proved it runs governed, then `running`, then one of the three ended states. */
export type RunStatus = "starting" | "running" | "completed" | "failed" | "stopped";

/** Tokens and cost the agent reported for the run, summed over its turns. */
export interface RunUsage {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cacheReadTokens: number;
    readonly cacheWriteTokens: number;
    readonly costUsd: number;
    readonly turns: number;
}

/** The process the daemon started, as the daemon can find it again: a pid alone could be another program after a
 *  reboot or a wrap-around, so the start time and the boot it belongs to are kept too. Both are opaque strings. */
export interface RunProcess {
    readonly pid: number;
    readonly startTime: string;
    readonly bootId: string;
}

/** The wake of a watched run that produced this run: which watch, and how deep the wake chain is (1 is the first). */
export interface RunWake {
    readonly watchId: string;
    readonly depth: number;
}

/** One run, version 1. */
export interface RunRecord {
    readonly version: 1;
    readonly runId: string;
    /** The launcher that started it, such as `claude-code`. */
    readonly agent: string;
    readonly ticket: TicketRef;
    /** `ticketLockId(ticket)`: two runs with the same one never run at the same time. */
    readonly ticketLock: string;
    /** The checkout's real top-level folder. */
    readonly repo: string;
    /** What the launcher needs to start the agent the same way again, such as the agent's profile folder. */
    readonly profile: Readonly<Record<string, string>>;
    readonly status: RunStatus;
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly startedAt?: string;
    readonly endedAt?: string;
    readonly process?: RunProcess;
    /** The agent's own session id, which a resume continues. */
    readonly agentSessionId?: string;
    /** The run this one resumed. */
    readonly resumedFrom?: string;
    /** Set when a watch woke this run. */
    readonly wake?: RunWake;
    /** The branch the checkout was on when the run started; a resume on the same branch may find it changed. */
    readonly branch?: string;
    /** Lines of the agent's output too long to read, passed over. */
    readonly skippedLines?: number;
    readonly exitCode?: number;
    readonly exitSignal?: string;
    /** Why a run ended other than by finishing, in a short code: `stopped`, `stream-cap`, `no-init`,
     *  `not-governed:<field>`, `exited-without-result`, `daemon-lost`, ... */
    readonly exitReason?: string;
    readonly usage?: RunUsage;
    /** How many tool calls the agent was refused. */
    readonly denials?: number;
    readonly startedBy: ActorRef;
}

/** What a ticket key may be: a tracker key (`ABC-123`) or a name of letters, digits, dots, underscores and hyphens that
 *  starts with a letter or digit, at most 128 characters, never with `..` in it. The same shape the workbench reads. */
const TICKET_KEY = /^(?:[A-Z][A-Z0-9]+-\d+|[A-Za-z0-9][A-Za-z0-9._-]{0,127})$/;
const TRACKER_SHAPE = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isTicketKey(value: unknown): value is string {
    return typeof value === "string" && TICKET_KEY.test(value) && !value.includes("..");
}

/** The key as records and locks hold it: a tracker-shaped key in upper case (`abc-12` is `ABC-12`), any other key as
 *  typed. Undefined when it is no ticket key. */
export function canonicalTicketKey(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const key = TRACKER_SHAPE.test(value) ? value.toUpperCase() : value;
    return isTicketKey(key) ? key : undefined;
}

/** The identity two runs must not share. Case is folded for every key, so keys that differ only in case count as one
 *  ticket: that can only make a lock stricter. Not a hash, since this package imports nothing; it never names a file. */
export function ticketLockId(ticket: TicketRef): string {
    return `${encodeURIComponent((ticket.tracker ?? "").toLowerCase())}:${ticket.key.toUpperCase()}`;
}

/** A run id: a lower-case UUID, as `randomUUID()` makes. */
export function isRunId(value: unknown): value is string {
    return typeof value === "string" && RUN_ID.test(value);
}
