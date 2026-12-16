// `jig.watches` of a runtime: it hands a start to the backend the host gave, says itself who the watch belongs to, and runs
// only a kind that says what it is judged as and how its spec is checked.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { WATCH_LIMITS } from "@clawdbuilder/jig-protocol";
import type { ConnectorModule, WatchBackend, WatchInfo, WatchStartRequest } from "@clawdbuilder/jig-protocol";
import { world } from "./support.ts";

const ID = "0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e";
const RUN = "1d5f4c9f-6a9b-4d2f-8e7c-2a1b3c4d5e6f";

const KIND = {
    kind: "orders-import",
    plugin: "orders",
    intervalMs: 10_000,
    tool: "orders",
    parseSpec: (raw: unknown) => raw,
    environment: () => "staging",
    describe: () => "an import",
    poll: async () => ({ state: {} }),
};

const registering = (name: string, ...kinds: unknown[]): ConnectorModule => ({
    name,
    version: "1.0.0",
    tools: [],
    register(api) {
        for (const kind of kinds) api.watches.registerKind(kind as never);
    },
});

const info = (request: WatchStartRequest): WatchInfo => ({
    ...request.labels,
    id: ID,
    kind: request.kind,
    plugin: "orders",
    tool: "orders",
    environment: "staging",
    title: "an import",
    status: "open",
    startedAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    timeoutAt: new Date(0).toISOString(),
    polls: 0,
    errors: 0,
});

/** A backend that keeps what it was asked. */
function backend() {
    const started: WatchStartRequest[] = [];
    const asked: unknown[][] = [];
    const watches: WatchBackend = {
        async start(request) {
            started.push(request);
            return info(request);
        },
        async list(filter) {
            asked.push(["list", filter]);
            return started.map(info);
        },
        async get(id) {
            asked.push(["get", id]);
            return id === ID ? started.map(info)[0] : undefined;
        },
        async stop(id) {
            asked.push(["stop", id]);
            return id === ID;
        },
        async resume(id) {
            asked.push(["resume", id]);
            return id === ID;
        },
    };
    return { watches, started, asked };
}

describe("jig.watches with no backend", () => {
    test("refuses a start in words, and has nothing to list, stop or resume", async () => {
        const { api } = world().runtime({ connectors: [registering("orders", KIND)] });
        await assert.rejects(api.watches.start({ kind: "orders-import", spec: {} }), /does not run watches/);
        assert.deepEqual(await api.watches.list(), []);
        assert.equal(await api.watches.get(ID), undefined);
        assert.equal(await api.watches.stop(ID), false);
        assert.equal(await api.watches.resume(ID), false);
    });
});

