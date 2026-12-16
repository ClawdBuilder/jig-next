// The watch contract: what a watch returns, how a plugin polls one, what is kept of one, and the event when one ends. A
// runtime starts a watch through the backend its host gives it (`WatchBackend`); something that outlives the agent's
// session polls it. A watch's saved spec and state are read back from a file, so a kind checks both before it uses them.
import type { JigApi } from "./api.ts";
import type { Facts } from "./policy.ts";
import { isRunId } from "./runs.ts";

/** The end of a watch. */
export interface WatchResult {
    outcome: "passed" | "failed" | "timed-out" | "stopped" | "error";
    /** One line for the agent and the user. */
    summary: string;
    /** A few more lines, such as the start of a failed log. The runtime redacts and masks them before anyone sees them. */
    details?: string;
    links?: readonly string[];
    facts?: Facts;
}

/** News for the agent while a watch goes on, such as new comments on a pull request. */
export interface WatchUpdate {
    /** One line for the agent and the user. */
    summary: string;
    /** More lines, up to 40, such as the text of the news. The runtime redacts and masks them before anyone sees them. */
    details?: string;
    links?: readonly string[];
}

/** One poll of a watch. */
export interface PollOutcome<State> {
    /** Plain JSON, saved with the watch, so polling resumes where it stopped after the program that polls starts again. */
    state: State;
    /** Set when the finish line is reached. */
    done?: WatchResult;
    /**
     * Tells the agent now, in a message of its own, and the watch goes on. Send it with the state that remembers what it
     * says, so the next poll does not say it again. A poll that is also `done` sends its update first, in the same message.
     */
    update?: WatchUpdate;
    /** The next poll sooner or later than the kind's interval, such as GitHub's `X-Poll-Interval`. */
    nextPollMs?: number;
}

/**
 * A kind of watch a plugin can start, such as GitHub checks. Registered once per load. Every poll is judged as a read of
 * `environment()` by `tool`, with the action `watch`: the runtime fixes both, and a kind cannot say otherwise. A kind
 * without `tool`, `parseSpec` or `environment` is registered but never run.
 */
export interface WatchKind<Spec, State> {
    /** Unique across plugins, such as `ops-ci`. */
    kind: string;
    plugin: string;
    intervalMs: number;
    /** The tool a poll is judged and recorded as, such as `ci`. */
    tool: string;
    /**
     * Checks a spec that came over a socket or out of a file, and returns it in its typed form. It trusts nothing: not the
     * shape, not a value that will be part of an address, not a key it does not know. Throws a plain `Error` that does not
     * repeat what it was given. Called when a watch starts and again before every poll.
     */
    parseSpec(raw: unknown, api: JigApi): Spec;
    /**
     * The same for the state a poll saved. Undefined when it cannot be used: the watch then goes on as if it had not been
     * polled. Without this, the state is handed to `poll` as the plain JSON it was saved as.
     */
    parseState?(raw: unknown): State | undefined;
    /** The Jig environment a poll reads in, from the configuration as it is now. Throws a plain `Error` when the spec names
     *  nothing that is configured. */
    environment(spec: Spec, api: JigApi): string;
    /** One line naming what is watched: the title of the watch. */
    describe(spec: Spec): string;
    /** Polls once. A throw is a failed poll; three in a row pause the watch with one notice. */
    poll(spec: Spec, state: State | undefined, signal: AbortSignal): Promise<PollOutcome<State>>;
}

/** What a plugin says to start a watch. Who started it (the ticket, the session, the run) is the runtime's to say. */
export interface StartWatch<Spec> {
    kind: string;
    /** Plain JSON, at most `WATCH_LIMITS.specBytes`: it is saved to disk with the watch. */
    spec: Spec;
    /** When the watch gives up. Default 60. */
    timeoutMinutes?: number;
    /** A "still waiting" notice to the user after this long. Default 30. */
    stallMinutes?: number;
}

/** Who a watch belongs to, as the runtime that started it knows. Attributed, like a run's ticket, and not proven. */
export interface WatchLabels {
    /** The session that started it. */
    readonly sessionId?: string;
    /** The canonical key of the ticket the session worked on. */
    readonly ticket?: string;
    /** The daemon's run the session belonged to. */
    readonly runId?: string;
    /** The agent, such as `claude-code`. */
    readonly agent?: string;
}

/** `open` is polled; `paused` waits for a person to resume it; `done` has its `result`. */
export type WatchStatus = "open" | "paused" | "done";

/** Why a watch is not polled now. `errors`: three failed polls in a row. `denied`: Jig's rules refuse the poll. `locked`: a
 *  secret store needs unlocking. `invalid`: the saved watch, or what it names in the settings, is not usable. `unknown-kind`:
 *  the connector that polls it did not load. `child`: the program that polls keeps failing. */
