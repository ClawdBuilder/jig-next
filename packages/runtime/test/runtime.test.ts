// A runtime from end to end with no agent: the configuration it loads, what it allows, asks and refuses, what the model
// gets back, and the records it writes into the state folder it was given.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import type { ConnectorModule } from "@clawdbuilder/jig-protocol";
import type { ApprovalRequest, Runtime } from "@clawdbuilder/jig-runtime";
import { answering, EMAIL, ordersConnector, ordersTool, TOKEN, world } from "./support.ts";
import type { Orders } from "./support.ts";

let calls = 0;
const run = (runtime: Runtime, input: Record<string, unknown>, tool = "orders") =>
    runtime.executeCall({ callId: `call-${++calls}`, tool, input, enforcedBy: "mcp", agent: "test-agent" });
const update = (env = "staging", id = "ORD-1") => ({ action: "update", env, id });

describe("the configuration", () => {
    test("holds what an extended company file declares, with your section laid over its defaults", () => {
        const runtime = world().runtime();
        assert.deepEqual(runtime.config.problems, []);
        assert.equal(runtime.config.environments.kindOf("staging"), "test");
        assert.equal(runtime.config.environments.kindOf("live-eu"), "production");
        assert.deepEqual(runtime.config.maskFields, ["subscriberAlias"]);
        assert.equal(runtime.config.rules.length, 1);
        assert.deepEqual(runtime.api.config.section("orders"), {
            baseUrl: "https://api.staging.example.com",
            limit: 10,
        });
        assert.deepEqual(runtime.api.config.problems("orders"), []);
        assert.equal(runtime.configFile.exists, true);
    });

    test("keeps a section that fails its check to itself", () => {
        const runtime = world({ extends: "./company.json", orders: { limit: "ten" } }).runtime();
        assert.equal(runtime.api.config.section("orders"), undefined);
        assert.deepEqual(runtime.api.config.problems("orders"), ["orders.limit: must be a number"]);
        assert.deepEqual(runtime.config.problems, []);
    });

    test("counts what a connector adds from code before it judges your rules", async () => {
        const rules = [{ tool: "orders", environment: "sandbox-eu", decision: "allow" }];
        const adds: ConnectorModule = {
            name: "company",
            version: "1.0.0",
            tools: [],
            register(api) {
                api.config.addEnvironments({ "sandbox-eu": { kind: "test" } });
                api.config.addMaskFields(["nickAlias"]);
                api.config.enableSecretBackends(["file"]);
            },
        };
        const made = world({ extends: "./company.json", rules });
        const runtime = made.runtime({ connectors: [adds, ordersConnector()] });
        assert.deepEqual(runtime.config.problems, []);
        assert.deepEqual(runtime.config.secrets.backends, ["env", "file"]);
        assert.ok(runtime.config.maskFields.includes("nickAlias"));
        assert.equal((await run(runtime, update("sandbox-eu"))).decision, "allow");
    });

    test("fails closed on a broken jig.json: only reads go on", async () => {
        const made = world("{ not json");
        made.env.ORDERS_TOKEN = TOKEN;
        const { asked, askApproval } = answering("allow");
        const orders: Orders = { ran: [], version: 1 };
        const runtime = made.runtime({ askApproval, connectors: [ordersConnector(orders)] });
        const refused = await run(runtime, update());
        assert.equal(refused.decision, "deny");
        assert.equal(refused.errorKind, "denied");
        assert.match(refused.text, /configuration has a problem/);
        assert.equal(asked.length, 0);
        assert.equal(orders.ran.length, 0);
        assert.equal((await run(runtime, { action: "list", env: "local" })).decision, "allow");
    });

    test("publishes nothing: no global is set, and two runtimes share nothing", async () => {
        const one = world().runtime({ askApproval: answering("allow-session").askApproval });
        const two = world().runtime();
        assert.equal((globalThis as Record<symbol, unknown>)[Symbol.for("jig.core.api/v1")], undefined);
        assert.deepEqual(
            Object.getOwnPropertySymbols(globalThis).filter((symbol) => String(symbol).includes("jig")),
            [],
        );
        assert.notEqual(one.api, two.api);
        await run(one, update());
        assert.equal((await run(two, update())).errorKind, "no-screen");
        one.redactor.register("only-in-the-first-runtime");
        assert.equal(two.redactor.text("only-in-the-first-runtime"), "only-in-the-first-runtime");
    });
});

