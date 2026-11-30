// The connector in the gateway, over a real MCP server and client: the tool list, a read, a write approved and declined
// through the client's form, and the rendered page behind "Look in browser". Only `fetch` is made up.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import { createJiraConnector, JIRA_ACTIONS } from "@clawdbuilder/jig-jira";
import { choose, connect, ERAS, readPage, status, world } from "../../../packages/gateway/test/support.ts";
import type { World } from "../../../packages/gateway/test/support.ts";
import type { GatewayOptions } from "@clawdbuilder/jig-gateway";
import { DATA_CENTER, fakeJira, TOKEN } from "./support.ts";

async function start(t: TestContext, options: Partial<GatewayOptions> = {}) {
    const jira = fakeJira();
    const authorizations = new Set<string | null>();
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
        authorizations.add(new Headers(init.headers).get("authorization"));
        const sent = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
        const answer = jira.answer(init.method ?? "GET", new URL(url), sent);
        const body = answer.body === undefined ? null : JSON.stringify(answer.body);
        return new Response(answer.status === 204 ? null : body, { status: answer.status });
    });
    const made: World = world({ extends: "./company.json", jira: DATA_CENTER });
    made.env.JIRA_TOKEN = TOKEN;
    const gateway = await made.gateway({ connectors: [createJiraConnector()], ...options });
    return { made, gateway, jira, authorizations };
}

const comment = { action: "comment", key: "PROJ-1", text: "h3. Result\nOrder 123 is *done*." };

describe("jira in the gateway", () => {
    test("is listed beside jig, with its actions and no dir, and leaves the status healthy", async (t) => {
        const { gateway } = await start(t);
        const { client } = await connect(gateway);
        const { tools } = await client.listTools();
        assert.deepEqual(
            tools.map((tool) => tool.name),
            ["jig", "jira"],
        );
        const properties = tools[1]?.inputSchema.properties as Record<string, { enum?: string[] }>;
        assert.deepEqual(properties.action?.enum, [...JIRA_ACTIONS]);
        assert.equal(properties.dir, undefined);
        assert.deepEqual(gateway.notes, []);
        const text = await status(gateway);
        assert.match(text, /Tools: jig, jira\n/);
        assert.match(text, /Configuration problems:\n- none/);
        assert.match(text, /Startup and upstream notes:\n- none/);
    });

    for (const era of ERAS) {
        test(`reads without a question, and comments only on the form's yes (${era})`, async (t) => {
            const { made, gateway, jira, authorizations } = await start(t);
            let answer = "decline";
            const { call, asked } = await connect(gateway, { era, answer: () => choose(answer) });

            const read = await call("jira", { action: "get", key: "PROJ-1" });
            assert.equal(read.isError, false, read.text);
            assert.match(read.text, /Totals are rounded twice/);
            assert.equal(asked.length, 0);

            const declined = await call("jira", comment);
            assert.equal(declined.isError, true);
            assert.match(declined.text, /declined/);
            assert.equal(asked.length, 1);
            assert.match(asked[0]?.message ?? "", /jira · comment · external · write\nAdd a comment to PROJ-1/);
            assert.match(asked[0]?.message ?? "", /Order 123 is \*done\*/);
            assert.ok(asked[0]?.choices.includes("look"));
            assert.deepEqual(jira.writes, []);

            answer = "allow";
            const done = await call("jira", comment);
            assert.equal(done.isError, false, done.text);
            assert.match(done.text, /^Added comment 21 to PROJ-1\./);
            assert.deepEqual(jira.writes, ["POST /issue/PROJ-1/comment"]);
            assert.deepEqual([...authorizations], [`Bearer ${TOKEN}`]);
            const records = made.records();
            assert.deepEqual(
                records.map((record) => [record.action, record.outcome]),
                [
                    ["get", "ok"],
                    ["comment", "blocked"],
                    ["comment", "ok"],
                ],
            );
            assert.partialDeepStrictEqual(records[2]?.facts, { issue: "PROJ-1" });
            assert.ok(!JSON.stringify([records, read, declined, done, asked]).includes(TOKEN));
        });

        test(`"Look in browser" shows the rendered page, which only its own buttons answer (${era})`, async (t) => {
            const pages: string[] = [];
            const refused: number[] = [];
            const { made, gateway, jira } = await start(t, {
                async openBrowser(url) {
                    const page = await readPage(url);
                    pages.push(page.html);
                    refused.push((await page.click("allow", "https://elsewhere.example.com")).status);
                    refused.push((await page.click("allow", undefined, "not-the-token")).status);
                    await page.click("allow");
                    return true;
                },
            });
            const { call } = await connect(gateway, { era, answer: () => choose("look") });
            const done = await call("jira", comment);
            assert.equal(done.isError, false, done.text);
            const [html = ""] = pages;
            assert.match(html, /<div class="jira-preview">/);
            assert.match(html, /<h3>Result<\/h3>/);
            assert.match(html, /<strong>done<\/strong>/);
            assert.match(html, /name="csrf" value="[^"]+"/);
            assert.match(html, /form-action 'self'/);
            assert.deepEqual(refused, [403, 403]);
            assert.deepEqual(jira.writes, ["POST /issue/PROJ-1/comment"]);
            assert.equal(made.records()[0]?.approval, "review");
        });
    }

    test("a no on the page sends nothing", async (t) => {
        const { gateway, jira } = await start(t, {
            async openBrowser(url) {
                await (await readPage(url)).click("decline");
                return true;
            },
        });
        const { call } = await connect(gateway, { answer: () => choose("look") });
        const result = await call("jira", comment);
        assert.equal(result.isError, true);
        assert.deepEqual(jira.writes, []);
    });

    test("refuses what changed while the form was open", async (t) => {
        const { gateway, jira } = await start(t);
        const { call } = await connect(gateway, {
            answer: () => {
                const [first] = jira.comments;
                if (first !== undefined) first.body = "Someone else's words.";
                return choose("allow");
            },
        });
        const input = { action: "edit_comment", key: "PROJ-1", commentId: "10", text: "Mine." };
        const result = await call("jira", input);
        assert.equal(result.isError, true);
        assert.match(result.text, /changed since the preview/);
        assert.deepEqual(jira.writes, []);
    });

    test("says when the jira section is wrong", async (t) => {
        t.mock.method(globalThis, "fetch", async () => assert.fail("nothing is sent"));
        const gateway = await world({ jira: { site: "nope" } }).gateway({ connectors: [createJiraConnector()] });
        assert.match(await status(gateway), /jira has a problem: jira\.site/);
    });
});
