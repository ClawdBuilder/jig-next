// The workbench's "Test connection" for Mongo, through a real runtime over a fake database: what it opens and asks, what it
// tells the person, that it never lists databases or reads documents, and that what it opened is closed.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { ConnectTarget } from "../src/backend.ts";
import { driverError } from "./fake-backend.ts";
import { fakeSsh } from "./fake-ssh.ts";
import type { FakeSsh } from "./fake-ssh.ts";
import { defaultSection, PRODUCTION_PASSWORD, setupHarness, STAGING_PASSWORD } from "./harness.ts";
import type { Harness } from "./harness.ts";

let h: Harness;
beforeEach(() => void (h = setupHarness()));
afterEach(async () => h.close());

/** The lines the runtime wrote into its state folder, oldest first. */
function written(): Array<Record<string, unknown>> {
    const folder = path.join(h.runtime.stateDir, "records");
    return readdirSync(folder).flatMap((name) =>
        readFileSync(path.join(folder, name), "utf8")
            .split("\n")
            .filter((line) => line !== "")
            .map((line) => JSON.parse(line) as Record<string, unknown>),
    );
}

describe("testing a Mongo connection", () => {
    test("opens the connection, pings it, counts the collections of its database and closes it", async () => {
        const outcome = await h.runtime.probe("mongo", { environment: "staging" });
        assert.equal(outcome.ok, true, outcome.summary);
        assert.match(outcome.summary, /^Connected in \d+ ms\. 2 collections in orders_staging\.$/);
        assert.equal(outcome.environment, "staging");
        assert.deepEqual(
            h.backend.calls.map((call) => call.method),
            ["ping", "collections"],
        );
        assert.equal(h.backend.of("collections")[0]?.query, "orders_staging");
        assert.equal(h.connects.length, 1);
        assert.equal(h.backend.closed, 1, "the client is closed when the test ends");
    });

    test("never lists the databases or reads a document, and writes one line a person made", async () => {
        await h.runtime.probe("mongo", { environment: "staging" });
        for (const method of ["databases", "find", "count", "aggregate", "insert", "update", "dbStats"]) {
            assert.equal(h.backend.of(method).length, 0, method);
        }
        const lines = written();
        assert.equal(lines.length, 1, JSON.stringify(lines));
        const [line] = lines;
        assert.deepEqual(
            [
                line?.tool,
                line?.action,
                line?.effect,
                line?.environment,
                line?.environmentKind,
                line?.origin,
                line?.outcome,
            ],
            ["mongo", "probe", "read", "staging", "test", "person", "ok"],
        );
    });

    test("tests production the same way, as a read", async () => {
        const outcome = await h.runtime.probe("mongo", { environment: "production" });
        assert.equal(outcome.ok, true, outcome.summary);
        assert.match(outcome.summary, /2 collections in orders\./);
        assert.equal(h.connects[0]?.production, true);
        assert.deepEqual(h.jig.resolved, [PRODUCTION_PASSWORD.reference]);
    });

    test("takes the database from an allow list when no service names one, and says so when none is named", async () => {
        const section = defaultSection();
        const connections = section.connections as Record<string, Record<string, unknown>>;
        delete connections.production?.services;
        h.configure(section);
        h.load();
        assert.match(
            (await h.runtime.probe("mongo", { environment: "production" })).summary,
            /collections in orders\./,
        );

        delete connections.staging?.services;
        h.configure(section);
        h.load();
        const bare = await h.runtime.probe("mongo", { environment: "staging" });
        assert.equal(bare.ok, true, bare.summary);
        assert.match(
            bare.summary,
            /^Connected in \d+ ms\. No database is named in its settings, so none was listed\.$/,
        );
        assert.equal(h.backend.of("collections").length, 1, "only the first test listed collections");
    });

    test("says one collection in the singular", async () => {
        h.backend.answers.collections = [{ name: "orders", type: "collection" }];
        assert.match(
            (await h.runtime.probe("mongo", { environment: "staging" })).summary,
            /1 collection in orders_staging\./,
        );
    });

    describe("an environment with several connections", () => {
        const several = () => {
            const section = defaultSection();
            const connections = section.connections as Record<string, unknown>;
            connections.staging = {
                orders: {
                    uri: "mongodb://orders.staging.example.com:27017",
                    user: "agent",
                    password: STAGING_PASSWORD.reference,
                    services: { orders: "orders_staging" },
                },
                billing: {
                    uri: "mongodb://billing.staging.example.com:27017",
                    user: "agent",
                    password: STAGING_PASSWORD.reference,
                    services: { billing: "billing_staging" },
                },
            };
            section.access = { production: (section.access as Record<string, unknown>).production };
            h.configure(section);
            h.load();
        };

        test("tests the one that is named", async () => {
            several();
            const outcome = await h.runtime.probe("mongo", { environment: "staging", cluster: "billing" });
            assert.equal(outcome.ok, true, outcome.summary);
            assert.match(outcome.summary, /collections in billing_staging\./);
            assert.deepEqual(
                h.connects.map((target: ConnectTarget) => target.cluster),
                ["billing"],
            );
        });

        test("tests each in turn when none is named, and tells every one", async () => {
            several();
            const outcome = await h.runtime.probe("mongo", { environment: "staging" });
            assert.equal(outcome.ok, true, outcome.summary);
            assert.match(
                outcome.summary,
                /^orders: Connected in \d+ ms\. 2 collections in orders_staging\. billing: Connected in/,
            );
            assert.deepEqual(
                h.connects.map((target: ConnectTarget) => target.cluster),
                ["orders", "billing"],
            );
            assert.equal(h.backend.closed, 2);
        });

        test("fails as a whole when one fails, and still tells the other", async () => {
            several();
            let pings = 0;
            h.backend.answers.ping = () => {
                if (++pings === 1) throw driverError("MongoServerError", "Authentication failed", { code: 18 });
            };
            const outcome = await h.runtime.probe("mongo", { environment: "staging" });
            assert.equal(outcome.ok, false);
            assert.match(outcome.summary, /orders: the database refused the sign-in for staging\/orders/);
            assert.match(outcome.summary, /billing: Connected in/);
        });

        test("refuses a name that is not one of them", async () => {
            several();
            const outcome = await h.runtime.probe("mongo", { environment: "staging", cluster: "shipping" });
            assert.equal(outcome.ok, false);
            assert.match(outcome.summary, /staging has no connection named "shipping"; it has orders, billing\./);
            assert.equal(h.connects.length, 0);
        });
    });

    test("says what to choose when the target names nothing that is configured, and opens nothing", async () => {
        const none = await h.runtime.probe("mongo", {});
        assert.equal(none.ok, false);
        assert.match(none.summary, /^Say which Mongo connection to test: one of staging, production\.$/);
        const unknown = await h.runtime.probe("mongo", { environment: "qa" });
        assert.match(unknown.summary, /^There is no Mongo connection for "qa"; configured: staging, production\.$/);
        const cluster = await h.runtime.probe("mongo", { environment: "staging", cluster: "orders" });
        assert.match(cluster.summary, /staging has one connection, so a cluster name does not apply\./);
        assert.equal(h.connects.length, 0);
        assert.equal(h.jig.resolved.length, 0, "no secret was read");
    });

    test("says it is not set up when the section is missing", async () => {
        h.jig.reset();
        h.load();
        const outcome = await h.runtime.probe("mongo", { environment: "staging" });
        assert.equal(outcome.ok, false);
        assert.match(outcome.summary, /mongo is not set up|mongo's settings have a problem/);
    });

    test("says what the server did when it refuses the sign-in, and closes what it opened", async () => {
        h.backend.answers.ping = () => {
            throw driverError("MongoServerError", `Authentication failed for ${STAGING_PASSWORD.value}`, { code: 18 });
        };
        const outcome = await h.runtime.probe("mongo", { environment: "staging" });
        assert.equal(outcome.ok, false);
        assert.equal(
            outcome.summary,
            "the database refused the sign-in for staging: check the user and the password reference",
        );
        assert.equal(h.backend.closed, 1);
        assert.ok(!JSON.stringify(outcome).includes(STAGING_PASSWORD.value));
        assert.equal(
            h.backend.of("collections").length,
            0,
            "nothing more is asked of a connection that did not answer",
        );
    });

    test("says it cannot reach the database when the connection cannot be opened", async () => {
        h.load({
            connect: async () => {
                throw driverError("MongoServerSelectionError", "getaddrinfo ENOTFOUND db.staging.example.com");
            },
        });
        const outcome = await h.runtime.probe("mongo", { environment: "staging" });
        assert.equal(outcome.ok, false);
        assert.match(outcome.summary, /^cannot reach the staging database/);
    });

    test("says when the connection works and its collections cannot be listed", async () => {
        h.backend.answers.collections = () => {
            throw driverError("MongoServerError", "not authorized", { code: 13 });
        };
        const outcome = await h.runtime.probe("mongo", { environment: "staging" });
        assert.equal(outcome.ok, false);
        assert.match(
            outcome.summary,
            /^Connected in \d+ ms\. Listing the collections in orders_staging failed: .*Unauthorized/,
        );
        assert.equal(h.backend.closed, 1);
    });

    test("refuses a production connection that is not encrypted, as a call does, before opening it", async () => {
        const section = defaultSection();
        const production = (section.connections as Record<string, Record<string, unknown>>).production;
        delete production?.tls;
        h.configure(section);
        h.load();
        const outcome = await h.runtime.probe("mongo", { environment: "production" });
        assert.equal(outcome.ok, false);
        assert.match(outcome.summary, /production and its connection is not encrypted/);
        assert.equal(h.connects.length, 0);
    });

    test("is a read in the environment: a rule can refuse it, and then nothing is opened", async () => {
        h.jig.setSection("rules", [{ tool: "mongo", action: "probe", environment: "production", decision: "deny" }]);
        const refused = await h.runtime.probe("mongo", { environment: "production" });
        assert.equal(refused.ok, false);
        assert.match(refused.summary, /^Jig's rules do not allow this test: /);
        assert.equal(h.connects.length, 0);
        assert.equal((await h.runtime.probe("mongo", { environment: "staging" })).ok, true);
    });

    describe("through an SSH forward", () => {
        let ssh: FakeSsh;
        beforeEach(() => {
            ssh = fakeSsh();
            h.jig.useProgramsIn(ssh.bin);
        });
        afterEach(() => ssh.remove());

        test("opens the forward the way a call does, connects through it and closes both", async () => {
            const section = defaultSection();
            const staging = (section.connections as Record<string, Record<string, unknown>>).staging as Record<
                string,
                unknown
            >;
            staging.via = { ssh: { host: "bastion.example.com", user: "agent", key: "pass:ssh/bastion" } };
            h.configure(section);
            h.jig.secrets.set("pass:ssh/bastion", "-----BEGIN KEY-----\nabc\n-----END KEY-----\n");
            h.load();
            const outcome = await h.runtime.probe("mongo", { environment: "staging" });
            assert.equal(outcome.ok, true, outcome.summary);
            assert.equal(ssh.runs().length, 1);
            assert.match(h.connects[0]?.uri ?? "", /^mongodb:\/\/127\.0\.0\.1:\d+\//);
            assert.equal(h.connects[0]?.serverName, "db.staging.example.com");
            assert.equal(h.backend.closed, 1);
        });
    });
});
