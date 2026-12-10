// What one connector holds, made by createOpsConnector and handed to its three tools. Nothing in this package keeps state
// at module level: the Jig API the connector was registered with, the parsed catalog, what was learned about the
// installed gh, the queue of CI writes, the kinds calls were classified in and the signal that `close` aborts are all
// here, so two connectors (two runtimes, or two tests) never share any of it.
import { createHash } from "node:crypto";
import type { EnvironmentKind, JigApi } from "@clawdbuilder/jig-protocol";
import { RefusedError } from "@clawdbuilder/jig-runtime";
import { readOps } from "./catalog.ts";
import type { Catalog } from "./catalog.ts";
import { kindChanged } from "./messages.ts";
import { isObject } from "./values.ts";

/** The parts of the connector a test replaces. Every one has a real default. */
export interface OpsOptions {
    /** The clock. Default: the real one. */
    now?: () => number;
    /** Waits between polls, and ends early when the signal stops. Default: a timer. */
    sleep?: (ms: number, signal: AbortSignal | undefined) => Promise<void>;
    /** How long one CI request may take. Default: thirty seconds. */
    timeoutMs?: number;
    /** How long a health check waits for an answer. Default: ten seconds. */
    healthTimeoutMs?: number;
    /** How long a command that changes the cluster may run. Default: helm six minutes, kubectl one. */
    writeTimeoutMs?: number;
    /** The environment variables a kubeconfig and `ops.passEnv` are read from. Default: this process's. */
    env?: Readonly<Record<string, string | undefined>>;
}

/** What was learned about the installed gh, asked once per connector. */
export interface GhState {
    escapes: Promise<boolean | undefined> | undefined;
}

/** How many classified calls are remembered for the kind check; the oldest go first. */
const MAX_PINS = 500;

export interface Ops {
    readonly options: OpsOptions;
    /** The clock. */
    now(): number;
    /** The Jig API the connector was registered with. `classify` and `preview` get no API of their own. */
    registered(): JigApi;
    /** The catalog in the runtime's `ops` section, read again only when the section object changes. */
    catalog(jig: JigApi): Catalog | undefined;
    readonly gh: GhState;
    /** Runs `job` after every CI write before it has ended, so two writes never interleave. */
    serial<T>(job: () => Promise<T>): Promise<T>;
    /** Remembers the kind an environment had when a call was classified. */
    pinKind(tool: string, input: unknown, environment: string, kind: EnvironmentKind): void;
    /** Refuses a call whose environment's kind changed since it was classified. A call never classified passes. */
    checkKind(tool: string, input: unknown, environment: string, kind: EnvironmentKind): void;
    /** Aborted by the connector's `close`. */
    readonly closing: AbortSignal;
    /** The call's own signal joined with `closing`, so a wait ends when either stops. */
    joined(signal: AbortSignal | undefined): AbortSignal;
    close(): void;
}

const keyOf = (tool: string, input: unknown, environment: string): string =>
    createHash("sha256")
        .update(JSON.stringify([tool, environment, input]))
        .digest("hex");

export function createOps(options: OpsOptions, registered: () => JigApi): Ops {
    const parsed = new WeakMap<object, Catalog | undefined>();
    const pins = new Map<string, EnvironmentKind>();
    const controller = new AbortController();
    let tail: Promise<unknown> = Promise.resolve();
    return {
        options,
        now: () => (options.now ?? Date.now)(),
        registered,
        catalog(jig) {
            const raw = jig.config.section("ops");
            if (!isObject(raw)) return undefined;
            if (!parsed.has(raw)) parsed.set(raw, readOps(raw).catalog);
            return parsed.get(raw);
        },
        gh: { escapes: undefined },
        serial(job) {
            const next = tail.then(job, job);
            tail = next.catch(() => undefined);
            return next;
        },
        pinKind(tool, input, environment, kind) {
            const key = keyOf(tool, input, environment);
            pins.delete(key);
            pins.set(key, kind);
            while (pins.size > MAX_PINS) pins.delete(pins.keys().next().value as string);
        },
        checkKind(tool, input, environment, kind) {
            const key = keyOf(tool, input, environment);
            const before = pins.get(key);
            if (before === undefined || before === kind) return;
            throw new RefusedError(kindChanged(`${tool} in ${environment}`, before, kind));
        },
        closing: controller.signal,
        joined: (signal) => (signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal])),
        close: () => controller.abort(new Error("the ops connector was closed")),
    };
}
