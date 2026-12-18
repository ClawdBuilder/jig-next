// The extension in a fake Pi: what it registers when it loads, and one session from start to shutdown. Pi is not run.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import type { WatchInfo, WatchStartRequest } from "@clawdbuilder/jig-protocol";
import { CONFIG_CHANGED, CONFIG_PROBLEM } from "../src/extension/session.ts";
import { WITHHELD } from "../src/extension/results.ts";
import { builtin, fakePi, records } from "./fake-pi.ts";

const TOKEN = `ghp_${"Q".repeat(36)}`;
const ORDERS = {
    repo: "acme/orders-api",
    ci: { system: "github-actions" },
    environments: { staging: { health: "https://api.example.com/health" } },
};
const TOOLS = [
    "api",
    "bash",
    "ci",
    "deploy",
    "git",
    "jig",
    "jira",
    "logs",
    "mongo",
    "pr",
    "release",
    "review",
    "runtime",
    "workflow",
];

describe("when Pi loads it", () => {
    test("registers Jig's twelve tools and its bash at once, each with a plain JSON Schema and an optional dir", () => {
        const pi = fakePi();
        assert.deepEqual([...pi.tools.keys()].sort(), TOOLS);
        for (const tool of pi.tools.values()) {
            assert.equal((tool.parameters as { type?: string }).type, "object", tool.name);
            // Only bash declares what a codemode script gets back, as Pi's built-in bash does.
            assert.equal("outputSchema" in tool, tool.name === "bash", tool.name);
            assert.ok(!JSON.stringify(tool.parameters).includes("TypeBox"), tool.name);
            assert.ok([undefined, "sequential"].includes(tool.executionMode), tool.name);
            assert.ok(tool.label !== "" && tool.description !== "", tool.name);
        }
        for (const name of ["pr", "release", "git"]) {
            const schema = pi.tools.get(name)!.parameters as { properties?: object; required?: string[] };
            assert.ok("dir" in (schema.properties ?? {}), name);
            assert.ok(!(schema.required ?? []).includes("dir"), name);
        }
        assert.match(pi.tools.get("jig")?.description ?? "", /Pi session/);
    });

    test("refuses a call before the session starts, and never throws", async () => {
        const pi = fakePi();
        assert.deepEqual(await pi.execute("jig", { action: "status" }), {
            content: [{ type: "text", text: "Jig is not active for this session yet." }],
            details: {},
            isError: true,
        });
        assert.deepEqual(await pi.call("read", { path: "README.md" }), {
            block: true,
            reason: "Jig is not active in this session, so it blocks this call. Run /reload, or ask the person to run `jig doctor`.",
        });
    });
});

describe("the watches of a session", () => {
    const text = (result: { content: ReadonlyArray<{ type: string; text?: string }> }): string =>
        result.content.map((block) => block.text ?? "").join("\n");

    test("the jig tool has the actions on them from the start", () => {
        const { parameters, description } = fakePi().tools.get("jig") ?? {};
        const { action } = (parameters as { properties: { action: { enum: string[] } } }).properties;
        assert.deepEqual(action.enum, ["status", "watches", "watch_show", "watch_stop", "watch_resume"]);
        assert.match(description ?? "", /Pi session.*action watches/);
    });

    test("are the Jig daemon's: with none, a look is empty and a start says what to run", async () => {
        const pi = fakePi({ jig: { ops: { services: { "orders-api": ORDERS } } } });
        await pi.emit("session_start", { reason: "startup" });
        assert.equal(text(await pi.execute("jig", { action: "watches" })), "No watches of this session.");
        const started = await pi.execute("ci", { action: "watch", service: "orders-api", number: 12 });
        assert.equal(started.isError, true);
        assert.match(text(started), /no Jig daemon runs.*jig-v2 daemon start/);
    });

    test("are kept for the session's own folders, under its id", async () => {
        const folders: unknown[] = [];
        const requests: WatchStartRequest[] = [];
        const pi = fakePi({
            jig: { ops: { services: { "orders-api": ORDERS } } },
            watches: (given) => {
                folders.push(given);
                return {
                    start: async (request) => {
                        requests.push(request);
                        return { id: "0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e" } as WatchInfo;
                    },
                    list: async () => [],
                    get: async () => undefined,
                    stop: async () => false,
                    resume: async () => false,
                };
            },
        });
        await pi.emit("session_start", { reason: "startup" });
        const started = await pi.execute("ci", { action: "watch", service: "orders-api", number: 12 });
        assert.match(text(started), /^Started watch 0c4f3b8e-/);
        assert.deepEqual(folders, [{ stateDir: pi.stateDir, configDir: pi.configDir }]);
        assert.equal(requests[0]?.kind, "ops-ci");
        assert.equal(requests[0]?.labels.agent, "pi");
        assert.equal(typeof requests[0]?.labels.sessionId, "string");
    });
});

