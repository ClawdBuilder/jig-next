// Runs one log query as a series of bounded requests and reports exactly what was and was not covered.
//
// The window is cut into buckets (see `planBuckets`) and searched one after the other. A bucket that times out or loses
// shards is halved and searched again, a few times over. What still cannot be searched becomes a gap in the result
// instead of silently missing: the answer says what it covers.
//
// A backend that answers nothing at all would time out at every size, and halving would only spend the time budget. So
// when the first request of a call gets no reply, one cheap check of the last minute decides: if that gets none either,
// the search stops and every window is missing with the reason `not_answering`.
//
// Nothing here knows which kind of backend answers. The backend of the query's environment builds each request, reads
// each reply and says what an error means (see backends/); this file decides what to ask next.
import { backendOf } from "./backends/index.ts";
import type { LogBackend } from "./backends/index.ts";
import { failureFromError, failureFromStatus, gotNoReply, transportFacts } from "./failure.ts";
import type { Failure, FailureReason } from "./failure.ts";
import type { LogQuery } from "./query.ts";
import type { Send } from "./request.ts";
import type { SearchPage, Source } from "./response.ts";
import { MINUTE_MS, halve, iso, planBuckets } from "./time.ts";
import type { Bucket } from "./time.ts";

/** The most requests one call makes, searches and the check for data together, unless its window has many buckets. */
export const MAX_REQUESTS = 64;
/** A window with more buckets than MAX_REQUESTS leaves room for has this many requests beyond one a bucket. */
const SPARE_REQUESTS = 16;
/**
 * The requests a call of so many buckets may make. A window of up to 7 days has at most 48 and gets MAX_REQUESTS. A
 * longer one, which `logs.maxWindow` allows, gets one a bucket and the spare ones for halving, so a 90-day call can
 * reach its last day.
 */
export function requestBudget(buckets: number): number {
    return Math.max(MAX_REQUESTS, buckets + SPARE_REQUESTS);
}

/** No new request starts after this; the windows that are left are reported as missing. */
const TIME_BUDGET_MS = 80_000;

export type SearchStatus = "complete" | "partial" | "failed";

export interface WindowReport {
    from: string;
    to: string;
    /** searched: the whole window answered. partial: it answered but is known to be incomplete. missing: no answer. */
    state: "searched" | "partial" | "missing";
    total?: number;
    returned?: number;
    reason?: FailureReason;
}

export interface Availability {
    /** documents: the window has data, without your phrase or query. none: it has none. unknown: could not tell. */
    state: "documents" | "none" | "unknown";
    count?: number;
    reason?: FailureReason;
}

export interface SearchOutcome {
    status: SearchStatus;
    /** "gte" when the number is a lower bound: a window is missing, or the backend counted only up to a limit. */
    total: { value: number; relation: "eq" | "gte" };
    /** In time order, whichever end was searched first. */
    windows: WindowReport[];
    hits: Source[];
    /** How often a bucket was halved and searched again. */
    splits: number;
    /** Requests made, the check for data included. */
    requests: number;
    availability?: Availability;
    /**
     * A relay's code and request id from the last request that got no reply. Set only when that ended the search
     * (`not_answering`), so that the call's record says what the relay said.
     */
    transport?: Record<string, string>;
}

export interface SearchEnvironment {
    send: Send;
    /** The backend that built the query's environment. Left out, it is found from the environment itself. */
    backend?: LogBackend;
    signal?: AbortSignal | undefined;
    now?: () => number;
    progress?: (text: string) => void;
}

/** `silent`: no reply came (a timeout or a lost connection), as opposed to a reply that said something went wrong. */
type Answer = { ok: true; request: object; body: string } | { ok: false; failure: Failure; silent: boolean };

function report(bucket: Bucket, state: WindowReport["state"], rest: Partial<WindowReport> = {}): WindowReport {
    return { from: iso(bucket.from), to: iso(bucket.to), state, ...rest };
}

