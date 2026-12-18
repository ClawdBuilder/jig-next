// Why one request did not give a usable answer, and what to do about it.
//
// A problem with one window becomes a gap in the result, and the rest of the search goes on. A problem that every
// window would have, such as a refused credential or an address nobody answers, is thrown, because a result made of
// nothing but gaps would only hide it.
import type { LogBackend } from "./backends/backend.ts";

export type FailureReason =
    | "timeout"
    | "search_timeout"
    | "failed_shards"
    | "upstream_unavailable"
    | "rate_limited"
    | "response_too_large"
    | "window_too_long"
    | "invalid_response"
    | "query_rejected"
    | "index_not_found"
    | "request_budget"
    | "time_budget"
    | "not_answering"
    | "not_run";

export interface Failure {
    reason: FailureReason;
    /** Halving the window can help (a slow or flaky backend), unlike a rejected query. */
    split: boolean;
    /** Every other window would fail the same way, so the search stops. */
    fatal: boolean;
}

/** A request that failed in a way that concerns only its own window. `request.ts` throws it. */
export class RequestError extends Error {
    readonly reason: "timeout" | "connection_lost" | "response_too_large";
    /** A relay failure's code and request id, kept for the call's facts. */
    readonly transportCode?: string;
    readonly requestId?: string;

    constructor(reason: RequestError["reason"], transportCode?: string, requestId?: string) {
        super(`the request failed: ${reason}`);
        this.name = "RequestError";
        this.reason = reason;
        this.transportCode = transportCode;
        this.requestId = requestId;
    }
}

/**
 * True when no reply came at all: the request timed out or the connection was lost. A reply with an error status, a
 * reply that is too big and a reply that cannot be read are answers, and say the backend is alive.
 */
export function gotNoReply(error: unknown): boolean {
    return error instanceof RequestError && (error.reason === "timeout" || error.reason === "connection_lost");
}

/** A failure a smaller request may get past. */
export function transient(reason: FailureReason): Failure {
    return { reason, split: true, fatal: false };
}

/** A failure that halving does not help. `fatal` when every other window would fail the same way. */
export function final(reason: FailureReason, fatal = false): Failure {
    return { reason, split: false, fatal };
}

const NOT_ACCEPTED = "The backend did not accept the sign-in";

/**
 * The failure a reply's status stands for, or undefined for a success. Throws when the problem is the sign-in or the
 * address: neither is about one window. The backend reads the replies that need its own words first; the HTTP rules
 * cover the rest. The messages never hold a credential, and never the reply's body.
 */
export function failureFromStatus(status: number, body: string, backend: LogBackend): Failure | undefined {
    if (status >= 200 && status < 300) return undefined;
    if (status === 401) {
        const check = `check ${backend.words.signIn} in the logs section of jig.json`;
        throw new Error(`${NOT_ACCEPTED} (HTTP 401): sign in again, or ${check}`);
    }
    if (status === 403) {
        throw new Error(
            `The backend denied this sign-in access to ${backend.words.resource} (HTTP 403): signing in again will ` +
                "not help, so ask for access to it",
        );
    }
    if (status >= 300 && status < 400) {
        throw new Error(
            `The backend answered with a redirect (HTTP ${status}): set backend.url to the address it redirects to`,
        );
    }
    const own = backend.classify(status, body);
    if (own !== undefined) return own;
    if (status === 404) return final("index_not_found", true);
    if (status === 408 || status === 504) return transient("timeout");
    if (status === 429) return final("rate_limited");
    if (status >= 500) return transient("upstream_unavailable");
    return final("query_rejected", true);
}

/**
 * The failure a request error stands for. Anything else, such as a stop by the user or an address that cannot be
 * reached, is not about one window and is thrown again.
 */
export function failureFromError(error: unknown): Failure {
    if (error instanceof RequestError) {
        switch (error.reason) {
            case "timeout":
                return transient("timeout");
            case "connection_lost":
                return transient("upstream_unavailable");
            case "response_too_large":
                return final("response_too_large");
        }
    }
    throw error;
}

/** One line per reason for the model: what to change before searching again, or retrying a connection test. */
export function nextStep(reason: FailureReason, backend: LogBackend, purpose: "search" | "probe" = "search"): string {
    if (purpose === "probe" && reason === "timeout") {
        return (
            "The log store did not answer in time: check that it is reachable (network or VPN) and signed in " +
            "(through a relay: that the relay is running), then retry the connection test."
        );
    }
    switch (reason) {
        case "timeout":
        case "search_timeout":
            return "Narrow the window or search for a more exact phrase, then retry.";
        case "failed_shards":
            return "Some shards failed, so counts are a lower bound; retry later or narrow the window.";
        case "upstream_unavailable":
        case "rate_limited":
            return "The backend was unavailable or busy; retry once, then report the gap instead of guessing.";
        case "response_too_large":
            return "Lower size or narrow the window.";
        case "window_too_long":
            return "The backend does not search a window this long in one request; use a shorter window.";
        case "invalid_response":
            return "The backend sent a reply that is not a search result; retry once, then report the gap.";
        case "query_rejected":
            return backend.words.queryRejected;
        case "index_not_found":
            return backend.words.notFound;
        case "request_budget":
            return "Too many requests for one call; narrow the window, or search the missing windows separately.";
        case "time_budget":
            return "The search took too long (80 s limit); narrow the window or the environment, or search the missing windows separately.";
        case "not_answering":
            return (
                "The logs backend did not answer at all (a one-minute count timed out too), so narrowing the window or " +
                "changing the query will not help: check that the logs service is reachable (network or VPN) and signed in (through a " +
                "relay: that the logs site opens and is signed in where the relay runs), then retry once, and " +
                "otherwise report logs as unreachable instead of searching again."
            );
        case "not_run":
            return "Skipped after an earlier rejection; fix that first.";
    }
}
/** A transport's refusal, kept with its code and request id for the record. */
export class TransportFailure extends Error {
    readonly notSent: boolean;
    readonly transportCode?: string;
    readonly requestId?: string;
    constructor(message: string, notSent: boolean, transportCode?: string, requestId?: string) {
        super(message);
        this.name = "TransportFailure";
        this.notSent = notSent;
        this.transportCode = transportCode;
        this.requestId = requestId;
    }
}

/** The facts to keep for a transport failure, if it has any. */
export function transportFacts(error: unknown): Record<string, string> {
    const found = error as { transportCode?: unknown; requestId?: unknown };
    return {
        ...(typeof found.transportCode === "string" ? { transportCode: found.transportCode } : {}),
        ...(typeof found.requestId === "string" ? { requestId: found.requestId } : {}),
    };
}
