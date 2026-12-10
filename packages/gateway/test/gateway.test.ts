// The gateway itself: its status tool, folders, hidden actions, a broken jig.json, the order of calls, the questions that
// wait, and that it publishes nothing.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { DIR_DESCRIPTION, describeTool, mcpInputSchema, STATUS_OUTCOMES } from "@clawdbuilder/jig-gateway";
import type { CallOrigin, ConnectUpstream, Gateway } from "@clawdbuilder/jig-gateway";
import type { ConnectorModule, EngineTool } from "@clawdbuilder/jig-protocol";
import { choose, connect, newOrders, ordersConnector, run, status, TOKEN, world, write } from "./support.ts";

const origin: CallOrigin = { canElicit: true };

/** The schema of one property of a listed tool. */
function property(gateway: Gateway, tool: string, name: string): { enum?: string[] } | undefined {
    const entry = gateway.entries.find((listed) => listed.name === tool);
    return (entry?.inputSchema.properties as Record<string, { enum?: string[] }> | undefined)?.[name];
}

/** A tool that reads the folder it was called in. */
function folderTool(more: Partial<EngineTool> = {}): ConnectorModule {
    const tool: EngineTool = {
        tool: "where",
        plugin: "where",
        label: "Where",
        description: "Says the folder.",
        input: { type: "object", properties: {}, additionalProperties: false },
        usesFolder: true,
        classify: () => ({ environment: "local", effect: "read" }),
        execute: async (input, call) => ({ text: `${call.cwd} ${JSON.stringify(input)}` }),
        ...more,
    };
    return { name: tool.tool, version: "1.0.0", tools: [tool] };
}

describe("the jig tool", () => {
    test("shows the latest refusals and nothing of their arguments or results", async () => {
        const made = world();
        const gateway = await made.gateway({ connectors: [ordersConnector()] });
        assert.match(await status(gateway), /Recent calls, newest first:\n- none yet/);
        await run(gateway, "orders", { action: "list", env: "staging" });
        await run(gateway, "orders", write("ORD-77", "live-eu"));
        const text = await status(gateway);
        assert.match(text, /^Jig gateway \d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\nTools: jig, orders\n/);
        assert.match(text, /orders · update · live-eu: deny, blocked \(denied\): Blocked by Jig: .*production/i);
        assert.match(text, /orders · list · staging: allow, ok/);
        assert.ok(text.indexOf("update · live-eu") < text.indexOf("list · staging"), "newest first");
        for (const kept of ["ORD-77", "one order", TOKEN]) assert.ok(!text.includes(kept), text);
        assert.match(text, /Configuration problems:\n- none/);
        assert.match(text, /settings file: .*jig\.json/);
        assert.equal(made.records().filter((record) => record.tool === "jig").length, 2);
    });

    test(`keeps the last ${STATUS_OUTCOMES} calls`, async () => {
        const gateway = await world().gateway({ connectors: [ordersConnector()] });
        for (let i = 0; i < STATUS_OUTCOMES + 5; i++) await run(gateway, "orders", { action: "list", env: "staging" });
        assert.equal((await status(gateway)).match(/orders · list/g)?.length, STATUS_OUTCOMES);
    });

    test("has one action, and changes nothing", async () => {
        const gateway = await world().gateway();
        const refused = await run(gateway, "jig", { action: "allow" });
        assert.equal(refused.errorKind, "invalid");
        assert.deepEqual(property(gateway, "jig", "action")?.enum, ["status"]);
    });
});

describe("a tool that works on a folder", () => {
    test("takes dir as the call's folder, and not as an argument", async () => {
        const made = world();
        const gateway = await made.gateway({ connectors: [folderTool()] });
        assert.deepEqual(property(gateway, "where", "dir"), {
            type: "string",
            description: DIR_DESCRIPTION,
        });
        const repo = path.join(made.root, "repo");
        mkdirSync(repo);
        assert.equal((await run(gateway, "where", { dir: repo })).text, `${repo} {}`);
        assert.equal((await run(gateway, "where", {})).text, `${made.cwd} {}`);
    });

    test("refuses a dir that is not the absolute path of a folder", async () => {
        const made = world();
        const gateway = await made.gateway({ connectors: [folderTool()] });
        const aFile = path.join(made.configDir, "jig.json");
        for (const dir of ["work", ".", path.join(made.root, "missing"), aFile, 7, "", `${made.cwd}\n`]) {
            const result = await run(gateway, "where", { dir });
            assert.equal(result.errorKind, "invalid", String(dir));
            assert.match(result.text, /dir must be the absolute path/);
        }
    });

    test("binds the folder to the approval: a yes for one is none for another", async () => {
        const made = world();
        const writes = folderTool({ classify: () => ({ environment: "staging", effect: "write" }) });
        const gateway = await made.gateway({ connectors: [writes] });
        const asked = await gateway.call("where", { dir: made.cwd }, origin);
        const requestState = asked.kind === "input-required" ? String(asked.spec.requestState) : assert.fail();
        const inputResponses = { approve: choose("allow") };
        const moved = await run(gateway, "where", { dir: made.configDir }, { ...origin, requestState, inputResponses });
        assert.equal(moved.errorKind, "denied");
    });

    test("with a dir parameter of its own is not listed, and cannot be called", async () => {
        const clash = folderTool({ input: { type: "object", properties: { dir: { type: "string" } } } });
        const gateway = await world().gateway({ connectors: [clash] });
        assert.deepEqual(
            gateway.entries.map((entry) => entry.name),
            ["jig"],
        );
        assert.match(gateway.notes.join(), /has a "dir" parameter of its own/);
        assert.equal((await run(gateway, "where", {})).errorKind, "not-run");
    });

    test("without usesFolder keeps its own dir", async () => {
        const own = folderTool({
            usesFolder: false,
            input: { type: "object", properties: { dir: { type: "string" } } },
        });
        const made = world();
        const gateway = await made.gateway({ connectors: [own] });
        assert.equal((await run(gateway, "where", { dir: "mine" })).text, `${made.cwd} {"dir":"mine"}`);
    });
});