describe("a read", () => {
    test("in production is allowed, masked, redacted and recorded into stateDir without its text", async () => {
        const made = world();
        const progress: string[] = [];
        const runtime = made.runtime();
        const result = await runtime.executeCall({
            callId: "read-1",
            tool: "orders",
            input: { action: "list", env: "live-eu" },
            progress: (text) => progress.push(text),
        });
        assert.equal(result.decision, "allow");
        assert.equal(result.outcome, "ok");
        assert.equal(result.isError, false);
        const everything = JSON.stringify([result, progress]);
        for (const secret of [TOKEN, EMAIL, "blue-heron"]) assert.ok(!everything.includes(secret), everything);
        assert.match(result.text, /email#.*\[redacted\]/);
        assert.match(JSON.stringify(result.data), /"id":"ORD-1".*personal#/);
        assert.equal(progress.length, 1);

        const [record] = made.records();
        assert.equal(record?.tool, "orders");
        assert.equal(record?.action, "list");
        assert.equal(record?.environment, "live-eu");
        assert.equal(record?.environmentKind, "production");
        assert.equal(record?.session, "session-1");
        assert.equal(record?.opKind, "tool.call");
        assert.equal(record?.toolCallId, "read-1");
        const raw = JSON.stringify(made.records());
        assert.ok(!raw.includes(TOKEN) && !raw.includes(EMAIL), raw);
    });

    test("outside a masked environment keeps the address and still loses the secret", async () => {
        const result = await run(world().runtime(), { action: "list", env: "staging" });
        assert.ok(result.text.includes(EMAIL));
        assert.ok(!JSON.stringify(result).includes(TOKEN));
    });

    test("that is too long is cut, spilled into stateDir after cleaning, and loses its data", async () => {
        const made = world();
        const long: ConnectorModule = {
            name: "long",
            version: "1.0.0",
            tools: [
                {
                    ...ordersTool(),
                    tool: "dump",
                    classify: () => ({ environment: "live-eu", effect: "read" }),
                    execute: async () => ({ text: `${EMAIL} `.repeat(5_000), data: { email: EMAIL } }),
                },
            ],
        };
        const result = await run(made.runtime({ connectors: [long] }), {}, "dump");
        assert.equal(result.data, undefined);
        const spill = String(made.records()[0]?.spill);
        assert.ok(spill.startsWith(path.join(made.stateDir, "spill", "session-1")), spill);
        assert.ok(result.text.includes(spill));
        assert.ok(!readFileSync(spill, "utf8").includes(EMAIL));
    });
});

describe("a write", () => {
    test("to production is refused by the floor, and nobody is asked", async () => {
        const made = world({ extends: "./company.json", orders: { limit: 1 } });
        const { asked, askApproval } = answering("allow");
        const orders: Orders = { ran: [], version: 1 };
        const runtime = made.runtime({ askApproval, connectors: [ordersConnector(orders)] });
        const result = await run(runtime, update("live-eu"));
        assert.equal(result.decision, "deny");
        assert.equal(result.errorKind, "denied");
        assert.match(result.text, /^Blocked by Jig: .*floor/);
        assert.equal(asked.length + orders.ran.length, 0);
        assert.equal(made.records()[0]?.decisionSource, "floor");
        assert.equal(made.records()[0]?.outcome, "blocked");
    });

    test("to staging asks; allowed once it runs with the preview the person saw", async () => {
        const made = world();
        const { asked, askApproval } = answering("allow", "allow");
        const runtime = made.runtime({ askApproval });
        const result = await run(runtime, update());
        assert.equal(result.outcome, "ok");
        assert.equal(result.decision, "ask");
        assert.deepEqual(result.facts, { updated: 1 });
        assert.equal(asked[0]?.preview.fingerprint, "ORD-1@1");
        assert.equal(asked[0]?.header, "orders · update · staging · write");
        assert.equal(asked[0]?.allowSession, true);
        await run(runtime, update());
        assert.equal(asked.length, 2, "allow answers one call only");
        assert.equal(made.records()[0]?.answer, "allow");
        assert.equal(made.records()[0]?.approval, "dialog");
    });

    test("is refused by the tool when it changed since the preview, whatever the asker did to its copy", async () => {
        const made = world();
        const orders: Orders = { ran: [], version: 1 };
        const runtime = made.runtime({
            connectors: [ordersConnector(orders)],
            askApproval: async (request: ApprovalRequest) => {
                orders.version = 2;
                request.preview.fingerprint = "ORD-1@2";
                request.input.id = "ORD-2";
                return "allow";
            },
        });
        const result = await run(runtime, update());
        assert.equal(result.errorKind, "refused");
        assert.equal(result.outcome, "blocked");
        assert.match(result.text, /changed since the preview/);
        assert.equal(orders.ran[0]?.id, "ORD-1");
    });

    test("allowed for the session is not asked again, in that environment only", async () => {
        const made = world();
        const { asked, askApproval } = answering("allow-session");
        const runtime = made.runtime({ askApproval });
        await run(runtime, update());
        const second = await run(runtime, update());
        assert.equal(second.decision, "allow");
        assert.equal(asked.length, 1);
        assert.equal(made.records()[1]?.decisionSource, "session");
        assert.equal((await run(runtime, update("external"))).errorKind, "declined");
        assert.equal(asked.length, 2);
    });

    for (const [word, errorKind] of [
        ["decline", "declined"],
        ["expired", "expired"],
        ["dismissed", "dismissed"],
        ["something else", "dismissed"],
    ] as const) {
        test(`answered "${word}" does not run`, async () => {
            const made = world();
            const orders: Orders = { ran: [], version: 1 };
            const runtime = made.runtime({
                askApproval: answering(word).askApproval,
                connectors: [ordersConnector(orders)],
            });
            const result = await run(runtime, update());
            assert.equal(result.errorKind, errorKind);
            assert.equal(result.outcome, "blocked");
            assert.equal(result.isError, true);
            assert.equal(orders.ran.length, 0);
            assert.equal(made.records()[0]?.errorKind, errorKind);
            assert.equal(made.records()[0]?.answer, "decline");
        });
    }

    test("with no screen is refused as no-screen", async () => {
        const { asked, askApproval } = answering("allow");
        for (const options of [{ askApproval, hasUI: false }, {}]) {
            const result = await run(world().runtime(options), update());
            assert.equal(result.errorKind, "no-screen");
            assert.equal(result.decision, "deny");
        }
        assert.equal(asked.length, 0);
    });

    test("with input the tool calls invalid is blocked without asking", async () => {
        const made = world();
        const { asked, askApproval } = answering("allow");
        const runtime = made.runtime({ askApproval });
        for (const input of [update("staging", "bad"), { action: "update", id: EMAIL }]) {
            const result = await run(runtime, input);
            assert.equal(result.errorKind, "invalid");
            assert.equal(result.outcome, "blocked");
        }
        assert.equal(asked.length, 0);
    });

    test("is cancelled while the question is open, and fails closed when asking fails", async () => {
        const orders: Orders = { ran: [], version: 1 };
        const controller = new AbortController();
        const waiting = world().runtime({
            connectors: [ordersConnector(orders)],
            askApproval: () => {
                setImmediate(() => controller.abort());
                return new Promise(() => {});
            },
        });
        const request = { callId: "cancel-1", tool: "orders", input: update(), signal: controller.signal };
        assert.equal((await waiting.executeCall(request)).errorKind, "dismissed");
        const failing = world().runtime({
            connectors: [ordersConnector(orders)],
            askApproval: async () => {
                throw new Error("the screen is gone");
            },
        });
        assert.equal((await run(failing, update())).errorKind, "internal");
        assert.equal(orders.ran.length, 0);
    });

    test("a cancelled question that never settles does not hold up the next one", async () => {
        const controller = new AbortController();
        let asked = 0;
        const runtime = world().runtime({
            askApproval: () => {
                if (++asked > 1) return Promise.resolve("allow");
                setImmediate(() => controller.abort());
                return new Promise(() => {});
            },
        });
        await runtime.executeCall({ callId: "stuck", tool: "orders", input: update(), signal: controller.signal });
        const next = await run(runtime, update());
        assert.equal(next.outcome, "ok");
        assert.equal(asked, 2);
    });

    test("can be answered by a click on the preview page", async () => {
        const runtime: Runtime = world().runtime({
            askApproval: async (request, signal) => {
                const page = await runtime.previews.open({
                    preview: request.preview,
                    header: request.header,
                    approval: { allowSession: request.allowSession },
                });
                const html = await (await fetch(page.url)).text();
                const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? "";
                const waiting = page.waitForAnswer(signal);
                await fetch(page.url.replace("/p/", "/answer/"), {
                    method: "POST",
                    headers: { origin: new URL(page.url).origin },
                    body: new URLSearchParams({ csrf, decision: "allow" }),
                });
                return waiting;
            },
        });
        const result = await run(runtime, update());
        assert.equal(result.outcome, "ok");
        assert.doesNotMatch(JSON.stringify(result), /127\.0\.0\.1/);
    });

    test("a gate can only make it stricter", async () => {
        const gated: ConnectorModule = {
            name: "gate",
            version: "1.0.0",
            tools: [],
            register(api) {
                api.gates.register({
                    name: "frozen",
                    plugin: "gate",
                    check: (call) =>
                        call.effect === "write"
                            ? { decision: "ask", reason: "a change freeze is on" }
                            : { decision: "deny", reason: "reads are paused" },
                });
            },
        };
        const { asked, askApproval } = answering("allow-session", "allow");
        const runtime = world().runtime({ askApproval, connectors: [ordersConnector(), gated] });
        await run(runtime, update());
        await run(runtime, update());
        assert.equal(asked.length, 2, "a gate that asks asks every time");
        assert.match(asked[0]?.preview.summary ?? "", /Asked by frozen/);
        const read = await run(runtime, { action: "list", env: "local" });
        assert.equal(read.decision, "deny");
        assert.match(read.text, /reads are paused/);
    });
});

describe("a call that cannot run", () => {
    test("names no tool: it is blocked and recorded with no classification", async () => {
        const made = world();
        const result = await run(made.runtime(), {}, "nothing");
        assert.equal(result.outcome, "blocked");
        assert.equal(result.errorKind, "not-run");
        assert.equal(result.decision, "deny");
        const [record] = made.records();
        assert.equal(record?.tool, "nothing");
        assert.equal(record?.decision, undefined);
        assert.equal(record?.environment, undefined);
        assert.equal(record?.agent, "test-agent");
        assert.equal(record?.enforcedBy, "mcp");
    });

    test("reuses the id of an open call: it is refused", async () => {
        const runtime = world().runtime();
        const input = { action: "list", env: "local" };
        const both = await Promise.all(
            [1, 2].map(() => runtime.executeCall({ callId: "same", tool: "orders", input })),
        );
        assert.deepEqual(both.map((result) => result.errorKind).sort(), ["internal", undefined].sort());
    });

    test("comes from a connector whose register failed: it brings no tool", () => {
        const runtime = world().runtime({ connectors: [] });
        const broken: ConnectorModule = {
            ...ordersConnector(),
            register() {
                throw new Error("no");
            },
        };
        assert.throws(() => runtime.registerConnector(broken), /no/);
        assert.equal(runtime.tools.size, 0);
    });

    test("never wrote outside the state folder it was given", () => {
        const made = world();
        made.env.JIG_STATE_DIR = path.join(made.root, "from-env");
        made.runtime().api.records?.recall({ tool: "orders", action: "recall", plugin: "orders", entries: 1 });
        assert.equal(made.records().length, 1);
        assert.equal(existsSync(path.join(made.root, "from-env")), false);
    });
});

describe("stopping", () => {
    const closing = (name: string, close: () => unknown, register?: () => void): ConnectorModule => ({
        name,
        version: "1.0.0",
        tools: [],
        ...(register === undefined ? {} : { register }),
        close: close as () => void,
    });

    test("closes every connector that registered, once, however often stop is called", async () => {
        const closed: string[] = [];
        const runtime = world().runtime({
            connectors: [closing("one", () => closed.push("one")), closing("two", async () => closed.push("two"))],
        });
        const first = runtime.stop();
        assert.equal(runtime.stop(), first);
        await first;
        await runtime.stop();
        assert.deepEqual(closed.sort(), ["one", "two"]);
    });

    test("a close that throws or rejects stops none of the others", async () => {
        const closed: string[] = [];
        const runtime = world().runtime({
            connectors: [
                closing("throws", () => {
                    throw new Error("no");
                }),
                closing("rejects", () => Promise.reject(new Error("no"))),
                closing("fine", () => closed.push("fine")),
            ],
        });
        await runtime.stop();
        assert.deepEqual(closed, ["fine"]);
    });

    test("a close that never ends holds stop only for the grace period", async () => {
        const runtime = world().runtime({
            closeGraceMs: 50,
            connectors: [closing("forever", () => new Promise(() => undefined))],
        });
        const started = Date.now();
        await runtime.stop();
        assert.ok(Date.now() - started < 2000);
    });

    test("a connector whose register failed is not closed", async () => {
        const runtime = world().runtime({ connectors: [] });
        let closed = false;
        const broken = closing(
            "broken",
            () => {
                closed = true;
            },
            () => {
                throw new Error("no");
            },
        );
        assert.throws(() => runtime.registerConnector(broken), /no/);
        await runtime.stop();
        assert.equal(closed, false);
    });
});
