// The connector in the gateway, over a real MCP server and client: the tool list, the sources, a search, and masking of a
// production result all the way to the client. Only `fetch` is made up.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import { createLogsConnector } from "@clawdbuilder/jig-logs";
import { connect, ERAS, status, world } from "../../../packages/gateway/test/support.ts";
import { ELASTIC, hits, PASSWORD, WINDOW } from "./support.ts";

const PERSONAL = ["jane.doe@example.com", "+14155550123", "203.0.113.9"] as const;
const LINE = `order ord-0777 by ${PERSONAL[0]} phone ${PERSONAL[1]} from ${PERSONAL[2]}`;

async function start(t: TestContext, messages: readonly string[] = [LINE], now?: () => Date) {
    const sent: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string) => {
        sent.push(url);
        return new Response(hits(messages).body, { headers: { "content-type": "application/json" } });
    });
    const made = world({ extends: "./company.json", logs: ELASTIC });
    made.env.LOG_PASSWORD = PASSWORD;
    const gateway = await made.gateway({ connectors: [createLogsConnector()], now });
    return { made, gateway, sent };
}

const search = (environment: string) => ({ action: "search", phrase: "order", environment, ...WINDOW });

describe("logs in the gateway", () => {
    test("is listed beside jig, with its actions and no dir, and leaves the status healthy", async (t) => {
        const { gateway } = await start(t);
        const { client } = await connect(gateway);
        const { tools } = await client.listTools();
        assert.deepEqual(
            tools.map((tool) => tool.name),
            ["jig", "logs"],
        );
        const properties = tools[1]?.inputSchema.properties as Record<string, { enum?: string[] }>;
        assert.deepEqual(properties.action?.enum, ["search", "sources"]);
        assert.equal(properties.dir, undefined);
        assert.deepEqual(gateway.notes, []);
        const text = await status(gateway);
        assert.match(text, /Tools: jig, logs\n/);
        assert.match(text, /Configuration problems:\n- none/);
        assert.match(text, /Startup and upstream notes:\n- none/);
    });

    for (const era of ERAS) {
        test(`lists the sources and searches without a question, masking production (${era})`, async (t) => {
            const { made, gateway, sent } = await start(t);
            const { client, call, asked } = await connect(gateway, { era });

            const sources = await call("logs", { action: "sources" });
            assert.equal(sources.isError, false, sources.text);
            assert.match(sources.text, /^2 log sources: Elasticsearch or OpenSearch/);
            assert.equal(sent.length, 0);

            const production = await client.callTool({ name: "logs", arguments: search("production") });
            assert.notEqual(production.isError, true, JSON.stringify(production));
            // The whole reply, whatever part of it a client shows the model.
            const whole = JSON.stringify(production);
            for (const value of PERSONAL) assert.ok(!whole.includes(value), `${value}: ${whole}`);
            assert.match(whole, /email#[0-9a-f]+/);
            assert.match(whole, /ord-0777/);
            assert.deepEqual(sent, ["https://logs.example.com:9200/prod-logs-*/_search"]);

            const staging = await call("logs", search("staging"));
            assert.ok(staging.text.includes(PERSONAL[0]), staging.text);
            assert.equal(asked.length, 0);

            const records = made.records();
            assert.ok(!JSON.stringify(records).includes(PERSONAL[0]));
            assert.ok(!JSON.stringify(records).includes(PASSWORD));
        });
    }

    test("spots an email mismatch on a receipt retry without exposing either address", async (t) => {
        const other = ["alternate", "example.com"].join("@");
        const events = [
            `req-42 checkout ${PERSONAL[0]} from ${PERSONAL[2]}`,
            `req-42 timeout ${PERSONAL[0].toUpperCase()} from ${PERSONAL[2]}`,
            `req-42 retry ${other} from ${PERSONAL[2]}`,
        ];
        const { made, gateway, sent } = await start(t, events, () => new Date(WINDOW.from));
        // Only this disposable test uses a fixed key, so the guide's example is reproducible.
        const dir = join(made.stateDir, "mask");
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeFileSync(join(dir, `${WINDOW.from.slice(0, 10)}.key`), Buffer.alloc(32), { mode: 0o600 });
        const { client } = await connect(gateway);
        const result = await client.callTool({
            name: "logs",
            arguments: { ...search("production"), phrase: "req-42" },
        });
        assert.notEqual(result.isError, true);
        assert.deepEqual(sent, ["https://logs.example.com:9200/prod-logs-*/_search"]);
        const records = made.records();
        assert.equal(records.length, 1);
        assert.partialDeepStrictEqual(records[0], { tool: "logs", action: "search", environment: "production" });
        const audit = JSON.stringify(records);
        const reply = JSON.stringify(result);
        for (const value of [PERSONAL[0], PERSONAL[0].toUpperCase(), other, PERSONAL[2], PASSWORD]) {
            assert.ok(!reply.includes(value));
            assert.ok(!audit.includes(value));
        }
        assert.doesNotMatch(audit, /req-42|email#|ip#/);

        // Keep the trace in the guide reproducible. Case alone preserves the label, the retry changes it.
        const block = result.content[0];
        assert.ok(block?.type === "text");
        const lines = block.text.split("\n").slice(1);
        assert.deepEqual(lines, [
            "2026-03-10T09:00:00Z req-42 checkout email#682eca from ip#a64cf4",
            "2026-03-10T09:00:01Z req-42 timeout email#682eca from ip#a64cf4",
            "2026-03-10T09:00:02Z req-42 retry email#33c621 from ip#a64cf4",
        ]);
        for (const line of lines) t.diagnostic(line);
    });

    test("refuses a source that is not configured, and sends nothing", async (t) => {
        const { gateway, sent } = await start(t);
        const { call } = await connect(gateway);
        const result = await call("logs", search("uat"));
        assert.equal(result.isError, true);
        assert.match(result.text, /unknown environment "uat"; use one of staging, production/);
        assert.equal(sent.length, 0);
    });

    test("says when the logs section is wrong", async (t) => {
        t.mock.method(globalThis, "fetch", async () => assert.fail("nothing is sent"));
        const gateway = await world({ logs: { backend: {} } }).gateway({ connectors: [createLogsConnector()] });
        assert.match(await status(gateway), /logs has a problem: logs\.backend/);
    });
});
