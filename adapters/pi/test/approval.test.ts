// The questions Jig's own tools ask in Pi: only in the terminal, one at a time, and "Look in browser" only shows.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createRedactor } from "@clawdbuilder/jig-policy";
import type { Runtime } from "@clawdbuilder/jig-runtime";
import type { PiContext } from "../src/extension/pi-types.ts";
import { createAskApproval, createUiLock } from "../src/extension/ui.ts";

const TOKEN = `ghp_${"R".repeat(36)}`;

function setUp(answers: Array<string | undefined>, mode: PiContext["mode"] = "tui") {
    const asked: string[][] = [];
    const titles: string[] = [];
    const opened: unknown[] = [];
    const browsed: string[] = [];
    let closed = 0;
    const redactor = createRedactor();
    const runtime = {
        config: { environments: { masks: () => false } },
        redactor,
        masker: redactor,
        previews: {
            async open(...args: unknown[]) {
                opened.push(args);
                return { url: "http://127.0.0.1:1/preview/x", close: () => void closed++ };
            },
        },
    } as unknown as Runtime;
    const ctx = {
        mode,
        hasUI: mode === "tui",
        cwd: "/work",
        sessionManager: { getSessionId: () => "s" },
        ui: {
            async select(title: string, choices: string[]) {
                titles.push(title);
                asked.push(choices);
                return answers.shift();
            },
            notify: () => undefined,
            setStatus: () => undefined,
        },
    } as unknown as PiContext;
    const ask = createAskApproval({
        runtime: () => runtime,
        ctx,
        lock: createUiLock(),
        session: new AbortController().signal,
        env: {},
        openBrowser: async (url) => {
            browsed.push(url);
            return true;
        },
    });
    const request = (allowSession: boolean) =>
        ({
            header: "pr wants to merge",
            preview: { summary: `merge with ${TOKEN}`, body: "details" },
            classification: { environment: "local" },
            allowSession,
        }) as any;
    return { ask, request, asked, titles, opened, browsed, closed: () => closed };
}

describe("a connector's question", () => {
    test("maps each answer, and offers the session only where it may be remembered", async () => {
        const one = setUp(["Go ahead", "Allow for this session", "Don't", undefined]);
        const signal = new AbortController().signal;
        assert.equal(await one.ask(one.request(true), signal), "allow");
        assert.equal(await one.ask(one.request(true), signal), "allow-session");
        assert.equal(await one.ask(one.request(false), signal), "decline");
        assert.equal(await one.ask(one.request(false), signal), "dismissed");
        assert.deepEqual(one.asked[0], ["Go ahead", "Allow for this session", "Look in browser", "Don't"]);
        assert.deepEqual(one.asked[2], ["Go ahead", "Look in browser", "Don't"]);
        assert.ok(one.titles.every((title) => !title.includes(TOKEN)));
    });

    test("opens a view-only page, asks again in Pi, and closes the page", async () => {
        const one = setUp(["Look in browser", "Go ahead"]);
        assert.equal(await one.ask(one.request(true), new AbortController().signal), "allow");
        assert.equal(one.opened.length, 1);
        const [options] = one.opened[0] as [Record<string, unknown>];
        assert.deepEqual(Object.keys(options).sort(), ["header", "preview"]);
        assert.ok(!JSON.stringify(options).includes(TOKEN));
        assert.deepEqual(one.browsed, ["http://127.0.0.1:1/preview/x"]);
        assert.deepEqual(one.asked[1], ["Go ahead", "Allow for this session", "Don't"]);
        assert.equal(one.closed(), 1);
    });

    test("asks nobody outside Pi's terminal", async () => {
        for (const mode of ["rpc", "json", "print"] as const) {
            const one = setUp(["Go ahead"], mode);
            assert.equal(await one.ask(one.request(true), new AbortController().signal), "dismissed", mode);
            assert.equal(one.asked.length, 0);
        }
    });

    test("asks one question at a time", async () => {
        let release!: (value: string) => void;
        const lock = createUiLock();
        const order: string[] = [];
        const first = lock(async () => {
            order.push("first asks");
            await new Promise<string>((done) => {
                release = done;
            });
            order.push("first answered");
        });
        const second = lock(async () => void order.push("second asks"));
        await new Promise((done) => setImmediate(done));
        release("x");
        await Promise.all([first, second]);
        assert.deepEqual(order, ["first asks", "first answered", "second asks"]);
    });
});
