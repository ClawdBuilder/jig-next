// A vendor's MCP server behind the gateway, linked in memory: what is exposed, what it is handed and what comes back.
// No process is started.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { describe, test } from "node:test";
import { parseUpstreamsSection, validateUpstreamsSection } from "@clawdbuilder/jig-gateway";
import { choose, connect, ERAS, ordersConnector, world } from "./support.ts";
import { EMAIL, names, PHONE, SECRET, server, setUp, vendor } from "./vendor.ts";

describe("an upstream", () => {
    test("exposes only the tools the settings name", async () => {
        const made = setUp();
        const remote = vendor();
        const gateway = await made.gateway({ connectClient: remote.connectClient });
        assert.deepEqual(names(gateway), ["jig", "lookup", "update_record"]);
        const { client, call } = await connect(gateway);
        const listed = (await client.listTools()).tools.map((tool) => tool.name);
        assert.deepEqual(listed, ["jig", "lookup", "update_record"]);
        await assert.rejects(call("connect", {}), /not found/);
        const direct = await gateway.call("connect", {}, { canElicit: true });
        assert.equal(direct.kind === "result" && direct.result.errorKind, "not-run");
        assert.equal(remote.calls.length, 0);
    });

    test("gets its secret from the vault, which no result, list, record or note shows", async () => {
        const made = setUp();
        // System folders only: under `npm run` this process's own PATH holds folders of the project, which are left out.
        made.env.PATH = "/usr/bin:/bin";
        const remote = vendor();
        const gateway = await made.gateway({ connectClient: remote.connectClient });
        const [launch] = remote.launches;
        assert.equal(launch?.env.ORDERS_API_TOKEN, SECRET);
        assert.equal(launch?.env.PATH, "/usr/bin:/bin");
        assert.equal(launch?.env.UNRELATED, undefined, "only the safe variables are inherited");
        assert.equal(launch?.env.ORDERS_TOKEN, undefined);
        assert.equal(launch?.cwd, made.configDir, "never the agent's folder");
        const { client, call } = await connect(gateway);
        const read = await call("lookup", { id: "ORD-1" });
        assert.match(read.text, /signed with \[redacted/i);
        const everything = JSON.stringify([
            read,
            await client.listTools(),
            made.records(),
            gateway.notes,
            await call("jig", { action: "status" }),
        ]);
        assert.ok(!everything.includes(SECRET), everything);
    });

    test("in production is read and masked, and its writes are denied", async () => {
        const made = setUp({ orders: server("live-eu") });
        const remote = vendor();
        const gateway = await made.gateway({ connectClient: remote.connectClient });
        const { call, asked } = await connect(gateway, { answer: () => choose("allow") });
        const read = await call("lookup", { id: "ORD-1" });
        assert.equal(read.isError, false);
        assert.match(read.text, /ORD-1/);
        for (const personal of [EMAIL, PHONE, SECRET]) assert.ok(!read.text.includes(personal), read.text);
        const write = await call("update_record", { id: "ORD-1" });
        assert.equal(write.isError, true);
        assert.match(write.text, /production/i);
        assert.equal(asked.length, 0);
        assert.deepEqual(
            remote.calls.map((entry) => entry.tool),
            ["lookup"],
        );
        const [first, second] = made.records();
        assert.deepEqual(
            [first?.tool, first?.plugin, first?.environment, first?.effect, first?.outcome],
            ["lookup", "upstream-orders", "live-eu", "read", "ok"],
        );
        assert.deepEqual([second?.decision, second?.outcome], ["deny", "blocked"]);
        assert.ok(!JSON.stringify(made.records()).includes(EMAIL));
    });

    test("in an environment nobody defined counts as production", async () => {
        const made = setUp({ orders: server("somewhere") });
        const remote = vendor();
        const gateway = await made.gateway({ connectClient: remote.connectClient });
        const { call } = await connect(gateway, { answer: () => choose("allow") });
        assert.equal((await call("update_record", { id: "ORD-1" })).isError, true);
        assert.equal(remote.calls.length, 0);
    });

    for (const era of ERAS) {
        test(`in staging writes only after the person approves the preview (client on ${era})`, async () => {
            const made = setUp();
            const remote = vendor();
            const gateway = await made.gateway({ connectClient: remote.connectClient });
            let before = -1;
            const { call, asked } = await connect(gateway, {
                era,
                answer: () => {
                    before = remote.calls.length;
                    return choose("allow");
                },
            });
            const result = await call("update_record", { id: "ORD-1" });
            assert.equal(result.isError, false, result.text);
            assert.equal(before, 0);
            assert.match(asked[0]?.message ?? "", /update_record in staging\n\n\{\n {2}"id": "ORD-1"\n\}/);
            assert.deepEqual(remote.calls, [{ tool: "update_record", args: { id: "ORD-1" } }]);
            assert.equal(made.records()[0]?.answer, "allow");
        });
    }

    test("refuses arguments that are not the previewed ones, by the preview's fingerprint", async () => {
        const made = setUp();
        const remote = vendor();
        const gateway = await made.gateway({ connectClient: remote.connectClient });
        const tool = gateway.runtime.tools.get("update_record");
        const preview = await tool?.preview?.({ id: "ORD-1" }, new AbortController().signal);
        assert.match(preview?.fingerprint ?? "", /^[0-9a-f]{64}$/);
        const run = async (id: string) =>
            tool?.execute(
                { id },
                {
                    callId: "c",
                    cwd: made.cwd,
                    signal: new AbortController().signal,
                    seen: preview,
                    jig: gateway.runtime.api,
                },
            );
        await assert.rejects(run("ORD-2"), { name: "RefusedError" });
        assert.equal(remote.calls.length, 0);
        assert.equal((await run("ORD-1"))?.isError, false);
    });

    test("prefixes a name that is taken, keeps a chosen prefix, and never takes a name Jig knows itself", async () => {
        const made = setUp({
            first: server("staging"),
            second: server("staging"),
            third: server("staging", { prefix: "live_", environment: "live-eu" }),
        });
        const remote = vendor();
        const gateway = await made.gateway({ connectClient: remote.connectClient });
        assert.deepEqual(names(gateway), [
            "jig",
            "lookup",
            "update_record",
            "second_lookup",
            "second_update_record",
            "live_lookup",
            "live_update_record",
        ]);

        const shell = setUp({ vendor: server("staging", { readTools: ["bash"], writeTools: [] }) });
        const other = vendor();
        other.descriptions = { bash: "Runs a command." };
        assert.deepEqual(names(await shell.gateway({ connectClient: other.connectClient })), ["jig", "vendor_bash"]);
    });

    test("that does not start leaves the rest working, with a note that holds no secret", async () => {
        const made = setUp({
            broken: server("staging"),
            absent: server("staging", { readTools: ["nothing"], writeTools: [] }),
        });
        const remote = vendor();
        const gateway = await made.gateway({
            connectors: [ordersConnector()],
            connectClient: async (launch) => {
                if (launch.name === "broken") throw new Error(`cannot start with ${launch.env.ORDERS_API_TOKEN}`);
                return remote.connectClient(launch);
            },
        });
        assert.deepEqual(names(gateway), ["jig", "orders"]);
        const notes = gateway.notes.join("\n");
        assert.match(notes, /upstream broken: cannot start with/);
        assert.match(notes, /upstream absent: it offers none of the tools/);
        assert.ok(!notes.includes(SECRET), notes);
        assert.equal(remote.closed, 1, "a server that is not exposed is closed");
    });

    test("whose secret cannot be resolved is not started", async () => {
        const made = setUp();
        delete made.env.UPSTREAM_TOKEN;
        const remote = vendor();
        const gateway = await made.gateway({ connectClient: remote.connectClient });
        assert.deepEqual(names(gateway), ["jig"]);
        assert.equal(remote.launches.length, 0);
        assert.match(gateway.notes.join(), /UPSTREAM_TOKEN is not set/);
    });

    test("with a schema the MCP server cannot compile loses that tool, not the gateway", async () => {
        const made = setUp({ orders: server("staging") });
        const gateway = await made.gateway({
            connectClient: async () => ({
                listTools: async () => ({
                    tools: [
                        {
                            name: "lookup",
                            inputSchema: {
                                type: "object" as const,
                                $schema: "http://json-schema.org/draft-07/schema#",
                            },
                        },
                        {
                            name: "update_record",
                            inputSchema: { type: "object" as const, properties: { a: { $ref: "#/definitions/nope" } } },
                        },
                    ],
                }),
                callTool: async () => ({ content: [] }),
                close: async () => {},
            }),
        });
        assert.deepEqual(names(gateway), ["jig", "lookup"]);
        assert.match(gateway.notes.join(), /the tool update_record is not listed/);
        const { client } = await connect(gateway);
        assert.equal((await client.listTools()).tools.length, 2);
        const hidden = await gateway.call("update_record", {}, { canElicit: true });
        assert.equal(hidden.kind === "result" && hidden.result.errorKind, "not-run");
    });

    test("is closed when the gateway stops, once", async () => {
        const made = setUp({ first: server("staging"), second: server("staging") });
        const remote = vendor();
        const gateway = await made.gateway({ connectClient: remote.connectClient });
        await gateway.stop();
        await gateway.stop();
        assert.equal(remote.closed, 2);
    });
});

describe("the upstreams section", () => {
    test("refuses a value in place of a secret reference without quoting it, and a misspelt key", () => {
        const problems = validateUpstreamsSection({
            orders: { ...server("staging"), secretEnv: { TOKEN: SECRET }, readTool: ["lookup"] },
            "bad name": {},
            both: { command: "x", environment: "staging", readTools: ["a"], writeTools: ["a"] },
            bare: { env: { A: "1" }, secretEnv: { A: "env:B" }, pin: "never" },
        });
        const all = problems.join("\n");
        for (const part of [
            /secretEnv\.TOKEN: must be a secret reference/,
            /unknown key/,
            /a name must start/,
            /both readTools and writeTools/,
            /bare\.command: is required/,
            /bare\.environment: is required/,
            /both env and secretEnv/,
            /bare\.pin/,
        ]) {
            assert.match(all, part);
        }
        assert.ok(!all.includes(SECRET), all);
        assert.throws(() => parseUpstreamsSection({ x: {} }), TypeError);
        assert.deepEqual(parseUpstreamsSection(undefined), {});
    });

    test("comes from a company file too, with your entries laid over it, and a bad one starts nothing", async () => {
        const made = world({ extends: "./team.json", upstreams: { orders: { writeTools: [] } } });
        writeFileSync(
            `${made.configDir}/team.json`,
            JSON.stringify({ extends: "./company.json", upstreams: { orders: server("staging") } }),
        );
        made.env.UPSTREAM_TOKEN = SECRET;
        const remote = vendor();
        const gateway = await made.gateway({ connectClient: remote.connectClient });
        assert.deepEqual(names(gateway), ["jig", "lookup"]);

        const bad = setUp({ orders: { ...server("staging"), secretEnv: { ORDERS_API_TOKEN: SECRET } } });
        const none = await bad.gateway({ connectClient: remote.connectClient });
        assert.deepEqual(names(none), ["jig"]);
        assert.match(none.notes.join(), /upstreams is left out: upstreams\.orders\.secretEnv/);
        assert.ok(!none.notes.join().includes(SECRET));
        const status = await none.call("jig", { action: "status" }, { canElicit: false });
        const text = status.kind === "result" ? status.result.text : "";
        assert.match(text, /upstreams has a problem: upstreams\.orders\.secretEnv/);
        assert.ok(!text.includes(SECRET));
    });
});
