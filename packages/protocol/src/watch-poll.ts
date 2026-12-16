// One poll of a watch, as plain JSON: what is asked of the program that holds the connectors, and what it says. The program
// that keeps the watches (the daemon) reads only this; it never sees text that was not cleaned.
import type { WatchLabels, WatchResult, WatchUpdate } from "./watch.ts";

/** A watch to check before it is kept. */
export interface WatchCheckRequest {
    readonly kind: string;
    /** As it came, or as it was saved. Nothing about it is trusted. */
    readonly spec: unknown;
    /** Who the watch belongs to, for the records. */
    readonly labels?: WatchLabels;
}

/** A watch to poll once. */
export interface WatchPollRequest extends WatchCheckRequest {
    /** What the last poll gave. Left out for the first one. */
    readonly state?: unknown;
}

/**
 * Why a watch was not polled, or a poll gave nothing. `unknown-kind`: no connector brings the kind. `invalid`: the spec, or
 * what it names in the settings, is not usable. `denied`: Jig's rules do not allow the read without asking. `locked`: a
 * secret store needs unlocking. The other three are a poll that went wrong, and the next one may do better.
 */
export type WatchFailureCode = "unknown-kind" | "invalid" | "denied" | "locked" | "timeout" | "failed" | "cancelled";

export interface WatchFailure {
    readonly ok: false;
    readonly code: WatchFailureCode;
    /** For the person and the agent: redacted, masked and cut. */
    readonly message: string;
    /** Whether the watch must wait for a person: polling it again would end the same way. */
    readonly pause: boolean;
    /** The environment it would have read in, once that was known. */
    readonly environment?: string;
}

/** A watch that may be kept. */
export interface WatchChecked {
    readonly ok: true;
    readonly kind: string;
    readonly plugin: string;
    readonly tool: string;
    readonly environment: string;
    readonly title: string;
    /** What the kind's `parseSpec` gave, as plain JSON: keep this, not what was asked. */
    readonly spec: unknown;
    readonly intervalMs: number;
}

/** A poll that ran. Every text in it is redacted, masked where the environment masks, and cut. */
export interface WatchPolled {
    readonly ok: true;
    readonly environment: string;
    readonly title: string;
    /** For the next poll. It is the kind's own and is not cleaned: keep it private, and show it to nobody. */
    readonly state: unknown;
    readonly update?: WatchUpdate;
    readonly done?: WatchResult;
    readonly nextPollMs?: number;
}

export type WatchCheckReply = WatchChecked | WatchFailure;
export type WatchPollReply = WatchPolled | WatchFailure;
