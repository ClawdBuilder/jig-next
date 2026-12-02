// Approvals from end to end: a real MCP client and the gateway's server, linked in memory, on both eras of the protocol.
// On 2026-07-28 the client gets `input_required` and retries; on 2025 revisions the SDK's shim sends the same form.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { APPROVAL_KEY, createApprovalStates, inputDigest } from "@clawdbuilder/jig-gateway";
import type { CallOrigin, Gateway, GatewayCallResult } from "@clawdbuilder/jig-gateway";
import { choose, connect, ERAS, newOrders, ordersConnector, readPage, TOKEN, world, write } from "./support.ts";
import type { Orders, World } from "./support.ts";

async function setUp(options: Parameters<World["gateway"]>[0] = {}) {
    const made = world();
    const orders: Orders = newOrders();
    const gateway = await made.gateway({ connectors: [ordersConnector(orders)], ...options });
    return { made, orders, gateway };
}

for (const era of ERAS) {
    describe(`a client on ${era}`, () => {
        test("runs a read without asking, and production writes are denied without asking", async () => {
            const { made, orders, gateway } = await setUp();
            const { call, asked } = await connect(gateway, { era, answer: () => choose("allow") });
            const read = await call("orders", { action: "list", env: "staging" });
            assert.deepEqual(read, { text: "one order: ORD-1", isError: false });
            const denied = await call("orders", write("ORD-1", "live-eu"));
            assert.equal(denied.isError, true);
            assert.match(denied.text, /production/i);
            assert.equal(asked.length, 0);
            assert.equal(orders.ran.length, 1);
            const blocked = made.records()[1];
            assert.equal(blocked?.decision, "deny");
            assert.equal(blocked?.outcome, "blocked");
        });

        test("refuses a write fail-closed when the client cannot show a form", async () => {
            const { made, orders, gateway } = await setUp();
            for (const elicitation of [undefined, { url: {} }]) {
                const { call } = await connect(gateway, { era, ...(elicitation ? { elicitation } : {}) });
                const result = await call("orders", write());
                assert.equal(result.isError, true);
                assert.match(result.text, /no screen/);
            }
            assert.equal(orders.ran.length, 0);
            assert.deepEqual(
                made.records().map((record) => record.errorKind),
                ["no-screen", "no-screen"],
            );
        });

        test('asks with a form, and "Go ahead" runs the call with the preview that was shown', async () => {
            const { made, orders, gateway } = await setUp();
            const { call, asked } = await connect(gateway, { era, answer: () => choose("allow") });
            assert.deepEqual(await call("orders", write()), { text: "updated", isError: false });
            assert.equal(asked.length, 1);
            assert.deepEqual(asked[0]?.choices, ["allow", "allow-session", "look"]);
            assert.deepEqual(asked[0]?.titles, ["Go ahead", "Allow for this session", "Look in browser"]);
            assert.equal(asked[0]?.defaultValue, "allow");
            assert.match(asked[0]?.message ?? "", /orders · update · staging · write\nupdate order ORD-1/);
            assert.equal(orders.ran[0]?.seen?.fingerprint, "ORD-1@1");
            const [record, ...rest] = made.records();
            assert.equal(rest.length, 0, "one call, one record");
            assert.equal(record?.decision, "ask");
            assert.equal(record?.approval, "form");
            assert.equal(record?.answer, "allow");
            assert.equal(record?.outcome, "ok");
            assert.equal(record?.enforcedBy, "mcp");
            assert.equal(record?.agent, "test-agent");
            await call("orders", write());
            assert.equal(asked.length, 2, '"Go ahead" is for one call');
        });

        test('remembers "Allow for this session", but not for a call that asks every time', async () => {
            const { orders, gateway } = await setUp();
            const { call, asked } = await connect(gateway, { era, answer: () => choose("allow-session") });
            await call("orders", write("ORD-1"));
            await call("orders", write("ORD-2"));
            assert.equal(asked.length, 1);
            assert.equal(orders.ran.length, 2);

            const purge = await connect(gateway, { era, answer: () => choose("allow") });
            await purge.call("orders", { action: "purge", env: "staging", id: "ORD-1" });
            await purge.call("orders", { action: "purge", env: "staging", id: "ORD-1" });
            assert.equal(purge.asked.length, 2);
            assert.deepEqual(purge.asked[0]?.choices, ["allow", "look"]);
            assert.equal(purge.asked[0]?.defaultValue, "allow");
        });

        test('runs nothing on "Don\'t", a declined form or a closed one', async () => {
            const { made, orders, gateway } = await setUp();
            const answers = [choose("decline"), { action: "decline" as const }, { action: "cancel" as const }];
            const { call } = await connect(gateway, { era, answer: () => answers.shift() ?? choose("allow") });
            for (let i = 0; i < 3; i++) assert.equal((await call("orders", write())).isError, true);
            assert.equal(orders.ran.length, 0);
            const records = made.records();
            assert.deepEqual(
                records.map((record) => [record.outcome, record.errorKind]),
                [
                    ["blocked", "declined"],
                    ["blocked", "declined"],
                    ["blocked", "dismissed"],
                ],
            );
        });

        test("lets the tool refuse when what it previewed changed while the person read", async () => {
            const { orders, gateway } = await setUp();
            const { call } = await connect(gateway, {
                era,
                answer: () => {
                    orders.version = 2;
                    return choose("allow");
                },
            });
            const result = await call("orders", write());
            assert.match(result.text, /changed since the preview/);
        });

        test("asks nobody about input the preview finds invalid, and shows no secret in a question", async () => {
            const { made, gateway } = await setUp();
            const { call, asked } = await connect(gateway, { era, answer: () => choose("decline") });
            // The redactor knows the token once a tool has resolved it.
            await gateway.runtime.api.secrets.resolve("env:ORDERS_TOKEN");
            assert.match((await call("orders", write("bad"))).text, /there is no such order/);
            assert.equal(asked.length, 0);
            assert.equal(made.records()[0]?.errorKind, "invalid");
            assert.ok(!JSON.stringify(made.records()).includes("no such order"), "the record keeps no input detail");
            await call("orders", write());
            assert.ok(asked[0]?.message.includes(TOKEN) === false, String(asked[0]?.message));
            assert.match(asked[0]?.message ?? "", /token in the preview: /);
        });
    });

    describe(`"Look in browser" on ${era}`, () => {
        test("serves the preview, takes one click with this page's origin and token, and runs", async () => {
            const urls: string[] = [];
            let clicked: (statuses: number[]) => void = () => {};
            // The answer counts before the browser has read the reply to its click, so the test waits for the browser.
            const statuses = new Promise<number[]>((resolve) => (clicked = resolve));
            const { made, orders, gateway } = await setUp({
                async openBrowser(url) {
                    urls.push(url);
                    const page = await readPage(url);
                    assert.match(page.html, /update order ORD-1/);
                    assert.equal(orders.ran.length, 0, "nothing runs before the click");
                    clicked([
                        (await page.click("allow", "http://evil.example.com")).status,
                        (await page.click("allow", new URL(url).origin, "wrong")).status,
                        (await page.click("allow")).status,
                    ]);
                    return true;
                },
            });
            const { call } = await connect(gateway, { era, answer: () => choose("look") });
            const result = await call("orders", write());
            assert.deepEqual(result, { text: "updated", isError: false });
            assert.deepEqual(await statuses, [403, 403, 200]);
            assert.match(urls[0] ?? "", /^http:\/\/127\.0\.0\.1:\d+\/p\//);
            assert.equal(orders.ran[0]?.seen?.fingerprint, "ORD-1@1");
            assert.equal(made.records()[0]?.approval, "review");
            assert.equal(made.records()[0]?.answer, "allow");
            const kept = JSON.stringify([made.records(), result]);
            assert.ok(!kept.includes(urls[0] ?? "?"), "the page's address stays out of results and records");
        });

        test('remembers a click on "Allow for this session"', async () => {
            const { gateway } = await setUp({
                async openBrowser(url) {
                    await (await readPage(url)).click("allow-session");
                    return true;
                },
            });
            const { call, asked } = await connect(gateway, { era, answer: () => choose("look") });
            await call("orders", write());
            await call("orders", write());
            assert.equal(asked.length, 1);
        });

        for (const [name, options, kind] of [
            [
                "a click on decline",
                {
                    async openBrowser(url: string) {
                        await (await readPage(url)).click("decline");
                        return true;
                    },
                },
                "declined",
            ],
            ["a page that runs out", { openBrowser: async () => true, lookTtlMs: 30 }, "expired"],
            ["a browser that does not open", { openBrowser: async () => false }, "no-screen"],
            ["an opener that throws", { openBrowser: async () => Promise.reject(new Error("no opener")) }, "no-screen"],
        ] as const) {
            test(`refuses after ${name}`, async () => {
                const { made, orders, gateway } = await setUp(options);
                const { call } = await connect(gateway, { era, answer: () => choose("look") });
                const result = await call("orders", write());
                assert.equal(result.isError, true);
                assert.ok(!result.text.includes("127.0.0.1"), result.text);
                assert.equal(orders.ran.length, 0);
                assert.equal(made.records()[0]?.errorKind, kind);
            });
        }
    });
}

for (const era of ERAS) {
    describe(`"Look in browser" without buttons (lookApproval: false) on ${era}`, () => {
        const status = async (url: string): Promise<number> => (await fetch(url)).status;

        test("opens a view-only page and asks again in the form, without that choice", async () => {
            const urls: string[] = [];
            const seen: Array<{ html: string; click: number }> = [];
            const { made, orders, gateway } = await setUp({
                lookApproval: false,
                async openBrowser(url) {
                    urls.push(url);
                    const page = await readPage(url);
                    seen.push({ html: page.html, click: (await page.click("allow")).status });
                    return true;
                },
            });
            const answers = [choose("look"), choose("allow")];
            const { call, asked } = await connect(gateway, {
                era,
                answer: async (form) => {
                    // The page stays open while the form asks again.
                    if (asked.length === 2) assert.equal(await status(urls[0] ?? ""), 200);
                    assert.ok(form.choices.length > 0);
                    return answers.shift() ?? choose("decline");
                },
            });
            assert.deepEqual(await call("orders", write()), { text: "updated", isError: false });
            assert.equal(asked.length, 2);
            assert.deepEqual(asked[0]?.choices, ["allow", "allow-session", "look"]);
            assert.deepEqual(asked[1]?.choices, ["allow", "allow-session"]);
            assert.deepEqual(asked[1]?.titles, ["Go ahead", "Allow for this session"]);
            assert.match(asked[1]?.message ?? "", /update order ORD-1/);
            assert.match(asked[1]?.message ?? "", /open in your browser, to read only/);
            assert.equal(urls.length, 1);
            assert.match(seen[0]?.html ?? "", /update order ORD-1/);
            assert.doesNotMatch(seen[0]?.html ?? "", /name="csrf"|\/answer\//, "the page has no buttons");
            assert.equal(seen[0]?.click, 404, "the page takes no answer");
            assert.equal(orders.ran.length, 1);
            const [record, ...rest] = made.records();
            assert.equal(rest.length, 0, "one call, one record");
            assert.equal(record?.approval, "form");
            assert.equal(record?.answer, "allow");
            assert.equal(await status(urls[0] ?? ""), 404, "the page is closed once the call is settled");
        });

        test("asks again with a note when no browser opens, and runs nothing on Don't", async () => {
            const { made, orders, gateway } = await setUp({ lookApproval: false, openBrowser: async () => false });
            const answers = [choose("look"), choose("decline")];
            const { call, asked } = await connect(gateway, { era, answer: () => answers.shift() ?? choose("allow") });
            const result = await call("orders", write());
            assert.equal(result.isError, true);
            assert.ok(!result.text.includes("127.0.0.1"), result.text);
            assert.deepEqual(asked[1]?.choices, ["allow", "allow-session"]);
            assert.match(asked[1]?.message ?? "", /could not open the preview/);
            assert.equal(orders.ran.length, 0);
            assert.equal(made.records()[0]?.errorKind, "declined");
        });

        test('refuses "look" on the second form, which does not offer it', async () => {
            const { orders, gateway } = await setUp({ lookApproval: false, openBrowser: async () => true });
            const { call, asked } = await connect(gateway, { era, answer: () => choose("look") });
            const result = await call("orders", write());
            assert.equal(result.isError, true);
            assert.equal(asked.length, 2);
            assert.equal(orders.ran.length, 0);
        });
    });
}

describe("a view-only page", () => {
    const origin: CallOrigin = { canElicit: true };
    const answerOf = (decision: string): Record<string, unknown> => ({
        [APPROVAL_KEY]: { action: "accept", content: { decision } },
    });

    test("is closed when the question it belongs to is refused, and when the gateway stops", async () => {
        const urls: string[] = [];
        const { gateway } = await setUp({
            lookApproval: false,
            async openBrowser(url) {
                urls.push(url);
                return true;
            },
        });
        const stateOf = (answer: GatewayCallResult): string => {
            assert.equal(answer.kind, "input-required");
            return answer.kind === "input-required" ? String(answer.spec.requestState) : "";
        };
        const ask = async (): Promise<string> => {
            const first = stateOf(await gateway.call("orders", write(), origin));
            const again = { ...origin, requestState: first, inputResponses: answerOf("look") };
            return stateOf(await gateway.call("orders", write(), again));
        };
        const opened = await ask();
        assert.equal((await fetch(urls[0] ?? "")).status, 200);
        // Another call's arguments: the question is spent and refused, and its page goes with it.
        const other = { ...origin, requestState: opened, inputResponses: answerOf("allow") };
        const refused = await gateway.call("orders", write("ORD-2"), other);
        assert.equal(refused.kind, "result");
        assert.equal((await fetch(urls[0] ?? "")).status, 404);

        await ask();
        assert.equal((await fetch(urls[1] ?? "")).status, 200);
        await gateway.stop();
        await assert.rejects(fetch(urls[1] ?? ""));
    });
});

describe("a retry changed on the wire", () => {
    test("refuses a retry whose state was changed, or whose arguments were", async () => {
        for (const tamper of [
            (params: Record<string, unknown>) => {
                const state = String(params.requestState);
                params.requestState = `${state.slice(0, -2)}${state.endsWith("AA") ? "BB" : "AA"}`;
            },
            (params: Record<string, unknown>) => {
                params.arguments = write("ORD-999");
            },
        ]) {
            const { made, orders, gateway } = await setUp();
            // The 2025 shim keeps the retry inside the server, so only a 2026-07-28 client can change one.
            const { call } = await connect(gateway, {
                era: "2026-07-28",
                answer: () => choose("allow"),
                tamper: (params) => {
                    if (params.requestState !== undefined) tamper(params);
                },
            });
            const result = await call("orders", write());
            assert.equal(result.isError, true);
            assert.match(result.text, /call the tool again/);
            assert.equal(orders.ran.length, 0);
            assert.equal(made.records()[0]?.errorKind, "denied");
        }
    });
});

describe("the state of a question", () => {
    const origin: CallOrigin = { canElicit: true };
    const answerOf = (decision: unknown): Record<string, unknown> => ({
        [APPROVAL_KEY]: { action: "accept", content: decision },
    });
    async function ask(gateway: Gateway, args: Record<string, unknown> = write()): Promise<string> {
        const first = await gateway.call("orders", args, origin);
        assert.equal(first.kind, "input-required");
        return first.kind === "input-required" ? String(first.spec.requestState) : "";
    }
    const retry = (gateway: Gateway, requestState: string, content: unknown = { decision: "allow" }, args = write()) =>
        gateway.call("orders", args, { ...origin, requestState, inputResponses: answerOf(content) });
    const resultOf = (answer: GatewayCallResult) => {
        assert.equal(answer.kind, "result");
        return answer.kind === "result" ? answer.result : assert.fail();
    };

    test("is taken once: a replay runs nothing", async () => {
        const { orders, gateway } = await setUp();
        const state = await ask(gateway);
        assert.equal(resultOf(await retry(gateway, state)).isError, false);
        const replay = resultOf(await retry(gateway, state));
        assert.equal(replay.errorKind, "expired");
        assert.equal(orders.ran.length, 1);
    });

    test("is refused when it is forged, unsigned, from another gateway or for other arguments", async () => {
        const { orders, gateway } = await setUp();
        const other = await setUp();
        const state = await ask(gateway);
        const [payload, mac] = state.split(".") as [string, string];
        const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as Record<string, unknown>;
        const widened = Buffer.from(JSON.stringify({ ...claims, allowSession: true, expiresAt: 9e15 }));
        for (const forged of [
            "",
            "nonsense",
            payload,
            `${payload}.`,
            `${state}.x`,
            `${widened.toString("base64url")}.${mac}`,
            await ask(other.gateway),
        ]) {
            assert.equal(resultOf(await retry(gateway, forged)).errorKind, "denied", forged);
        }
        const moved = resultOf(await retry(gateway, state, { decision: "allow" }, write("ORD-2")));
        assert.equal(moved.errorKind, "denied");
        assert.equal(resultOf(await retry(gateway, state)).isError, true, "the mismatch spent the question");
        assert.equal(orders.ran.length, 0);
    });

    test("runs out", async () => {
        let time = Date.parse("2026-01-01T00:00:00Z");
        const { orders, gateway } = await setUp({ now: () => new Date(time), approvalTtlMs: 1000 });
        const state = await ask(gateway);
        time += 1000;
        assert.equal(resultOf(await retry(gateway, state)).errorKind, "expired");
        assert.equal(orders.ran.length, 0);
    });

    test("accepts only one of the offered answers, in the shape the form asked for", async () => {
        const { orders, gateway } = await setUp();
        for (const content of [
            { decision: "yes" },
            { decision: true },
            { decision: "allow", extra: 1 },
            {},
            "allow",
            ["allow"],
        ]) {
            const result = resultOf(await retry(gateway, await ask(gateway), content));
            assert.equal(result.errorKind, "dismissed", JSON.stringify(content));
        }
        const purge = { action: "purge", env: "staging", id: "ORD-1" };
        const unoffered = await retry(gateway, await ask(gateway, purge), { decision: "allow-session" }, purge);
        assert.equal(resultOf(unoffered).errorKind, "dismissed");
        const noAnswer = await gateway.call("orders", write(), { ...origin, requestState: await ask(gateway) });
        assert.equal(resultOf(noAnswer).errorKind, "dismissed");
        assert.equal(orders.ran.length, 0);
    });

    test("ignores answers sent without it: the first request always asks", async () => {
        const { orders, gateway } = await setUp();
        const early = await gateway.call("orders", write(), {
            ...origin,
            inputResponses: answerOf({ decision: "allow" }),
        });
        assert.equal(early.kind, "input-required");
        assert.equal(orders.ran.length, 0);
    });

    test("keeps a no a no, even when a yes for the session came in meanwhile", async () => {
        const { orders, gateway } = await setUp();
        const first = await ask(gateway);
        const second = await ask(gateway);
        await retry(gateway, first, { decision: "allow-session" });
        assert.equal(resultOf(await retry(gateway, second, { decision: "decline" })).errorKind, "declined");
        assert.equal(orders.ran.length, 1);
    });

    test("does not carry a yes over to a call that now raises another question", async () => {
        const { orders, gateway } = await setUp();
        const state = await ask(gateway);
        gateway.runtime.api.gates.register({
            name: "freeze",
            plugin: "orders",
            check: () => ({ decision: "ask", reason: "a change freeze started" }),
        });
        const result = resultOf(await retry(gateway, state));
        assert.equal(result.errorKind, "expired");
        assert.match(result.text, /has changed since the person was asked/);
        assert.equal(orders.ran.length, 0);
    });

    test("is recorded when the gateway stops before an answer", async () => {
        const { made, gateway } = await setUp();
        await ask(gateway);
        await gateway.stop();
        await gateway.stop();
        assert.deepEqual(
            made.records().map((record) => [record.outcome, record.errorKind]),
            [["blocked", "dismissed"]],
        );
    });

    test("ends a waiting browser page when the gateway stops", async () => {
        let opened: () => void = () => {};
        const waiting = new Promise<void>((resolve) => (opened = resolve));
        const { orders, gateway } = await setUp({
            async openBrowser() {
                opened();
                return true;
            },
        });
        const looking = retry(gateway, await ask(gateway), { decision: "look" });
        await waiting;
        await gateway.stop();
        assert.equal(resultOf(await looking).errorKind, "dismissed");
        assert.equal(orders.ran.length, 0);
    });

    test("binds the tool, the arguments and the folder", () => {
        const states = createApprovalStates();
        assert.equal(inputDigest("a", { x: 1, y: 2 }, "/w"), inputDigest("a", { y: 2, x: 1 }, "/w"));
        assert.notEqual(inputDigest("a", {}, "/w"), inputDigest("b", {}, "/w"));
        assert.notEqual(inputDigest("a", {}, "/w"), inputDigest("a", {}, "/v"));
        assert.equal(states.take("a.b", { tool: "a", inputDigest: "" }).ok, false);
    });
});
