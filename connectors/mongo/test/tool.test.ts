// The tool as a Jig runtime runs it: classify, ask, execute. Reads in a test environment and in production, what the
// model is told when the database or the route fails, the time limit of a call, and the end of the session.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { driverError } from "./fake-backend.ts";
import { framedText } from "./frame.ts";
import { ok, setupHarness } from "./harness.ts";
import type { CallResult, Harness } from "./harness.ts";
import { createMongoConnector } from "../src/index.ts";
import { InputError } from "../src/values.ts";
import { PRODUCTION_PASSWORD, STAGING_PASSWORD } from "./section.ts";

let h: Harness;
beforeEach(() => void (h = setupHarness()));
afterEach(async () => h.close());

const target = { database: "orders", collection: "orders" };
/** Why a call did not run: a block when jig-core stopped it before asking, or the tool's own refusal. */
const refusalOf = (result: { blocked?: string; error?: Error }): string =>
    result.blocked ?? result.error?.message ?? "";

const find = (environment: string, extra: Record<string, unknown> = {}) => ({
    action: "find",
    environment,
    ...target,
    ...extra,
});
const factsOf = (id: string) => Object.assign({}, ...(h.jig.facts.get(id) ?? []));

describe("a read in a test environment", () => {
    test("runs without asking, connects as configured, and returns the documents without what is denied", async () => {
        h.backend.answers.find = [{ _id: 1, status: "open", notes: "private", password: "p" }];
        const result = await h.call(find("staging", { filter: { status: "open" } }));
        assert.equal(
            ok(result),
            framedText("mongo find staging orders.orders: 1 document", ['{"_id":1,"status":"open"}']),
        );
        assert.equal(result.preview, undefined, "a read does not ask");
        assert.deepEqual(factsOf(result.id), { returned: 1 });
        assert.deepEqual(h.connects, [
            {
                environment: "staging",
                uri: "mongodb://db.staging.example.com:27017",
                user: "agent",
                password: STAGING_PASSWORD.value,
                production: false,
            },
        ]);
    });

    test("the connection is kept for the next call, and the password never reaches a result", async () => {
        const texts = [
            ok(await h.call(find("staging"))),
            ok(await h.call({ action: "count", environment: "staging", ...target })),
            ok(await h.call({ action: "databases", environment: "staging" })),
        ];
        assert.equal(h.connects.length, 1);
        assert.deepEqual(h.jig.resolved, ["pass:mongo/staging"]);
        for (const text of texts) assert.ok(!text.includes(STAGING_PASSWORD.value));
    });

    test("the password goes to the driver alone: no text, preview, detail or fact speaks it", async () => {
        const shown: string[] = [];
        const keep = (result: CallResult) => {
            shown.push(
                result.text,
                result.error?.message ?? "",
                JSON.stringify(result.details ?? {}),
                JSON.stringify(result.preview ?? {}),
                JSON.stringify(factsOf(result.id)),
            );
        };
        keep(await h.call(find("staging")));
        keep(await h.call({ action: "insert", environment: "staging", ...target, documents: [{ n: 1 }] }));
        h.backend.answers.find = () => {
            throw driverError("MongoServerError", "Authentication failed.", { code: 18 });
        };
        keep(await h.call(find("staging")));
        for (const text of shown) assert.ok(!text.includes(STAGING_PASSWORD.value), text);
        assert.equal(h.connects[0]?.password, STAGING_PASSWORD.value, "the driver gets it, and only the driver");
        assert.ok(!(h.connects[0]?.uri ?? "").includes(STAGING_PASSWORD.value), "the address holds no credential");
    });

    test("the time limit of the call goes to the database, and the result has details and no documents in them", async () => {
        const result = await h.call(find("staging", { maxTimeMS: 2500, limit: 3 }));
        assert.equal(h.backend.calls[0]?.req.maxTimeMS, 2500);
        assert.equal((h.backend.calls[0]!.query as any).limit, 3);
        assert.deepEqual(result.details, { action: "find", environment: "staging", count: 0, partial: false });
    });
});