describe("one session", () => {
    test("judges Pi's tools, cleans what comes back, and records it all as Pi's", async () => {
        const pi = fakePi();
        await pi.emit("session_start", { reason: "startup" });
        const status = await pi.execute("jig", { action: "status" });
        assert.equal(status.isError, undefined);
        assert.match(status.content[0]?.type === "text" ? status.content[0].text : "", /^Jig for Pi /);

        for (const raw of ["@~/.ssh/id_ed25519", "~/.aws/credentials", `file://${pi.home}/.ssh/config`]) {
            const blocked = await pi.call("read", { path: raw });
            assert.equal(blocked?.block, true, raw);
        }
        const input = { path: "notes.md" };
        assert.equal(await pi.emit("tool_call", { toolName: "read", toolCallId: "r1", input }), undefined);
        assert.ok(Object.isFrozen(input), "what was judged cannot change");

        const cleaned = await pi.emit("tool_result", {
            toolName: "bash",
            toolCallId: "b1",
            input: { command: "env" },
            content: [
                { type: "text", text: `TOKEN=${TOKEN}` },
                { type: "image", data: "AAAA", mimeType: "image/png" },
            ],
            details: { truncation: TOKEN },
            structuredContent: { stdout: TOKEN, exit_code: 0 },
            isError: false,
        });
        assert.ok(!JSON.stringify(cleaned).includes(TOKEN));
        assert.deepEqual(cleaned.content[1], { type: "image", data: "AAAA", mimeType: "image/png" });
        assert.equal(cleaned.structuredContent.exit_code, 0);
        assert.equal(
            await pi.emit("tool_result", {
                toolName: "read",
                toolCallId: "r1",
                content: [{ type: "text", text: "hi" }],
            }),
            undefined,
        );

        await pi.emit("turn_end", {
            turnIndex: 0,
            message: {
                role: "assistant",
                model: "example-model",
                usage: { input: 3, output: 4, cost: { total: 0.5 } },
            },
        });
        // A model Pi has no price for gives no cost: Jig's table prices it, and a model it has none for is marked.
        await pi.emit("turn_end", {
            turnIndex: 1,
            message: {
                role: "assistant",
                model: "claude-sonnet-5-5",
                usage: { input: 1_000_000, output: 0, cacheRead: 0 },
            },
        });
        await pi.emit("turn_end", {
            turnIndex: 2,
            message: { role: "assistant", model: "acme-model-1", usage: { input: 10, output: 5 } },
        });
        await pi.emit("turn_end", { turnIndex: 3, message: { role: "user", content: "hello" } });
        await pi.emit("session_shutdown", { reason: "quit" });

        const lines = records(pi.stateDir);
        const decisions = lines.filter((line) => line.kind === "decision");
        assert.deepEqual(
            decisions.map((line) => [line.tool, line.decision, line.enforcedBy, line.agent, line.session]),
            [
                ["read", "deny", "pi", "pi", "session-1"],
                ["read", "deny", "pi", "pi", "session-1"],
                ["read", "deny", "pi", "pi", "session-1"],
                ["read", "allow", "pi", "pi", "session-1"],
            ],
        );
        assert.ok(lines.some((line) => line.kind === "call" && line.tool === "jig" && line.enforcedBy === "pi"));
        assert.deepEqual(
            lines
                .filter((line) => line.kind === "turn")
                .map((line) => [
                    line.model,
                    line.input,
                    line.output,
                    line.cost,
                    line.agent,
                    line.costFrom,
                    line.priced,
                ]),
            [
                ["example-model", 3, 4, 0.5, "pi", "agent", undefined],
                ["claude-sonnet-5-5", 1_000_000, 0, 2, "pi", "prices", undefined],
                ["acme-model-1", 10, 5, 0, "pi", "prices", false],
            ],
        );
        assert.deepEqual(await pi.execute("jig", { action: "status" }).then((result) => result.isError), true);
    });

    test("leaves Jig's own tools to the runtime, but judges a tool of the same name from elsewhere", async () => {
        const impostor = { name: "jig", sourceInfo: { path: "/elsewhere/ext.ts", source: "local" } };
        const pi = fakePi();
        await pi.emit("session_start", { reason: "startup" });
        assert.equal(await pi.call("pr", { action: "view" }), undefined);
        assert.equal(await pi.call("codemode", { code: "1" }), undefined);
        const other = fakePi({ otherTools: [impostor] });
        await other.emit("session_start", { reason: "startup" });
        // The last tool of a name wins in the fake, as in Pi: this "jig" is not Jig's.
        const judged = await other.call("jig", { action: "status" });
        assert.equal(judged?.block, true);
        assert.match(judged?.reason ?? "", /no screen to ask on/);
        for (const one of [pi, other]) await one.emit("session_shutdown", {});
    });

    test("asks in Pi's terminal, one choice at a time, and remembers a session's allowance", async () => {
        const unknown = { name: "fetcher", sourceInfo: { path: "/ext/fetcher.ts", source: "local" } };
        const pi = fakePi({ mode: "tui", otherTools: [unknown], answer: "Allow for this session" });
        await pi.emit("session_start", { reason: "startup" });
        assert.equal(await pi.call("fetcher", { url: "https://example.com" }), undefined);
        assert.equal(await pi.call("fetcher", { url: "https://example.com" }), undefined);
        assert.equal(pi.asked.length, 1);
        const [first] = pi.asked;
        assert.deepEqual(first?.choices, ["Allow once", "Allow for this session", "Deny"]);
        assert.equal(first?.options?.blockedKind, "permission");
        assert.ok(first?.options?.signal instanceof AbortSignal && first.options.timeout! > 0);

        const deny = fakePi({ mode: "tui", otherTools: [unknown], answer: "Deny" });
        await deny.emit("session_start", { reason: "startup" });
        const declined = await deny.call("fetcher", { token: TOKEN });
        assert.deepEqual(declined, {
            block: true,
            reason: "The person declined this call. Do not retry it or work around it.",
        });
        assert.ok(!deny.asked[0]?.title.includes(TOKEN), "the question shows no secret");
        const said = records(deny.stateDir).filter((line) => line.kind === "decision");
        assert.deepEqual(said.at(-1)?.reason, "declined by the person");
        for (const one of [pi, deny]) await one.emit("session_shutdown", {});
    });

    test("ends a question that is still open when the session shuts down", async () => {
        const unknown = { name: "fetcher", sourceInfo: { path: "/ext/fetcher.ts", source: "local" } };
        const pi = fakePi({
            mode: "tui",
            otherTools: [unknown],
            answer: ({ options }) =>
                new Promise((done) => options?.signal?.addEventListener("abort", () => done(undefined))),
        });
        await pi.emit("session_start", { reason: "startup" });
        const pending = pi.call("fetcher", {});
        while (pi.asked.length === 0) await new Promise((done) => setImmediate(done));
        await pi.emit("session_shutdown", { reason: "quit" });
        assert.deepEqual(await pending, {
            block: true,
            reason: "Nobody answered Jig's question about this call, so it did not run.",
        });
        assert.deepEqual(pi.statuses.at(-1), ["jig", undefined]);
    });

    test("withholds a result it cannot check", async () => {
        const pi = fakePi();
        await pi.emit("session_start", { reason: "startup" });
        const cyclic: any = { a: 1 };
        cyclic.self = cyclic;
        const event = { toolName: "other", toolCallId: "x", content: [{ type: "text", text: "ok" }], details: cyclic };
        assert.deepEqual(await pi.emit("tool_result", event), {
            content: [{ type: "text", text: WITHHELD }],
            details: undefined,
            structuredContent: undefined,
        });
        await pi.emit("session_shutdown", {});
    });

    test("says when the configuration changed, and when it has a problem", async () => {
        const pi = fakePi({ jig: {} });
        await pi.emit("session_start", { reason: "startup" });
        await pi.call("read", { path: "a" });
        assert.ok(!pi.statuses.some(([, text]) => text === CONFIG_CHANGED));
        await new Promise((done) => setTimeout(done, 20));
        writeFileSync(path.join(pi.configDir, "jig.json"), '{ "maskFields": ["nickname"] }');
        await pi.call("read", { path: "a" });
        assert.deepEqual(pi.statuses.at(-1), ["jig", CONFIG_CHANGED]);
        await pi.emit("session_shutdown", {});

        const broken = fakePi({ jig: { rules: "all" } });
        await broken.emit("session_start", { reason: "startup" });
        assert.deepEqual(broken.statuses.at(-1), ["jig", CONFIG_PROBLEM]);
        assert.equal(broken.notices.filter(([, kind]) => kind === "warning").length, 1);
        await broken.emit("session_shutdown", {});
    });

    test("a shutdown reaches each connector's close, so a connection a connector holds is ended with the session", async () => {
        let closed = 0;
        const pi = fakePi({
            connectors: () => [
                {
                    name: "probe",
                    version: "0.0.0",
                    tools: [],
                    register() {},
                    close() {
                        closed += 1;
                    },
                },
            ],
        });
        await pi.emit("session_start", { reason: "startup" });
        assert.equal(closed, 0);
        await pi.emit("session_shutdown", { reason: "quit" });
        assert.equal(closed, 1);
    });

    test("a new session stops the one before", async () => {
        const pi = fakePi();
        await pi.emit("session_start", { reason: "startup" });
        await pi.emit("session_start", { reason: "new" });
        assert.equal((await pi.execute("jig", { action: "status" })).isError, undefined);
        await pi.emit("session_shutdown", {});
        await pi.emit("session_shutdown", {});
    });
});

describe("Pi's own tools", () => {
    test("only built-in ones have their arguments frozen", async () => {
        const mine = { name: "read", sourceInfo: { path: "/ext/my-read.ts", source: "local" } };
        const pi = fakePi({ otherTools: [mine] });
        await pi.emit("session_start", { reason: "startup" });
        const input = { path: "notes.md" };
        assert.equal(await pi.emit("tool_call", { toolName: "read", toolCallId: "m1", input }), undefined);
        assert.equal(Object.isFrozen(input), false);
        await pi.emit("session_shutdown", {});
        assert.equal(builtin("read").sourceInfo.path, "builtin:read");
    });
});