export async function runSearch(query: LogQuery, environment: SearchEnvironment): Promise<SearchOutcome> {
    const { send, signal, progress } = environment;
    const backend = environment.backend ?? backendOf(query.target);
    const now = environment.now ?? Date.now;
    const deadline = now() + TIME_BUDGET_MS;
    const queue = planBuckets(query.range, backend.limits.maxWindowMs);
    const budget = requestBudget(queue.length);
    // One request is kept back, so that a search that finds nothing can always check whether the window holds any data.
    const searchRequests = budget - 1;
    // The hits wanted come from the end of the window that the order names, so that end is searched first.
    const newestFirst = query.order === "desc";
    if (newestFirst) queue.reverse();
    const windows: WindowReport[] = [];
    const hits: Source[] = [];
    let total = 0;
    let lowerBound = false;
    let requests = 0;
    let splits = 0;
    let halted: FailureReason | undefined;
    // Whether any request of this call got a reply, whatever it said, and whether the check below was made.
    let replied = false;
    let checked = false;
    let lastSilent: Record<string, string> = {};

    /** One request. A problem with its window comes back as a failure; anything else is thrown. */
    async function call(request: object): Promise<Answer> {
        requests += 1;
        progress?.(`searching ${query.environment} logs, request ${requests}`);
        try {
            const reply = await send(request);
            replied = true;
            const failure = failureFromStatus(reply.status, reply.body, backend);
            return failure === undefined
                ? { ok: true, request, body: reply.body }
                : { ok: false, failure, silent: false };
        } catch (error) {
            const failure = failureFromError(error);
            const silent = gotNoReply(error);
            if (silent) lastSilent = transportFacts(error);
            else replied = true;
            return { ok: false, failure, silent };
        }
    }

    /**
     * True when the backend is shown not to answer at all. Nothing has answered yet and this request got no reply:
     * smaller windows would get none either, unless the backend is only slow. So, once a call, a request for the last
     * minute of the window asks, which is the cheapest the backend can be asked; any reply, even an error, shows that
     * something is there to answer. The time budget holds: the check is a new request.
     */
    async function stopsForSilence(last: Answer): Promise<boolean> {
        if (last.ok || !last.silent || replied || checked || now() >= deadline) return false;
        checked = true;
        const from = Math.max(query.range.from, query.range.to - MINUTE_MS);
        const check = await call(backend.probe(query, { from, to: query.range.to }));
        return !check.ok && check.silent;
    }

    while (queue.length > 0) {
        signal?.throwIfAborted();
        const bucket = queue.shift() as Bucket;
        const skip =
            halted ?? (requests >= searchRequests ? "request_budget" : now() >= deadline ? "time_budget" : undefined);
        if (skip !== undefined) {
            windows.push(report(bucket, "missing", { reason: skip }));
            lowerBound = true;
            continue;
        }

        const wanted = Math.max(0, query.size - hits.length);
        const answer = await call(backend.search(query, bucket, wanted));
        let page: SearchPage | undefined;
        let failure: Failure | undefined;
        if (answer.ok) {
            page = backend.parse(answer.body, answer.request);
            if (page === undefined) failure = { reason: "invalid_response", split: false, fatal: false };
            else if (page.incomplete !== undefined) failure = { reason: page.incomplete, split: true, fatal: false };
        } else {
            failure = answer.failure;
        }

        if (await stopsForSilence(answer)) {
            windows.push(report(bucket, "missing", { reason: "not_answering" }));
            lowerBound = true;
            halted = "not_answering";
            continue;
        }

        if (failure?.split === true) {
            const halves = halve(bucket);
            if (halves !== undefined && requests < searchRequests) {
                // The halves cover the same time and are counted again, so a partial answer is thrown away.
                queue.unshift(...(newestFirst ? [halves[1], halves[0]] : halves));
                splits += 1;
                continue;
            }
        }
        if (page !== undefined) {
            const taken = page.hits.slice(0, wanted);
            hits.push(...taken);
            total += page.total;
            if (page.relation === "gte" || failure !== undefined) lowerBound = true;
            windows.push(
                report(bucket, failure === undefined ? "searched" : "partial", {
                    total: page.total,
                    returned: taken.length,
                    ...(failure === undefined ? {} : { reason: failure.reason }),
                }),
            );
        } else if (failure !== undefined) {
            windows.push(report(bucket, "missing", { reason: failure.reason }));
            lowerBound = true;
            // A rejected query or a missing index fails every window alike.
            if (failure.fatal) halted = "not_run";
        }
    }

    // One request without the phrase or query, a count where the backend can count. It shows whether the window holds
    // data at all, and says nothing about how long logs are kept.
    async function probeAvailability(): Promise<Availability> {
        const answer = await call(backend.probe(query, query.range));
        if (!answer.ok) return { state: "unknown", reason: answer.failure.reason };
        const page = backend.parse(answer.body, answer.request);
        if (page === undefined) return { state: "unknown", reason: "invalid_response" };
        // A backend that cannot count says only that there is something, and then so does the result.
        if (page.total > 0) {
            return page.relation === "eq" ? { state: "documents", count: page.total } : { state: "documents" };
        }
        if (page.incomplete !== undefined) return { state: "unknown", reason: page.incomplete };
        return { state: "none", count: 0 };
    }

    // Reported in time order whichever end was searched first, so that neighbouring gaps still read as one.
    windows.sort((a, b) => Date.parse(a.from) - Date.parse(b.from));
    const covered = windows.some((window) => window.state !== "missing");
    const gaps = windows.some((window) => window.state !== "searched");
    const outcome: SearchOutcome = {
        status: !covered ? "failed" : gaps ? "partial" : "complete",
        total: { value: total, relation: lowerBound || gaps ? "gte" : "eq" },
        windows,
        hits,
        splits,
        requests,
    };
    if (halted === "not_answering" && Object.keys(lastSilent).length > 0) outcome.transport = lastSilent;
    if (covered && hits.length === 0 && total === 0) {
        outcome.availability =
            requests >= budget
                ? { state: "unknown", reason: "request_budget" }
                : now() >= deadline
                  ? { state: "unknown", reason: "time_budget" }
                  : await probeAvailability();
        outcome.requests = requests;
    }
    return outcome;
}