describe("a service", () => {
    test("resolves to the database that connection maps, and the record names that database", async () => {
        h.backend.answers.find = [];
        const result = await h.call({
            action: "find",
            environment: "staging",
            service: "orders",
            collection: "orders",
        });
        assert.equal(ok(result), "mongo find staging orders_staging.orders: 0 documents");
        assert.equal(factsOf(result.id).database, "orders_staging");
    });

    test("the preview names the resolved database", async () => {
        h.backend.answers.count = 2;
        const result = await h.call({
            action: "update",
            environment: "staging",
            service: "orders",
            collection: "orders",
            filter: { status: "open" },
            update: { $set: { status: "shipped" } },
            which: "one",
        });
        assert.match(result.preview?.summary ?? "", /orders_staging\.orders/);
    });

    test("uses the other environment's name for the same service", async () => {
        h.backend.answers.find = [];
        const result = await h.call({
            action: "find",
            environment: "production",
            service: "orders",
            collection: "orders",
        });
        assert.equal(ok(result), "mongo find production orders.orders: 0 documents");
        assert.equal(factsOf(result.id).database, "orders");
    });

    test("an unknown service names the known ones and the closest", async () => {
        const result = await h.call({ action: "find", environment: "staging", service: "order", collection: "orders" });
        assert.match(refusalOf(result), /no service "order".*known services: billing, orders.*did you mean "orders"/);
    });

    test("database and service together is refused", async () => {
        const result = await h.call({
            action: "find",
            environment: "staging",
            database: "orders",
            service: "orders",
            collection: "orders",
        });
        assert.match(refusalOf(result), /give database or service, not both/);
    });
});

describe("mongo access", () => {
    test("reads the configured rules with no database, and opens no connection", async () => {
        h.load({
            connect: async () => {
                throw new Error("the database is down");
            },
        });
        const result = await h.call({ action: "access", environment: "staging" });
        assert.match(result.text, /^mongo access staging\ndeny list:/);
        assert.match(result.text, /fields: \*\.notes/, "a global field rule keeps its scope");
        assert.match(result.text, /always denied: admin, config, local \(system databases\), system\.\* collections/);
        assert.equal(h.connects.length, 0, "no connection was asked for");
        const admin = await h.call({
            action: "find",
            environment: "staging",
            database: "admin",
            collection: "users",
            filter: {},
        });
        assert.match(admin.error?.message ?? admin.text, /always denied/);
    });
});