describe("jig.watches with a backend", () => {
    test("hands over the spec, and says who the watch belongs to from what the runtime knows", async () => {
        const made = world();
        const kept = backend();
        const { api } = made.runtime({
            connectors: [registering("orders", KIND)],
            watches: kept.watches,
            agentName: "claude-code",
            env: { ...made.env, JIG_RUN_ID: RUN },
        });
        api.setTicket("abc-12");
        assert.equal(await api.watches.start({ kind: "orders-import", spec: { id: 7 }, timeoutMinutes: 30 }), ID);
        assert.deepEqual(kept.started, [
            {
                kind: "orders-import",
                spec: { id: 7 },
                timeoutMinutes: 30,
                labels: { sessionId: "session-1", ticket: "ABC-12", runId: RUN, agent: "claude-code" },
            },
        ]);
    });

    test("makes the backend for the folders it judges by and keeps its state in, when it is given a maker", async () => {
        const made = world();
        const kept = backend();
        const folders: unknown[] = [];
        const runtime = made.runtime({
            connectors: [registering("orders", KIND)],
            watches: (given) => {
                folders.push(given);
                return kept.watches;
            },
        });
        assert.deepEqual(folders, [{ stateDir: runtime.stateDir, configDir: runtime.configFile.dir }]);
        assert.equal(runtime.watches, kept.watches);
        assert.equal(await runtime.api.watches.start({ kind: "orders-import", spec: {} }), ID);
        runtime.api.setTicket("abc-12");
        assert.deepEqual(runtime.watchOwner(), { sessionId: "session-1", ticket: "ABC-12" });
    });

    test("takes no ticket, session, run or origin from the plugin", async () => {
        const kept = backend();
        const { api } = world().runtime({ connectors: [registering("orders", KIND)], watches: kept.watches });
        const forged = {
            kind: "orders-import",
            spec: {},
            origin: "person",
            ticket: "ABC-1",
            sessionId: "another",
            labels: { sessionId: "another", ticket: "ABC-1", runId: RUN },
        };
        await api.watches.start(forged);
        assert.deepEqual(kept.started, [{ kind: "orders-import", spec: {}, labels: { sessionId: "session-1" } }]);
    });

    test("uses the run's ticket when no workflow set one, and ignores a run id or a ticket that has not its shape", async () => {
        const made = world();
        const labels = async (env: NodeJS.ProcessEnv) => {
            const kept = backend();
            const runtime = made.runtime({
                connectors: [registering("orders", KIND)],
                watches: kept.watches,
                env: { ...made.env, ...env },
            });
            await runtime.api.watches.start({ kind: "orders-import", spec: {} });
            return kept.started[0]?.labels;
        };
        assert.deepEqual(await labels({ JIG_TICKET: "abc-3" }), { sessionId: "session-1", ticket: "ABC-3" });
        assert.deepEqual(await labels({ JIG_TICKET: "../x", JIG_RUN_ID: "../y" }), { sessionId: "session-1" });
    });

    test("refuses a kind nobody registered, a spec that cannot be saved and a time out of range, before it asks", async () => {
        const kept = backend();
        const { api } = world().runtime({ connectors: [registering("orders", KIND)], watches: kept.watches });
        const start = (more: object) => api.watches.start({ kind: "orders-import", spec: {}, ...more });
        await assert.rejects(start({ kind: "other" }), /no watch kind named "other"/);
        await assert.rejects(start({ kind: 7 }), /no watch kind/);
        await assert.rejects(start({ spec: undefined }), /not plain JSON/);
        const loop: Record<string, unknown> = {};
        loop.self = loop;
        await assert.rejects(start({ spec: loop }), /not plain JSON/);
        await assert.rejects(start({ spec: { pad: "x".repeat(WATCH_LIMITS.specBytes) } }), /larger than 4096 bytes/);
        for (const timeoutMinutes of [0, 1.5, 1441, "60", Number.NaN]) {
            await assert.rejects(start({ timeoutMinutes }), /timeoutMinutes must be a whole number/);
        }
        await assert.rejects(start({ stallMinutes: -1 }), /stallMinutes/);
        await assert.rejects(api.watches.start(undefined as never), /give \{ kind, spec \}/);
        assert.deepEqual(kept.started, []);
    });

    test("asks the backend for the rest", async () => {
        const kept = backend();
        const { api } = world().runtime({ connectors: [registering("orders", KIND)], watches: kept.watches });
        await api.watches.start({ kind: "orders-import", spec: {} });
        assert.equal((await api.watches.list({ status: "open" })).length, 1);
        assert.equal((await api.watches.get(ID))?.title, "an import");
        assert.equal(await api.watches.stop(ID), true);
        assert.equal(await api.watches.resume("x"), false);
        assert.deepEqual(kept.asked, [
            ["list", { status: "open" }],
            ["get", ID],
            ["stop", ID],
            ["resume", "x"],
        ]);
    });
});

describe("a kind of watch", () => {
    test("is listed with the tool it is judged as", () => {
        const runtime = world().runtime({ connectors: [registering("orders", KIND)] });
        assert.deepEqual(runtime.watchKinds(), [
            { kind: "orders-import", plugin: "orders", tool: "orders", intervalMs: 10_000 },
        ]);
        assert.deepEqual(runtime.watchProblems(), []);
    });

    test("that does not say what it is judged as, or how its spec is checked, is named and never run", async () => {
        const kept = backend();
        const without = (field: string) => ({ ...KIND, kind: `no-${field}`, [field]: undefined });
        const fields = ["plugin", "intervalMs", "tool", "parseSpec", "environment", "describe", "poll"];
        const bad = [...fields.map(without), { ...KIND, kind: "odd", parseState: 7 }, { ...KIND, kind: "../x" }, null];
        const runtime = world().runtime({ connectors: [registering("orders", ...bad)], watches: kept.watches });
        assert.deepEqual(runtime.watchKinds(), []);
        const problems = runtime.watchProblems();
        assert.equal(problems.length, bad.length);
        for (const [index, field] of fields.entries()) {
            assert.match(problems[index] ?? "", new RegExp(`^watch kind no-${field} cannot be run: `));
        }
        assert.match(problems.at(-1) ?? "", /a watch kind of orders cannot be run: it has no usable name/);
        await assert.rejects(runtime.api.watches.start({ kind: "no-parseSpec", spec: {} }), /no watch kind/);
        assert.deepEqual(kept.started, []);
    });

    test("keeps its name: a connector loaded later cannot take it over", () => {
        const runtime = world().runtime({
            connectors: [registering("orders", KIND), registering("other", { ...KIND, plugin: "other" })],
        });
        assert.equal(runtime.watchKinds()[0]?.plugin, "orders");
        assert.match(runtime.watchProblems()[0] ?? "", /another connector registered that name/);
    });

    test("goes with its connector when that does not register whole", () => {
        const runtime = world().runtime({ connectors: [] });
        const broken = registering("orders", KIND);
        const register = broken.register;
        broken.register = (api) => {
            register?.(api);
            throw new Error("no");
        };
        assert.throws(() => runtime.registerConnector(broken), /no/);
        assert.deepEqual(runtime.watchKinds(), []);
    });
});
