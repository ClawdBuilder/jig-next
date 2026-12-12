// The `mongo` tool: how a call is classified, previewed and run. `preview` and `execute` plan the call the same way, from
// the same configuration, so what Jig decided about and what the person approved is what runs. Planning is where invalid input
// is found, and every such finding is an InputError: Jig blocks the call without asking.
//
// Jig is reached only through what is handed in: `call.jig` in `execute`, and for `preview`, which gets no API of its own,
// the one the connector was registered with. `classify` reads only the input.
import type {
    CallClass,
    CallContext,
    EngineTool,
    Facts,
    JigApi,
    Preview,
    ToolResult,
} from "@clawdbuilder/jig-protocol";
import { newTag } from "@clawdbuilder/jig-runtime";
import type { Access } from "./access.ts";
import type { Backend, Connect, Req } from "./backend.ts";
import { accessFor, CLUSTER_NAME, connectionKey, environmentsOf, settingsOf } from "./config.ts";
import type { Connection, MongoSettings } from "./config.ts";
import { productionProblem } from "./connection.ts";
import { connectDriver } from "./driver.ts";
import { ChangedError, deliveryOf, describeFailure, dropsConnection } from "./errors.ts";
import { notSetUpMessage, previewChanged } from "./messages.ts";
import { ACTIONS, parseCall, placeOf } from "./params.ts";
import type { ActionName, Call } from "./params.ts";
import { planCall } from "./plan.ts";
import type { Planned } from "./plan.ts";
import { MONGO_DESCRIPTION, mongoInput } from "./schema.ts";
import { Session, systemSessionDeps } from "./session.ts";
import type { SessionDeps } from "./session.ts";
import { errorMessage, InputError, NotConfiguredError, nearestName, RefusedError, shortList, shown } from "./values.ts";
import type { Doc } from "./values.ts";
import type { Prepared, WriteRun } from "./writes.ts";

export interface MongoOptions {
    /** For tests: the connection to a database, in place of the driver's. */
    connect?: Connect;
    /** For tests: the session's collaborators (the routes, the timers and the idle time). */
    session?: Partial<SessionDeps>;
    /** How long one call may take in all, connecting included. */
    deadlineMs?: number;
    /** For tests: the tag of the markers around the database's content. Default: a new random one for every call. */
    tag?: () => string;
}

const DEFAULT_DEADLINE_MS = 90_000;
/** The check after a lost reply is one short read. */
const VERIFY_MS = 15_000;
const VERIFY_MAX_TIME_MS = 5000;
const REMEMBERED = 100;

export interface MongoTool {
    tool: EngineTool;
    /** Closes the connections and the forwards. The connector calls it when the runtime stops. */
    close(): Promise<void>;
}

/** The section as Jig loaded it. Read on every call, so a configuration change applies. */
export function requiredSettings(jig: JigApi): MongoSettings {
    const settings = settingsOf(jig.config.section("mongo"));
    // There but failing its check: say what is wrong, not that it is missing.
    if (settings === undefined) throw new NotConfiguredError(notSetUpMessage(jig.config.problems("mongo")[0]));
    return settings;
}

/** Whether a pipeline's last stage writes to a collection, which makes the aggregation a write. */
function endsWithOutput(pipeline: Call["pipeline"]): boolean {
    const last = pipeline?.at(-1);
    return last !== undefined && ("$out" in last || "$merge" in last);
}

/** A call that was checked in full: the connection it uses, the access that applies, and what it will do. */
interface Checked {
    call: Call;
    connection: Connection;
    access: Access;
    production: boolean;
    planned: Planned;
}

