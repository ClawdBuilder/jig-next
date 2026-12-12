// The workbench's "Test connection" for a Mongo connection: open it the way a call does (the same settings, route, sign-in
// and driver), ask the server to ping, and where the connection names a database list its collections by name and count
// them. It reads nothing but that: no database list, no documents. Each connection gets a session of its own, closed when
// the test ends, so it never touches the connections a call keeps and nothing it opens outlives it.
import type { ConnectorProbe, ConnectorProbeResult, JigApi } from "@clawdbuilder/jig-protocol";
import { untilAborted } from "@clawdbuilder/jig-runtime";
import type { Req } from "./backend.ts";
import { connectionKey, environmentsOf } from "./config.ts";
import type { Connection, MongoSettings } from "./config.ts";
import { productionProblem } from "./connection.ts";
import { describeFailure } from "./errors.ts";
import { placeOf } from "./params.ts";
import { Session, systemSessionDeps } from "./session.ts";
import { requiredSettings } from "./tool.ts";
import type { MongoOptions } from "./tool.ts";
import { connectDriver } from "./driver.ts";
import { shortList, shown } from "./values.ts";

/** How long the server may take for one request of the test. The test as a whole ends at the runtime's limit. */
const MAX_TIME_MS = 10_000;

/** A test's target is a mistake of the person's or the settings', not a fault: one plain line says what to choose. */
const mistake = (text: string): Error => new Error(text);

/** The environment the target names, which must have a connection and be one a database can be in. */
function environmentOf(settings: MongoSettings, jig: JigApi, name: string | undefined): string {
    const known = environmentsOf(settings);
    if (name === undefined) throw mistake(`Say which Mongo connection to test: one of ${shortList(known)}.`);
    if (!known.includes(name)) {
        throw mistake(`There is no Mongo connection for ${shown(name, 30)}; configured: ${shortList(known)}.`);
    }
    const kind = jig.environments.kindOf(name);
    if (kind !== "test" && kind !== "production") {
        throw mistake(`${name} is a ${kind} environment; a database is a test or production environment.`);
    }
    return name;
}

/** The connections to test: the one of an environment, or the one `cluster` names, or each of several in turn. */
function connectionsOf(settings: MongoSettings, environment: string, cluster: string | undefined): Connection[] {
    const clusters = settings.clusters.get(environment);
    if (clusters === undefined) {
        if (cluster !== undefined)
            throw mistake(`${environment} has one connection, so a cluster name does not apply.`);
        return [settings.connections.get(environment) as Connection];
    }
    const names = cluster === undefined ? clusters : clusters.filter((name) => name === cluster);
    if (names.length === 0) {
        throw mistake(
            `${environment} has no connection named ${shown(cluster ?? "", 30)}; it has ${shortList(clusters)}.`,
        );
    }
    return names.map((name) => settings.connections.get(connectionKey(environment, name)) as Connection);
}

/** The database a connection names: a service's database, else the first one an allow list reads. */
function databaseOf(settings: MongoSettings, connection: Connection): string | undefined {
    const service = [...(connection.services?.values() ?? [])][0];
    if (service !== undefined) return service;
    const rules = settings.access.get(connectionKey(connection.environment, connection.cluster));
    const first = rules?.mode === "allow" ? [...rules.allow.keys()][0] : undefined;
    return first === undefined ? undefined : first.slice(0, first.indexOf("."));
}

const collections = (count: number, database: string): string =>
    `${count} ${count === 1 ? "collection" : "collections"} in ${database}.`;

export function createMongoProbe(options: MongoOptions = {}): ConnectorProbe {
    const connect = options.connect ?? connectDriver;

    async function testOne(
        settings: MongoSettings,
        connection: Connection,
        jig: JigApi,
        signal: AbortSignal,
    ): Promise<ConnectorProbeResult> {
        const production = jig.environments.kindOf(connection.environment) === "production";
        const place = placeOf(connection);
        const failed = (error: unknown): ConnectorProbeResult => ({
            ok: false,
            summary: describeFailure(error, {
                environment: place,
                production,
                maxTimeMS: MAX_TIME_MS,
                aborted: signal.aborted,
            }).message,
        });
        // The same refusal a call meets: a production database reached over a network without TLS is not opened.
        const problem = production ? productionProblem(connection, place) : undefined;
        if (problem !== undefined) return { ok: false, summary: problem };

        const session = new Session({ ...systemSessionDeps(connect, () => jig), ...options.session });
        const started = Date.now();
        try {
            const lease = await session.acquire(connection, production, signal);
            const req: Req = { maxTimeMS: MAX_TIME_MS, signal };
            try {
                await untilAborted(lease.backend.ping(req), signal);
            } catch (error) {
                return failed(error);
            }
            const connected = `Connected in ${Date.now() - started} ms.`;
            const database = databaseOf(settings, connection);
            if (database === undefined) {
                return { ok: true, summary: `${connected} No database is named in its settings, so none was listed.` };
            }
            try {
                const found = await untilAborted(lease.backend.collections(database, req), signal);
                return { ok: true, summary: `${connected} ${collections(found.length, database)}` };
            } catch (error) {
                const why = failed(error).summary;
                return { ok: false, summary: `${connected} Listing the collections in ${database} failed: ${why}` };
            }
        } catch (error) {
            return failed(error);
        } finally {
            // Closes the client and the forward, and gives up after a short while on a network that is gone.
            await session.closeAll();
        }
    }

    return {
        tool: "mongo",
        environment(target, jig) {
            const settings = requiredSettings(jig);
            const environment = environmentOf(settings, jig, target.environment);
            connectionsOf(settings, environment, target.cluster);
            return environment;
        },
        async run(target, jig, signal) {
            const settings = requiredSettings(jig);
            const environment = environmentOf(settings, jig, target.environment);
            const connections = connectionsOf(settings, environment, target.cluster);
            const results: Array<{ cluster: string | undefined; result: ConnectorProbeResult }> = [];
            for (const connection of connections) {
                results.push({ cluster: connection.cluster, result: await testOne(settings, connection, jig, signal) });
            }
            const [only] = results;
            if (results.length === 1 && only !== undefined) return only.result;
            // Several connections: each is told in turn, and the test passes only when every one did.
            return {
                ok: results.every(({ result }) => result.ok),
                summary: results.map(({ cluster, result }) => `${cluster}: ${result.summary}`).join(" "),
            };
        },
    };
}