describe("actions that are not offered", () => {
    test("leave the list and the description, and are refused when called anyway", async () => {
        const orders = newOrders();
        const connector = ordersConnector(orders);
        (connector.tools[0] as EngineTool).description =
            "Reads and changes orders.\n- list: reads orders\n- purge: removes orders\n`purge` — gone for good\npurged orders stay listed";
        const made = world();
        const gateway = await made.gateway({ connectors: [connector], notOffered: { orders: ["purge"] } });
        const entry = gateway.entries.find((listed) => listed.name === "orders");
        assert.deepEqual(property(gateway, "orders", "action")?.enum, ["list", "update"]);
        assert.equal(entry?.description, "Reads and changes orders.\n- list: reads orders\npurged orders stay listed");
        const refused = await run(gateway, "orders", { action: "purge", env: "staging", id: "ORD-1" });
        assert.equal(refused.errorKind, "denied");
        assert.match(refused.text, /not offered by this gateway/);
        assert.equal(orders.ran.length, 0);
        assert.equal(made.records()[0]?.outcome, "blocked");
    });

    test("do not change the tool's own schema", () => {
        const tool = ordersConnector().tools[0] as EngineTool;
        const before = JSON.stringify(tool.input);
        const listed = describeTool(tool, "orders", ["purge", "update"]);
        assert.equal(JSON.stringify(tool.input), before);
        assert.deepEqual((listed.inputSchema.properties as { action: { enum: string[] } }).action.enum, ["list"]);
        assert.throws(() => mcpInputSchema("orders", tool.input, { notOffered: ["list", "update", "purge"] }), /none/);
        assert.throws(() => mcpInputSchema("x", { type: "string" }), /object/);
        assert.deepEqual(mcpInputSchema("x", {}), { type: "object" });
    });
});

describe("a broken jig.json", () => {
    test("lets only reads go on, asks nobody, pins nothing new, and says what to do", async () => {
        const made = world({ extends: "./company.json", rules: [{ tool: "orders", decision: "perhaps" }] });
        const orders = newOrders();
        const gateway = await made.gateway({ connectors: [ordersConnector(orders)] });
        const { call, asked } = await connect(gateway, { answer: () => choose("allow") });
        assert.equal((await call("orders", { action: "list", env: "staging" })).isError, false);
        const refused = await call("orders", write());
        assert.match(refused.text, /configuration has a problem/);
        assert.equal(asked.length, 0);
        assert.equal(orders.ran.length, 1);
        const text = await status(gateway);
        assert.match(text, /rules\[0\]\.decision/);
        assert.match(text, /Run `jig doctor`/);
    });

    test("that is not JSON starts no upstream and no connector, and the status still works", async () => {
        const gateway = await world("{ not json").gateway({
            connectClient: (async () => assert.fail("nothing to connect to")) as ConnectUpstream,
        });
        assert.deepEqual(
            gateway.entries.map((entry) => entry.name),
            ["jig"],
        );
        assert.match(await status(gateway), /is not valid JSON[\s\S]*jig doctor/);
    });

    test("trusts no new upstream pin while it has a problem", async () => {
        const upstreams = { v: { command: "v", environment: "staging", readTools: ["a"], pin: "tofu" } };
        const made = world({ extends: "./company.json", maskFields: 7, upstreams });
        const gateway = await made.gateway({
            connectClient: async () => ({
                listTools: async () => ({ tools: [{ name: "a", inputSchema: { type: "object" as const } }] }),
                callTool: async () => ({ content: [] }),
                close: async () => {},
            }),
        });
        assert.match(gateway.notes.join(), /not pinned yet/);
    });
});