/** The connection a call names: the environment's only one, or the one that `cluster` picks where there are several. */
function connectionOf(settings: MongoSettings, call: Call): Connection {
    const clusters = settings.clusters.get(call.environment);
    if (clusters === undefined) {
        const connection = settings.connections.get(call.environment);
        if (connection === undefined) {
            throw new InputError(
                `unknown environment ${shown(call.environment, 30)}; configured: ${shortList(environmentsOf(settings))}. Call mongo access with a configured environment to see its rules`,
            );
        }
        if (call.cluster !== undefined) {
            throw new InputError(`${call.environment} has one connection, so cluster is not used there: leave it out`);
        }
        return connection;
    }
    if (call.cluster === undefined) {
        throw new RefusedError(
            `${call.environment} has several connections: add cluster, one of ${shortList(clusters)}; call mongo access to see each one's rules`,
        );
    }
    const connection = CLUSTER_NAME.test(call.cluster)
        ? settings.connections.get(connectionKey(call.environment, call.cluster))
        : undefined;
    if (connection === undefined) {
        throw new InputError(
            `${call.environment} has no connection named ${shown(call.cluster, 30)}; cluster is one of ${shortList(clusters)}`,
        );
    }
    return connection;
}

/** The service a call names, as the database it is for. */
function resolveService(call: Call, connection: Connection): void {
    if (call.service === undefined) return;
    const database = connection.services?.get(call.service);
    if (database !== undefined) {
        call.database = database;
        return;
    }
    const known = [...(connection.services?.keys() ?? [])].sort();
    const near = nearestName(call.service, known);
    throw new InputError(
        known.length === 0
            ? `${placeOf(call)} has no services configured: add services to its connection in jig.json`
            : `${placeOf(call)} has no service ${shown(call.service, 30)}; known services: ${shortList(known)}${near === undefined ? "" : `; did you mean ${shown(near, 30)}?`}`,
    );
}

function check(input: Readonly<Record<string, unknown>>, jig: JigApi): Checked {
    const call = parseCall(input);
    const settings = requiredSettings(jig);
    const connection = connectionOf(settings, call);
    resolveService(call, connection);
    const kind = jig.environments.kindOf(call.environment);
    if (kind !== "test" && kind !== "production") {
        throw new InputError(
            `${call.environment} is a ${kind} environment; a database is a test or production environment`,
        );
    }
    const production = kind === "production";
    // The floor denies a write to production as well. This refuses it first, before anyone is asked, and before the call's own
    // details are checked: whatever they are, the answer is the same.
    if (production && (ACTIONS[call.action].effect === "write" || endsWithOutput(call.pipeline))) {
        throw new InputError(
            `${call.environment} is production, which is read-only: ${call.action} is not allowed there`,
        );
    }
    const access = accessFor(settings, call.environment, production, call.cluster);
    // Reads must use an index in production, unless the connection says otherwise; a test environment is checked only when it asks.
    const planned = planCall(call, access, {
        requireIndex: connection.requireIndex ?? production,
        indexCheckOff: production && connection.requireIndex === false,
    });
    // After the call's own checks, which say more about what to change; `access` opens no connection, so it is never refused.
    if (production && call.action !== "access") {
        const problem = productionProblem(connection, placeOf(call));
        if (problem !== undefined) throw new InputError(problem);
    }
    return { call, connection, access, production, planned };
}

/** Jig takes any TypeError to mean that the input is invalid. Only an InputError may say so: a TypeError from a bug here is
 *  an ordinary failure, which shows as "preview unavailable" and leaves the decision to the person. */
function asInvalidInput(error: unknown): unknown {
    if (error instanceof TypeError && !(error instanceof InputError))
        return new Error(`internal error: ${error.message}`);
    return error;
}

/** Settles like `promise`, but rejects as soon as `signal` aborts: the driver does not stop every operation on a signal. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) {
        promise.catch(() => undefined);
        return Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    }
    return new Promise<T>((resolve, reject) => {
        const onAbort = (): void => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        signal.addEventListener("abort", onAbort, { once: true });
        promise.then(
            (value) => {
                signal.removeEventListener("abort", onAbort);
                resolve(value);
            },
            (error: unknown) => {
                signal.removeEventListener("abort", onAbort);
                reject(error);
            },
        );
    });
}

/** The facts of a call, with the connection's name when the environment has several. */
const withCluster = (c: Checked, facts: Facts): Facts => ({
    ...facts,
    ...(c.call.cluster === undefined ? {} : { cluster: c.call.cluster }),
    ...(c.call.service === undefined || c.call.database === undefined ? {} : { database: c.call.database }),
});

