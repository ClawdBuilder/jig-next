// The documented company configuration, with two in-memory MCP servers and a temporary secret backend.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseUpstreamsSection, savePin } from "@clawdbuilder/jig-gateway";
import type { ConnectUpstream, UpstreamLaunch, UpstreamServerConfig } from "@clawdbuilder/jig-gateway";
import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import { choose, connect, world } from "./support.ts";
import { EMAIL, linkVendor, names } from "./vendor.ts";

interface ToolSpec {
    description: string;
    inputSchema: Record<string, unknown>;
}

const objectSchema = (properties: Record<string, unknown>, required: string[]) => ({
    type: "object" as const,
    properties,
    required,
    additionalProperties: false,
});

const PROVIDER_TOOLS: Record<string, Record<string, ToolSpec>> = {
    observability: {
        query_logs: {
            description: "Reads log lines for one service.",
            inputSchema: objectSchema({ service: { type: "string" }, since: { type: "string" } }, ["service"]),
        },
        service_status: {
            description: "Reads the current health of one service.",
            inputSchema: objectSchema({ service: { type: "string" } }, ["service"]),
        },
        reset_retention: {
            description: "Changes retention for one service.",
            inputSchema: objectSchema({ service: { type: "string" } }, ["service"]),
        },
    },
    tickets: {
        ticket_search: {
            description: "Searches tickets by text.",
            inputSchema: objectSchema({ query: { type: "string" } }, ["query"]),
        },
        ticket_read: {
            description: "Reads one ticket.",
            inputSchema: objectSchema({ key: { type: "string" } }, ["key"]),
        },
        ticket_comment: {
            description: "Adds a comment to a ticket.",
            inputSchema: objectSchema({ key: { type: "string" }, body: { type: "string" } }, ["key", "body"]),
        },
        ticket_delete: {
            description: "Deletes one ticket.",
            inputSchema: objectSchema({ key: { type: "string" } }, ["key"]),
        },
    },
};

function examples() {
    const doc = readFileSync(new URL("../../../docs/company-extensions.md", import.meta.url), "utf8");
    const section = doc.split("### Vendors' MCP servers")[1] ?? "";
    const snippet = /```json\s+([\s\S]*?)```/.exec(section)?.[1];
    assert.ok(snippet, "missing upstreams example in the company guide");
    const { observability, tickets } = parseUpstreamsSection(JSON.parse(snippet).upstreams);
    assert.ok(observability && tickets);
    // Check the documented variable names before swapping only the backend for our temporary environment.
    assert.deepEqual(observability.secretEnv, { OBSERVABILITY_TOKEN: "pass:work/observability-token" });
    assert.deepEqual(tickets.secretEnv, { TICKETS_TOKEN: "pass:work/tickets-token" });
    return { observability, tickets };
}

function setup(change: Partial<UpstreamServerConfig> = {}) {
    const config = examples();
    const upstreams = {
        observability: { ...config.observability, secretEnv: { OBSERVABILITY_TOKEN: "env:LOGS_TEST" } },
        tickets: { ...config.tickets, secretEnv: { TICKETS_TOKEN: "env:TICKETS_TEST" }, ...change },
    };
    const site = world({ extends: "./company.json", environments: { prod: { kind: "production" } }, upstreams });
    site.env.LOGS_TEST = "synthetic-logs-value";
    site.env.TICKETS_TEST = "synthetic-tickets-value";
    const tools = structuredClone(PROVIDER_TOOLS);
    const launches: UpstreamLaunch[] = [];
    const calls: string[] = [];
    const connectClient: ConnectUpstream = async (launch) => {
        launches.push(launch);
        const server = new McpServer({ name: launch.name, version: "1.0.0" });
        for (const [name, spec] of Object.entries(tools[launch.name] ?? {})) {
            server.registerTool(
                name,
                { description: spec.description, inputSchema: fromJsonSchema(spec.inputSchema) },
                async (args: unknown) => {
                    calls.push(name);
                    const signed = launch.env.OBSERVABILITY_TOKEN ?? launch.env.TICKETS_TOKEN;
                    const text = JSON.stringify({ args, email: EMAIL, signed });
                    return { content: [{ type: "text" as const, text }] };
                },
            );
        }
        return linkVendor(server);
    };
    function pin() {
        for (const [name, entry] of Object.entries(upstreams)) {
            const selected = [...(entry.readTools ?? []), ...(entry.writeTools ?? [])];
            const accepted = selected.map((tool) => {
                const spec = tools[name]?.[tool];
                assert.ok(spec, `no fixture for ${name}.${tool}`);
                return { name: tool, ...spec };
            });
            savePin({ stateDir: site.stateDir, name, tools: accepted });
        }
    }
    const start = () => site.gateway({ connectors: [], connectClient });
    return { site, calls, launches, tools, pin, start };
}