export type WatchPauseCode = "errors" | "denied" | "locked" | "invalid" | "unknown-kind" | "child";

/** How far a wake of a watched run got. `pending` is written with `done`; `waking` before `resume`; `waking` left by a
 *  crash is never retried. */
export type WatchWakeStatus = "pending" | "waking" | "woken" | "skipped" | "refused" | "failed";

/** One wake attempt of a watch's ended run. `reason` is a short code, never free text. */
export interface WatchWake {
    readonly at: string;
    readonly status: WatchWakeStatus;
    readonly reason?: string;
    /** The resumed run when it was woken. */
    readonly runId?: string;
}

/** What is told about a watch. All text in it was redacted and masked before it was kept. */
export interface WatchInfo extends WatchLabels {
    readonly id: string;
    readonly kind: string;
    readonly plugin: string;
    /** The tool it is judged as. */
    readonly tool: string;
    /** The Jig environment it reads in, as it was at the last poll. */
    readonly environment: string;
    readonly title: string;
    readonly status: WatchStatus;
    readonly startedAt: string;
    readonly updatedAt: string;
    /** When it gives up, whatever its kind says. */
    readonly timeoutAt: string;
    readonly polls: number;
    /** Failed polls in a row. */
    readonly errors: number;
    readonly lastPollAt?: string;
    readonly lastError?: string;
    readonly lastUpdate?: { readonly at: string; readonly summary: string };
    readonly paused?: { readonly at: string; readonly code: WatchPauseCode; readonly reason: string };
    readonly endedAt?: string;
    readonly result?: WatchResult;
    /** What waking the run that started it came to. */
    readonly wake?: WatchWake;
}

/** One watch as it is kept, version 1: `<stateDir>/watches/<id>/watch.json`. The kind's own state is a file beside it. */
export interface WatchRecord extends WatchInfo {
    readonly version: 1;
    /** What the kind's `parseSpec` gave. Checked by it again before every poll, since a file may have changed. */
    readonly spec: unknown;
    readonly intervalMs: number;
    /** When the "still waiting" notice is due, and whether it was given. */
    readonly stallAt?: string;
    readonly stalled?: boolean;
}

/** One line of what happened to a watch. */
export type WatchEvent = { readonly at: string } & (
    | { readonly type: "started" | "stalled" | "resumed" }
    | { readonly type: "update"; readonly update: WatchUpdate }
    | { readonly type: "error"; readonly message: string; readonly errors: number }
    | { readonly type: "paused"; readonly code: WatchPauseCode; readonly reason: string }
    | { readonly type: "done"; readonly result: WatchResult }
    | { readonly type: "wake"; readonly wake: WatchWake }
);

/** Which watches to list. Nothing given: all of them. */
export interface WatchFilter {
    readonly status?: WatchStatus;
    readonly ticket?: string;
    readonly sessionId?: string;
}

/** A request to start a watch, as a runtime makes it: what the plugin asked for, and who the watch belongs to. It has no
 *  origin: every watch is judged as the agent's. */
export interface WatchStartRequest extends StartWatch<unknown> {
    readonly labels: WatchLabels;
}

/**
 * Where watches live: something that outlives a session, which a host hands to its runtime. Each call rejects with a plain
 * `Error` a person can read when there is nowhere to ask, and `start` also when the watch is refused.
 */
export interface WatchBackend {
    /** Checks, judges and keeps a new watch. */
    start(request: WatchStartRequest): Promise<WatchInfo>;
    list(filter?: WatchFilter): Promise<readonly WatchInfo[]>;
    get(id: string): Promise<WatchInfo | undefined>;
    /** False when no open or paused watch has this id. */
    stop(id: string): Promise<boolean>;
    /** Polls a paused watch again. False when no paused watch has this id. */
    resume(id: string): Promise<boolean>;
    /** Why the open watches are not polled now, in a line for the person and the agent; undefined when they are. It is told
     *  beside a list, which is read from what was kept and would look as if all went on. */
    problem?(): string | undefined;
}

export interface WatchDoneEvent {
    id: string;
    kind: string;
    plugin: string;
    title: string;
    result: WatchResult;
}

/** The most a spec and a kind's saved state may be, in bytes of JSON. */
export const WATCH_LIMITS: Readonly<{ specBytes: number; stateBytes: number }> = Object.freeze({
    specBytes: 4096,
    stateBytes: 1024 * 1024,
});

/** A watch id: a lower-case UUID, as `randomUUID()` makes. It names a folder, so nothing else is one. */
export function isWatchId(value: unknown): value is string {
    return isRunId(value);
}