describe("the order of calls", () => {
    test("runs a sequential tool alone and in order, and others together", async () => {
        const log: string[] = [];
        const slow = (tool: string, sequential: boolean): ConnectorModule =>
            folderTool({
                tool,
                plugin: tool,
                usesFolder: false,
                sequential,
                async execute() {
                    log.push(`${tool} in`);
                    await new Promise((resolve) => setTimeout(resolve, 15));
                    log.push(`${tool} out`);
                    return { text: "done" };
                },
            });
        const gateway = await world().gateway({ connectors: [slow("one", false), slow("alone", true)] });
        await Promise.all(["one", "one", "alone", "alone", "one"].map((name) => run(gateway, name, {})));
        assert.deepEqual(log, [
            ...["one in", "one in", "one out", "one out"],
            ...["alone in", "alone out", "alone in", "alone out"],
            ...["one in", "one out"],
        ]);
    });
});

describe("questions that wait", () => {
    test("are held up to a limit, and the one dropped for room is recorded", async () => {
        const made = world();
        const gateway = await made.gateway({ connectors: [ordersConnector()] });
        const states: string[] = [];
        for (let i = 0; i <= 100; i++) {
            const asked = await gateway.call("orders", write(`ORD-${i}`), origin);
            states.push(asked.kind === "input-required" ? String(asked.spec.requestState) : assert.fail());
        }
        assert.deepEqual(
            made.records().map((record) => record.errorKind),
            ["dismissed"],
        );
        const late = { ...origin, requestState: states[0] as string, inputResponses: { approve: choose("allow") } };
        assert.equal((await run(gateway, "orders", write("ORD-0"), late)).errorKind, "expired");
    });

    test("do not hold up stopping behind a call that never ends", async () => {
        let release: () => void = () => {};
        const hung = folderTool({
            tool: "hang",
            usesFolder: false,
            execute: () => new Promise((resolve) => (release = () => resolve({ text: "late" }))),
        });
        const writes = folderTool({
            tool: "change",
            usesFolder: false,
            sequential: true,
            classify: () => ({ environment: "staging", effect: "write" }),
        });
        const made = world();
        const gateway = await made.gateway({ connectors: [hung, writes] });
        const running = run(gateway, "hang", {});
        assert.equal((await gateway.call("change", {}, origin)).kind, "input-required");
        await gateway.stop();
        assert.equal(made.records()[0]?.errorKind, "dismissed");
        release();
        await running;
    });
});

describe("a gateway", () => {
    test("publishes nothing, and two share nothing", async () => {
        const before = Reflect.ownKeys(globalThis).map(String).sort();
        const one = await world().gateway({ connectors: [ordersConnector()] });
        const two = await world().gateway({ connectors: [ordersConnector()] });
        await run(one, "orders", { action: "list", env: "staging" });
        await status(one);
        const added = Reflect.ownKeys(globalThis)
            .map(String)
            .filter((key) => !before.includes(key));
        assert.deepEqual(
            added.filter((key) => /jig/i.test(key)),
            [],
        );
        assert.equal((globalThis as Record<symbol, unknown>)[Symbol.for("jig.core.api/v1")], undefined);
        assert.notEqual(one.runtime, two.runtime);
        assert.match(await status(two), /none yet/);
    });

    test("names the client in the record, unless it was given an agent name", async () => {
        const made = world();
        const gateway = await made.gateway({ connectors: [ordersConnector()], agentName: "build-bot" });
        const { call } = await connect(gateway);
        await call("orders", { action: "list", env: "staging" });
        assert.equal(made.records()[0]?.agent, "build-bot");
    });

    test("tells the model how approvals work, with no other way to answer", async () => {
        const gateway = await world().gateway();
        const { client } = await connect(gateway);
        const instructions = client.getInstructions() ?? "";
        assert.match(instructions, /form from your client/);
        assert.doesNotMatch(instructions, /relay|NOT RUN YET|jig answer/i);
    });

    test("runs nothing after it stopped", async () => {
        const orders = newOrders();
        const gateway = await world().gateway({ connectors: [ordersConnector(orders)] });
        await gateway.stop();
        assert.equal((await run(gateway, "orders", { action: "list", env: "staging" })).errorKind, "not-run");
        assert.equal(orders.ran.length, 0);
    });

    test("omits structuredContent when a tool returns sidecar data so MCP clients keep the text output", async () => {
        const connector = {
            name: "tickets",
            version: "1.0.0",
            tools: [
                {
                    tool: "tickets",
                    plugin: "tickets",
                    label: "Tickets",
                    description: "Reads a ticket.",
                    input: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
                    classify: () => ({ action: "get", environment: "local", effect: "read" as const }),
                    execute: async () => ({ text: "PROJ-1 | Story | Open", data: { action: "get" } }),
                },
            ],
        };
        const gateway = await world().gateway({ connectors: [connector] });
        const { client } = await connect(gateway);
        const result = await client.callTool({ name: "tickets", arguments: { key: "PROJ-1" } });
        assert.deepEqual(result.content, [{ type: "text", text: "PROJ-1 | Story | Open" }]);
        assert.equal(result.structuredContent, undefined);
    });
});