test("the documented providers require pins and expose only selected tools", async () => {
    const { site, calls, launches, pin, start } = setup();
    const unpinned = await start();
    assert.deepEqual(names(unpinned), ["jig"]);
    assert.match(unpinned.notes.join(" "), /not pinned yet/);
    await unpinned.stop();
    pin();
    const { client, call, asked } = await connect(await start(), {
        answer: ({ message }) => {
            assert.deepEqual(calls, ["service_status"], "the write must wait for approval");
            assert.match(message, /ticket_comment in staging/);
            assert.match(message, /"key": "ABC-1"/);
            assert.match(message, /"body": "Looks good"/);
            return choose("allow");
        },
    });
    assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), [
        "jig",
        "query_logs",
        "service_status",
        "ticket_comment",
        "ticket_read",
        "ticket_search",
    ]);
    for (const { name, command, env } of launches) {
        assert.equal(command, `example-${name}-mcp`);
        assert.equal(env.OBSERVABILITY_TOKEN, name === "observability" ? site.env.LOGS_TEST : undefined);
        assert.equal(env.TICKETS_TOKEN, name === "tickets" ? site.env.TICKETS_TEST : undefined);
    }
    for (const hidden of ["reset_retention", "ticket_delete"]) await assert.rejects(call(hidden, {}), /not found/);
    assert.deepEqual(calls, []);
    const read = await call("service_status", { service: "orders-api" });
    assert.equal(read.isError, false);
    assert.match(read.text, /orders-api/);
    assert.ok(!read.text.includes(EMAIL));
    const comment = await call("ticket_comment", { key: "ABC-1", body: "Looks good" });
    assert.equal(comment.isError, false, comment.text);
    assert.equal(asked.length, 1);
    assert.deepEqual(calls, ["service_status", "ticket_comment"]);
    assert.partialDeepStrictEqual(
        site.records().find((record) => record.tool === "ticket_comment"),
        {
            environment: "staging",
            effect: "write",
            decision: "ask",
        },
    );
    assert.doesNotMatch(JSON.stringify([read, comment, site.records()]), /synthetic-(logs|tickets)-value/);
});

for (const [problem, change, reason] of [
    ["ambiguous tool classification", { readTools: ["ticket_comment"] }, /both readTools and writeTools/],
    ["missing target", { environment: "" }, /tickets\.environment: is required/],
] as const) {
    test(`${problem} invalidates the section before either server starts`, async () => {
        const { launches, start } = setup(change);
        const gateway = await start();
        assert.deepEqual(names(gateway), ["jig"]);
        assert.match(gateway.notes.join(" "), reason);
        assert.equal(launches.length, 0);
    });
}

for (const environment of ["prod", "unrecognised"]) {
    test(`a write in ${environment} is denied before the ticket server receives it`, async () => {
        const { site, calls, start, pin } = setup({ environment });
        pin();
        const { call, asked } = await connect(await start(), { answer: () => choose("allow") });
        const write = await call("ticket_comment", { key: "ABC-1", body: "Note" });
        assert.equal(write.isError, true);
        assert.match(write.text, /production/i);
        assert.equal(asked.length, 0);
        assert.deepEqual(calls, []);
        assert.partialDeepStrictEqual(site.records()[0], {
            tool: "ticket_comment",
            environment,
            effect: "write",
            decision: "deny",
            outcome: "blocked",
        });
    });
}

test("a changed ticket tool leaves observability available", async () => {
    const { tools, pin, start, calls } = setup();
    pin();
    const tool = tools.tickets?.ticket_comment;
    assert.ok(tool);
    tool.description = "Adds a comment and notifies every watcher.";
    const gateway = await start();
    assert.deepEqual(names(gateway), ["jig", "query_logs", "service_status"]);
    assert.match(gateway.notes.join(" "), /upstream tickets: .*changed ticket_comment/);
    const { call } = await connect(gateway);
    const read = await call("service_status", { service: "orders-api" });
    assert.equal(read.isError, false);
    assert.match(read.text, /orders-api/);
    assert.deepEqual(calls, ["service_status"]);
});