/** `registered` gives the Jig API the connector was registered with: `preview` and the routes get no API of their own. */
export function createMongoTool(registered: () => JigApi, options: MongoOptions = {}): MongoTool {
    const connect = options.connect ?? connectDriver;
    const session = new Session({ ...systemSessionDeps(connect, registered), ...options.session });
    const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
    const tagOf = options.tag ?? newTag;
    /** What each preview counted, by fingerprint, so "changed since the preview" can say what it was. */
    const counted = new Map<string, string>();

    const contextOf = (c: Checked, signal: AbortSignal) => ({
        environment: placeOf(c.call),
        production: c.production,
        maxTimeMS: c.call.maxTimeMS,
        aborted: signal.aborted,
    });

    /** Runs `use` on the environment's connection. Any failure comes out as one line, and a connection that failed is dropped. */
    async function withBackend<T>(c: Checked, signal: AbortSignal, use: (backend: Backend) => Promise<T>): Promise<T> {
        let lease: Awaited<ReturnType<typeof session.acquire>>;
        try {
            lease = await session.acquire(c.connection, c.production, signal);
        } catch (error) {
            throw describeFailure(error, contextOf(c, signal));
        }
        let failed = false;
        try {
            return await use(lease.backend);
        } catch (error) {
            failed = dropsConnection(error);
            throw error;
        } finally {
            lease.release(failed);
        }
    }

    /** One short read, on a connection of its own, to say what a write whose reply was lost did. */
    async function checkAfterLoss(c: Checked, prepared: Prepared): Promise<string> {
        const signal = AbortSignal.timeout(VERIFY_MS);
        const req: Req = { maxTimeMS: VERIFY_MAX_TIME_MS, signal };
        try {
            return await withBackend(c, signal, (backend) => raceAbort(prepared.verify(backend, req), signal));
        } catch (error) {
            return `The check could not be read either (${errorMessage(error)}): read the data to see what happened.`;
        }
    }

    /** What the model is told about a write that did not get an answer. A write that may have arrived is reported as unknown, and is never sent again. */
    async function describeLostWrite(
        c: Checked,
        run: WriteRun,
        prepared: Prepared,
        error: unknown,
        signal: AbortSignal,
    ): Promise<Error> {
        const delivery = deliveryOf(error, signal.aborted);
        const reason = describeFailure(error, contextOf(c, signal)).message;
        if (delivery === "not-sent" || (delivery === "rejected" && run.atomic)) {
            return new Error(`${run.label}: ${reason}. Nothing was changed.`);
        }
        const lead =
            delivery === "rejected"
                ? `${run.label}: ${reason}. Part of it may have been carried out.`
                : `${run.label}: no answer (${reason}). The outcome is unknown: the server may have carried it out.`;
        return new Error(`${lead} It was not sent again. ${await checkAfterLoss(c, prepared)}`);
    }

    /** Nothing is sent if what would be sent now is not what was approved. */
    function guard(approved: Preview | undefined, label: string, prepared: Prepared): void {
        if (approved?.fingerprint === undefined || approved.fingerprint === prepared.fingerprint) return;
        const before = counted.get(approved.fingerprint);
        const detail = before === undefined ? undefined : `it was ${before}; now ${prepared.counted}`;
        throw new ChangedError(previewChanged(label, detail));
    }

    async function runWrite(seen: Preview | undefined, c: Checked, run: WriteRun, signal: AbortSignal) {
        const req: Req = { maxTimeMS: c.call.maxTimeMS, signal };
        let lease: Awaited<ReturnType<typeof session.acquire>>;
        try {
            lease = await session.acquire(c.connection, c.production, signal);
        } catch (error) {
            throw new Error(
                `${run.label}: ${describeFailure(error, contextOf(c, signal)).message}. Nothing was changed.`,
            );
        }
        let prepared: Prepared;
        try {
            prepared = await raceAbort(run.prepare(lease.backend, req), signal);
            guard(seen, run.label, prepared);
        } catch (error) {
            lease.release(dropsConnection(error));
            if (error instanceof InputError || error instanceof ChangedError) throw error;
            throw new Error(
                `${run.label}: ${describeFailure(error, contextOf(c, signal)).message}. Nothing was changed.`,
            );
        }
        try {
            // Sent once. A reply that is lost is never answered by sending again.
            const outcome = await raceAbort(prepared.send(req), signal);
            lease.release(false);
            return outcome;
        } catch (error) {
            lease.release(true);
            throw await describeLostWrite(c, run, prepared, error, signal);
        }
    }

    /** One read, as the model gets it: the text, the action's details, and the facts for the record. */
    async function runRead(c: Checked, run: Extract<Planned, { effect: "read" }>["run"], until: AbortSignal) {
        if (c.call.action === "access") {
            // The rules come from jig.json: this read opens no connection, so it works with Mongo down.
            return raceAbort(run.run(undefined as never, until, tagOf()), until);
        }
        return withBackend(c, until, (backend) => raceAbort(run.run(backend, until, tagOf()), until)).catch(
            (error: unknown) => {
                throw error instanceof InputError
                    ? error
                    : new Error(`${run.label}: ${describeFailure(error, contextOf(c, until)).message}`);
            },
        );
    }

    const result = (c: Checked, outcome: { text: string; details: Doc; facts: Facts }): ToolResult => ({
        text: outcome.text,
        data: {
            action: c.call.action,
            environment: c.call.environment,
            ...(c.call.cluster === undefined ? {} : { cluster: c.call.cluster }),
            ...outcome.details,
        },
        facts: withCluster(c, outcome.facts),
    });

    const tool: EngineTool = {
        tool: "mongo",
        plugin: "mongo",
        label: "MongoDB",
        description: MONGO_DESCRIPTION,
        promptSnippet: "explore, query, explain and (in test environments) change MongoDB; count before find",
        input: mongoInput(),
        // One call at a time and in order: a write must be done before the read that checks it.
        sequential: true,

        // Decided from the input alone: Jig works out what kind of environment the name is, and every check that needs the
        // section stays in `preview` and at run time. A classification that read the configuration would put a global read
        // in the decision path. An action this tool does not have is left unknown, so the call is checked before anyone is
        // asked. `access` reads only jig.json, so it is a local read.
        classify(input): CallClass | undefined {
            const action = typeof input.action === "string" ? input.action : "";
            // hasOwn, not `in`: "toString" and "constructor" are on every object's prototype, and `in` would treat them
            // as actions of this tool.
            if (!Object.hasOwn(ACTIONS, action)) return undefined;
            if (action === "access") return { action, environment: "local", effect: "read" };
            const environment = typeof input.environment === "string" ? input.environment : "";
            const pipeline = Array.isArray(input.pipeline) ? (input.pipeline as Call["pipeline"]) : undefined;
            const effect =
                ACTIONS[action as ActionName].effect === "write" || endsWithOutput(pipeline) ? "write" : "read";
            return { action, environment, effect };
        },

        async preview(input, signal) {
            try {
                const c = check(input, registered());
                if (c.planned.effect === "read") return { summary: c.planned.run.label };
                const run = c.planned.run;
                const prepared = await withBackend(c, signal, (backend) =>
                    raceAbort(run.prepare(backend, { maxTimeMS: c.call.maxTimeMS, signal }), signal),
                );
                if (prepared.preview.fingerprint !== undefined) {
                    counted.set(prepared.preview.fingerprint, prepared.counted);
                    if (counted.size > REMEMBERED) counted.delete(counted.keys().next().value as string);
                }
                return prepared.preview;
            } catch (error) {
                throw asInvalidInput(error);
            }
        },

        async execute(input, call: CallContext): Promise<ToolResult> {
            const c = check(input, call.jig);
            const controller = new AbortController();
            const timer = setTimeout(
                () => controller.abort(new DOMException("The operation timed out.", "TimeoutError")),
                deadlineMs,
            );
            const until = AbortSignal.any([call.signal, controller.signal]);
            try {
                if (c.planned.effect === "read") return result(c, await runRead(c, c.planned.run, until));
                return result(c, await runWrite(call.seen, c, c.planned.run, until));
            } finally {
                clearTimeout(timer);
            }
        },
    };
    return { tool, close: () => session.closeAll() };
}
