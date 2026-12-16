// The watches of one runtime: the kinds its connectors registered, and `jig.watches`, which hands a start to the backend the
// host gave and says who the watch belongs to. This file polls nothing (watch-poll.ts does, in the program that outlives
// the session).
import { canonicalTicketKey, WATCH_LIMITS } from "@clawdbuilder/jig-protocol";
import { runIdOf, ticketOf } from "@clawdbuilder/jig-policy";
import type { JigApi, WatchKind, WatchLabels } from "@clawdbuilder/jig-protocol";
import type { WatchKindInfo } from "./runtime-types.ts";
import type { RuntimeState } from "./state.ts";
import { isObject, printable, stringOf } from "./text.ts";

/** The longest a watch may wait, in minutes. */
export const MAX_WATCH_MINUTES = 1440;

const KIND_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** A kind whose spec and state are its own business. */
export type AnyWatchKind = WatchKind<unknown, unknown>;

export interface WatchKinds {
    /** Keeps a kind for the connector that registers it. One that cannot be run is left out, and `problems` says why. */
    add(kind: unknown, connector: string): void;
    get(name: string): AnyWatchKind | undefined;
    list(): readonly WatchKindInfo[];
    problems(): readonly string[];
    /** Drops the kinds of a connector that did not register whole. */
    forget(connector: string): void;
}

/** Why a value is not a kind that can be run, or undefined when it is one. */
function kindProblem(kind: Record<string, unknown>): string | undefined {
    if (typeof kind.plugin !== "string" || kind.plugin === "") return "it needs a plugin name";
    if (typeof kind.intervalMs !== "number" || !Number.isFinite(kind.intervalMs) || kind.intervalMs <= 0) {
        return "it needs an intervalMs above 0";
    }
    if (typeof kind.tool !== "string" || kind.tool === "") return "it names no tool to be judged as";
    const missing = ["parseSpec", "environment", "describe", "poll"].find((name) => typeof kind[name] !== "function");
    if (missing !== undefined) return `it has no ${missing} function`;
    return kind.parseState === undefined || typeof kind.parseState === "function"
        ? undefined
        : "its parseState is not a function";
}

export function createWatchKinds(): WatchKinds {
    const kinds = new Map<string, { kind: AnyWatchKind; connector: string }>();
    const problems: string[] = [];
    return {
        add(kind, connector) {
            const name = isObject(kind) ? kind.kind : undefined;
            if (!isObject(kind) || typeof name !== "string" || !KIND_NAME.test(name)) {
                problems.push(`a watch kind of ${printable(connector)} cannot be run: it has no usable name`);
                return;
            }
            // The first one keeps the name: a connector loaded later cannot take over what another one polls.
            const problem = kinds.has(name) ? "another connector registered that name" : kindProblem(kind);
            if (problem === undefined) kinds.set(name, { kind: kind as unknown as AnyWatchKind, connector });
            else problems.push(`watch kind ${name} cannot be run: ${problem}`);
        },
        get: (name) => kinds.get(name)?.kind,
        list: () =>
            [...kinds.values()].map(({ kind }) => ({
                kind: kind.kind,
                plugin: kind.plugin,
                tool: kind.tool,
                intervalMs: kind.intervalMs,
            })),
        problems: () => [...problems],
        forget(connector) {
            for (const [name, entry] of kinds) if (entry.connector === connector) kinds.delete(name);
        },
    };
}

/** The value as JSON holds it, at most `max` bytes, or the plain reason it cannot be kept. */
export function plainJson(value: unknown, max: number): { value: unknown } | { problem: string } {
    let text: string | undefined;
    try {
        text = JSON.stringify(value);
    } catch {
        return { problem: "it is not plain JSON" };
    }
    if (text === undefined) return { problem: "it is not plain JSON" };
    if (Buffer.byteLength(text) > max) return { problem: `it is larger than ${max} bytes` };
    return { value: JSON.parse(text) as unknown };
}

function minutes(value: unknown, name: string): number | undefined {
    if (value === undefined) return undefined;
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= MAX_WATCH_MINUTES) {
        return value;
    }
    throw new TypeError(`watches.start: ${name} must be a whole number from 1 to ${MAX_WATCH_MINUTES}`);
}

/** Who a watch belongs to: what this runtime knows of itself, never what the plugin says. */
export function labelsOf(state: RuntimeState): WatchLabels {
    const ticket = canonicalTicketKey(state.ticket) ?? ticketOf(state.env);
    const runId = runIdOf(state.env);
    return {
        sessionId: state.sessionId,
        ...(ticket === undefined ? {} : { ticket }),
        ...(runId === undefined ? {} : { runId }),
        ...(state.agentName === undefined ? {} : { agent: state.agentName }),
    };
}

export function watchesOf(state: RuntimeState): JigApi["watches"] {
    const { watchBackend: backend } = state;
    return {
        registerKind(kind) {
            state.watchKinds.add(kind, state.registering ?? "(at run time)");
        },
        async start(watch) {
            if (backend === undefined) throw new Error("this runtime does not run watches");
            if (!isObject(watch)) throw new TypeError("watches.start: give { kind, spec }");
            // Only these are read: anything else the plugin put there, such as a ticket or an origin, goes nowhere.
            const { kind, spec, timeoutMinutes, stallMinutes } = watch;
            if (typeof kind !== "string" || state.watchKinds.get(kind) === undefined) {
                throw new Error(`watches.start: no watch kind named "${printable(stringOf(kind))}" can be run`);
            }
            const kept = plainJson(spec, WATCH_LIMITS.specBytes);
            if ("problem" in kept) throw new TypeError(`watches.start: the spec cannot be kept: ${kept.problem}`);
            const timeout = minutes(timeoutMinutes, "timeoutMinutes");
            const stall = minutes(stallMinutes, "stallMinutes");
            const started = await backend.start({
                kind,
                spec: kept.value,
                ...(timeout === undefined ? {} : { timeoutMinutes: timeout }),
                ...(stall === undefined ? {} : { stallMinutes: stall }),
                labels: labelsOf(state),
            });
            return started.id;
        },
        list: async (filter) => (await backend?.list(filter)) ?? [],
        get: async (id) => backend?.get(id),
        stop: async (id) => (await backend?.stop(id)) ?? false,
        resume: async (id) => (await backend?.resume(id)) ?? false,
    };
}
