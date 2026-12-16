// The parameters of the `watches.*` methods, checked in the daemon: whoever holds the token may send anything. Exactly the
// known keys. There is none for an origin: every watch is judged as an agent's, whoever asks. Whether the spec makes sense is
// the kind's to say, in the program that holds it (`parseSpec`); here it is JSON of a bounded size.
import { isWatchId, WATCH_LIMITS } from "@clawdbuilder/jig-protocol";
import type { WatchLabels } from "@clawdbuilder/jig-protocol";
import { WatchRefusal } from "./watch-refusal.ts";
import { isKindName, parseWatchLabels } from "./watches-files.ts";

export const DEFAULT_TIMEOUT_MINUTES = 60;
export const DEFAULT_STALL_MINUTES = 30;
/** The longest a watch may wait: a day. */
const MAX_MINUTES = 1440;

export interface CheckedStart {
    kind: string;
    spec: unknown;
    timeoutMinutes: number;
    /** Undefined: there is no time for a notice before the watch gives up. */
    stallMinutes?: number;
    labels: WatchLabels;
}

function bad(message: string): never {
    throw new WatchRefusal("bad-request", message);
}

function onlyKeys(params: Record<string, unknown>, known: readonly string[]): void {
    for (const key of Object.keys(params)) {
        if (!known.includes(key)) bad(`"${key.slice(0, 40)}" is not a parameter (${known.join(", ")})`);
    }
}

function minutes(value: unknown, name: string, fallback: number): number {
    if (value === undefined) return fallback;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > MAX_MINUTES) {
        return bad(`${name} must be a whole number from 1 to ${MAX_MINUTES}`);
    }
    return value;
}

export function parseWatchStart(params: Record<string, unknown>): CheckedStart {
    onlyKeys(params, ["kind", "spec", "timeoutMinutes", "stallMinutes", "labels"]);
    const { kind, spec } = params;
    if (!isKindName(kind)) return bad("kind must be the name of a watch kind");
    if (spec === undefined) return bad("the watch needs a spec");
    if (Buffer.byteLength(JSON.stringify(spec)) > WATCH_LIMITS.specBytes) {
        return bad(`the spec must be at most ${WATCH_LIMITS.specBytes} bytes of JSON`);
    }
    const labels = params.labels === undefined ? {} : parseWatchLabels(params.labels);
    if (labels === undefined) return bad("labels must be the ids of a session, a ticket, a run and an agent");
    if (typeof params.labels === "object" && params.labels !== null) {
        onlyKeys(params.labels as Record<string, unknown>, ["sessionId", "ticket", "runId", "agent"]);
    }
    const timeoutMinutes = minutes(params.timeoutMinutes, "timeoutMinutes", DEFAULT_TIMEOUT_MINUTES);
    const stallMinutes = minutes(params.stallMinutes, "stallMinutes", DEFAULT_STALL_MINUTES);
    return { kind, spec, timeoutMinutes, labels, ...(stallMinutes < timeoutMinutes ? { stallMinutes } : {}) };
}

/** `watches.stop` and `watches.resume`: one watch id and nothing else. */
export function parseWatchId(params: Record<string, unknown>): string {
    onlyKeys(params, ["id"]);
    return isWatchId(params.id) ? params.id : bad("id must be a watch's id");
}