describe("a read in production", () => {
    test("reads only the allowed fields through a forced projection, from a secondary where there is one", async () => {
        h.backend.answers.find = [{ _id: 1, status: "open", items: [{ sku: "a", token: "t" }], internalNotes: "x" }];
        const result = await h.call(find("production", { filter: { status: "open" } }));
        assert.equal(
            ok(result),
            framedText("mongo find production orders.orders: 1 document", [
                '{"_id":1,"status":"open","items":[{"sku":"a"}]}',
            ]),
        );
        assert.deepEqual((h.backend.of("find")[0]!.query as any).projection, {
            _id: 1,
            status: 1,
            items: 1,
            createdAt: 1,
        });
        assert.deepEqual(h.connects[0], {
            environment: "production",
            uri: "mongodb://db.example.com:27017",
            user: "agent-readonly",
            password: PRODUCTION_PASSWORD.value,
            production: true,
            tls: true,
        });
    });

    test("the tool leaves masking to jig-core, whose backstop masks every production result", () => {
        assert.equal(h.declaration.masksOwnResults, undefined);
    });

    test("a write is blocked, and the database is never touched", async () => {
        const result = await h.call({
            action: "delete",
            environment: "production",
            ...target,
            filter: { status: "open" },
            which: "one",
        });
        // Jig's floor refuses it before the tool is asked anything.
        assert.match(result.blocked ?? "", /mongo delete is refused by Jig's floor: it writes to production/);
        assert.equal(h.backend.calls.length, 0);
        assert.equal(h.connects.length, 0);
    });
});

describe("when the database or the route fails", () => {
    const failing = async (error: unknown, environment = "staging") => {
        h.backend.answers.find = () => {
            throw error;
        };
        const result = await h.call(find(environment));
        return result.error?.message ?? `no error: ${result.text}`;
    };

    test("each failure is one line that says what to do, with the call named", async () => {
        assert.equal(
            await failing(driverError("MongoServerSelectionError")),
            "mongo find staging orders.orders: cannot reach the staging database: check the network, the VPN and the route, then try again",
        );
        assert.equal(
            await failing(driverError("MongoNetworkError")),
            "mongo find staging orders.orders: the connection to the database dropped",
        );
        assert.equal(
            await failing(driverError("MongoServerError", "x", { code: 18 })),
            "mongo find staging orders.orders: the database refused the sign-in for staging: check the user and the password reference",
        );
        assert.equal(
            await failing(driverError("MongoServerError", "x", { code: 13 })),
            "mongo find staging orders.orders: the database user cannot do this in staging (Unauthorized): it needs another role",
        );
        assert.equal(
            await failing(driverError("MongoServerError", "x", { code: 50 })),
            "mongo find staging orders.orders: the query ran longer than maxTimeMS 10000: narrow the filter to an indexed field, or raise maxTimeMS",
        );
        assert.equal(
            await failing(new Error("something odd")),
            "mongo find staging orders.orders: the database driver failed (unknown error); try again or narrow the request",
        );
    });

    test("a test environment gets the server's own words, a production one never does: they can echo values", async () => {
        const error = driverError("MongoServerError", "Failed to parse: customer 4111 not found", {
            code: 8000,
            codeName: "AtlasError",
        });
        assert.match(
            await failing(error),
            /rejected the request \(AtlasError\): Failed to parse: customer 4111 not found$/,
        );
        assert.equal(
            await failing(error, "production"),
            "mongo find production orders.orders: the database rejected the request (AtlasError)",
        );
    });

    test("a connection that failed is dropped: the next call opens a new one; one the server answered on is kept", async () => {
        await failing(driverError("MongoNetworkError"));
        h.backend.answers.find = [];
        ok(await h.call(find("staging")));
        assert.equal(h.connects.length, 2);
        h.backend.answers.find = () => {
            throw driverError("MongoServerError", "bad", { code: 2, codeName: "BadValue" });
        };
        await h.call(find("staging"));
        h.backend.answers.find = [];
        ok(await h.call(find("staging")));
        assert.equal(h.connects.length, 2);
    });

    test("a call that is over its time, or cancelled, ends with one line", async () => {
        h.close();
        h = setupHarness({ deadlineMs: 60 });
        h.backend.answers.find = () => new Promise(() => {});
        assert.equal(
            (await h.call(find("staging"))).error?.message,
            "mongo find staging orders.orders: the call hit its time limit or was cancelled",
        );
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 20);
        h.close();
        h = setupHarness();
        h.backend.answers.find = () => new Promise(() => {});
        assert.match(
            (await h.call(find("staging"), { signal: controller.signal })).error?.message ?? "",
            /the call hit its time limit or was cancelled/,
        );
    });

    test("an error of the model's own making (invalid input found while running) passes through unchanged", async () => {
        h.backend.answers.find = () => {
            throw new InputError("not for the database");
        };
        const result = await h.call(find("staging"));
        assert.equal(result.error?.message, "not for the database");
        assert.equal(h.connects.length, 1, "and the connection is kept");
    });
});

describe("the end of the runtime, and a connector that is not registered", () => {
    test("the connections are closed when the runtime stops, and none is opened after", async () => {
        ok(await h.call(find("staging")));
        assert.equal(h.backend.closed, 0);
        const runtime = h.runtime;
        await h.close();
        assert.equal(h.backend.closed, 1);
        const after = await runtime.executeCall({ callId: "late", tool: "mongo", input: find("staging") });
        assert.equal(after.isError, true);
        assert.match(after.text, /Jig is stopping: the connection was not opened/);
        assert.equal(h.connects.length, 1);
    });

    test("a connector that no runtime registered previews nothing and connects nowhere", async () => {
        const connector = createMongoConnector({
            connect: async () => {
                throw new Error("must not connect");
            },
        });
        const tool = connector.tools[0];
        assert.ok(tool?.preview !== undefined);
        const write = { action: "insert", environment: "staging", ...target, documents: [{ n: 1 }] };
        await assert.rejects(tool.preview(write, new AbortController().signal), /not registered with a Jig runtime/);
    });

    test("a connector serves one runtime: a second one is refused", () => {
        const connector = createMongoConnector();
        const api = h.runtime.api;
        connector.register?.(api);
        connector.register?.(api);
        assert.throws(() => connector.register?.({ ...api }), /make one connector for each runtime/);
    });
});

describe("the tool", () => {
    test("runs one call at a time and in order, so a write is done before the read that checks it", () => {
        assert.equal(h.tool.sequential, true);
        assert.equal(h.tool.tool, "mongo");
        assert.equal(h.tool.plugin, "mongo");
    });

    test("every action is in its description of parameters", () => {
        const action = (h.tool.input as any).properties.action;
        for (const name of [
            "databases",
            "collections",
            "schema",
            "stats",
            "indexes",
            "index_stats",
            "explain",
            "count",
            "find",
            "distinct",
            "sample",
            "aggregate",
            "insert",
            "update",
            "replace",
            "delete",
            "bulk",
            "create_index",
            "drop_index",
        ]) {
            assert.ok(action.enum.includes(name), name);
        }
    });
});

describe("an environment with several connections", () => {
    const section = () => ({
        connections: {
            staging: {
                orders: {
                    uri: "mongodb://orders.staging.example.com:27017",
                    user: "agent",
                    password: STAGING_PASSWORD.reference,
                },
                billing: {
                    uri: "mongodb://billing.staging.example.com:27017",
                    user: "agent",
                    password: STAGING_PASSWORD.reference,
                },
            },
            production: {
                uri: "mongodb://db.example.com:27017",
                tls: true,
                user: "agent-readonly",
                password: PRODUCTION_PASSWORD.reference,
            },
        },
        access: {
            staging: { orders: { deny: ["*.notes"] }, billing: { deny: ["cards.*"] } },
            production: { allow: { "orders.orders": ["_id", "status"] } },
        },
    });
    beforeEach(() => h.configure(section()));

    test("needs `cluster`, and a call without it is refused before anyone is asked, naming the choices", async () => {
        const result = await h.call(find("staging"));
        // A read is allowed by the table and does not ask, so its refusal is the tool's own error, not a block.
        assert.equal(
            result.error?.message,
            "staging has several connections: add cluster, one of orders, billing; call mongo access to see each one's rules",
        );
        assert.equal(h.connects.length, 0);
        // The refusal is the preview's now: classification is from the input alone.
        await assert.rejects(
            h.declaration.preview?.(
                { action: "count", environment: "staging", ...target },
                new AbortController().signal,
            ) ?? Promise.resolve(),
            /staging has several connections: add cluster/,
        );
    });

    test("`cluster` picks the connection: each has its own address, and they are kept separately", async () => {
        ok(await h.call(find("staging", { cluster: "orders" })));
        ok(await h.call(find("staging", { cluster: "billing" })));
        ok(await h.call(find("staging", { cluster: "orders" })));
        assert.deepEqual(
            h.connects.map((connect) => [connect.environment, connect.cluster, connect.uri]),
            [
                ["staging", "orders", "mongodb://orders.staging.example.com:27017"],
                ["staging", "billing", "mongodb://billing.staging.example.com:27017"],
            ],
            "one connection each, and the first is reused",
        );
    });

    test("a name that is not one of them is refused with the names there are", async () => {
        const result = await h.call(find("staging", { cluster: "invoices" }));
        assert.equal(
            refusalOf(result),
            'staging has no connection named "invoices"; cluster is one of orders, billing',
        );
        const odd = await h.call(find("staging", { cluster: "../x" }));
        assert.match(refusalOf(odd), /staging has no connection named "\.\.\/x"/);
        const notText = await h.call(find("staging", { cluster: 7 }));
        assert.match(refusalOf(notText), /cluster must be text/);
    });

    test("an environment with one connection refuses it, and says to leave it out", async () => {
        const result = await h.call(find("production", { cluster: "orders" }));
        assert.equal(refusalOf(result), "production has one connection, so cluster is not used there: leave it out");
        assert.equal(
            ok(await h.call(find("production", { projection: { status: 1 } }))).startsWith("mongo find production"),
            true,
        );
    });

    test("an unknown environment is named before its clusters are", async () => {
        const result = await h.call(find("nowhere", { cluster: "orders" }));
        assert.match(refusalOf(result), /unknown environment "nowhere"; configured: staging, production/);
    });

    test("is classified by its environment: the connection's name changes neither the kind nor the effect", async () => {
        const read = await h.call(find("staging", { cluster: "billing" }));
        assert.deepEqual(read.cls, { action: "find", environment: "staging", effect: "read" });
        const write = await h.call({
            action: "insert",
            environment: "staging",
            cluster: "billing",
            ...target,
            documents: [{ n: 1 }],
        });
        assert.deepEqual(write.cls, { action: "insert", environment: "staging", effect: "write" });
        // Production is read-only whatever the connection.
        const refused = await h.call({ action: "insert", environment: "production", ...target, documents: [{ n: 1 }] });
        assert.match(refused.blocked ?? "", /refused by Jig's floor: it writes to production/);
    });

    test("the access rules of each connection apply to it alone", async () => {
        const billing = await h.call({
            action: "count",
            environment: "staging",
            cluster: "billing",
            database: "cards",
            collection: "visa",
        });
        assert.match(refusalOf(billing), /cards\.visa is denied by the access list/);
        const orders = await h.call({
            action: "count",
            environment: "staging",
            cluster: "orders",
            database: "cards",
            collection: "visa",
        });
        ok(orders);
        h.backend.answers.find = [{ _id: 1, notes: "private", status: "open" }];
        assert.equal(
            ok(await h.call(find("staging", { cluster: "orders" }))),
            framedText("mongo find staging/orders orders.orders: 1 document", ['{"_id":1,"status":"open"}']),
            "orders hides notes",
        );
        h.backend.answers.find = [{ _id: 1, notes: "kept", status: "open" }];
        assert.match(ok(await h.call(find("staging", { cluster: "billing" }))), /"notes":"kept"/);
    });

    test("a result names the connection, and its details and facts carry it", async () => {
        h.backend.answers.find = [];
        const result = await h.call(find("staging", { cluster: "billing" }));
        assert.match(ok(result), /^mongo find staging\/billing orders\.orders: /);
        assert.deepEqual(result.details, {
            action: "find",
            environment: "staging",
            cluster: "billing",
            count: 0,
            partial: false,
        });
        assert.deepEqual(factsOf(result.id), { returned: 0, cluster: "billing" });
    });

    test("a write is previewed with its connection, and the fingerprint tells one connection from another", async () => {
        h.backend.answers.count = 3;
        const insert = (cluster: string) => ({
            action: "update",
            environment: "staging",
            cluster,
            database: "orders",
            collection: "orders",
            filter: { status: "stuck" },
            update: { $set: { status: "shipped" } },
            which: "many",
        });
        const orders = await h.call(insert("orders"));
        ok(orders);
        assert.equal(orders.preview?.summary, "update many in orders.orders (staging/orders): 3 documents match");
        assert.match(
            orders.preview?.body ?? "",
            /Environment: staging\n\nConnection: orders\n\nCollection: orders\.orders/,
        );
        const billing = await h.call(insert("billing"));
        ok(billing);
        assert.notEqual(orders.preview?.fingerprint, billing.preview?.fingerprint);
    });

    test("a failure names the connection, so the model can tell which one is down", async () => {
        const harness = setupHarness({
            connect: async () => {
                throw driverError("MongoServerSelectionError", "connect ECONNREFUSED 10.0.0.5:27017");
            },
        });
        harness.configure(section());
        try {
            const result = await harness.call(find("staging", { cluster: "billing" }));
            assert.match(result.error?.message ?? "", /cannot reach the staging\/billing database/);
            assert.ok(!(result.error?.message ?? "").includes("10.0.0.5"));
        } finally {
            await harness.close();
        }
    });
});
