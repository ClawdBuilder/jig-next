// What OpenCode's v2 event stream says each model step cost, written as turn records: counted from the stream with no
// setup of its own, each step once, with OpenCode's own cost when it gave one and Jig's price table when it did not.
import assert from "node:assert/strict";
import path from "node:path";
import { describe, test } from "node:test";
import { createOpenCodePlugin } from "../src/plugin-main.ts";
import { fakeOpenCode, put, recorded, temporary } from "./support.ts";

const NOW = new Date("2026-12-11T06:32:45.000Z");

interface Start {
    jig?: unknown;
    events?: boolean;
}

async function started(options: Start = {}) {
    const home = temporary();
    const stateDir = path.join(home, "state");
    put(path.join(home, ".config", "jig", "jig.json"), JSON.stringify(options.jig ?? {}));
    const env: NodeJS.ProcessEnv = {
        HOME: home,
        PATH: "/usr/bin:/bin",
        XDG_CONFIG_HOME: path.join(home, ".config"),
        JIG_STATE_DIR: stateDir,
    };
    const plugin = createOpenCodePlugin({
        env,
        home,
        nodePath: "/usr/bin/node",
        gatewayPath: "/opt/jig/dist/jig-gateway.mjs",
        now: () => NOW,
    });
    const host = fakeOpenCode(path.join(home, "work"), [], options.events ?? true);
    const cleanup = await plugin.setup(host.ctx);
    const turns = () => recorded(stateDir, "turn");
    return { host, stateDir, turns, cleanup: cleanup as () => Promise<void> };
}

const started_ = (id: string, model = { id: "claude-sonnet-5-5", providerID: "acme-bedrock", variant: "medium" }) => ({
    type: "session.step.started",
    data: { sessionID: "ses_1", assistantMessageID: id, agent: "build", model },
});

const ended = (id: string, tokens: Record<string, unknown>, cost: unknown) => ({
    type: "session.step.ended",
    data: { sessionID: "ses_1", assistantMessageID: id, finish: "stop", cost, tokens },
});

const TOKENS = { input: 16_700, output: 395, reasoning: 0, cache: { read: 0, write: 0 } };

describe("OpenCode's turns", () => {
    test("each step that ends is a turn line with the model of its start, OpenCode's cost and its tokens", async () => {
        const { host, turns, cleanup } = await started();
        await host.emit(started_("msg_1"));
        await host.emit(
            ended("msg_1", { input: 100, output: 20, reasoning: 5, cache: { read: 3000, write: 400 } }, 0.041085),
        );
        const [turn] = turns();
        assert.deepEqual(
            { ...turn, id: undefined },
            {
                id: undefined,
                kind: "turn",
                time: NOW.toISOString(),
                session: "ses_1",
                agentRole: "main",
                agent: "opencode",
                model: "claude-sonnet-5-5",
                input: 100,
                // Thinking is billed as output, so it is counted there.
                output: 25,
                cacheRead: 3000,
                cacheWrite: 400,
                cost: 0.041085,
                costFrom: "agent",
                messageId: "msg_1",
            },
        );
        await cleanup();
    });

    test("a step with no cost from OpenCode is priced from the table, and one the table does not know is marked", async () => {
        const { host, turns } = await started();
        await host.emit(started_("msg_1"));
        await host.emit(ended("msg_1", { input: 1_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, 0));
        await host.emit(started_("msg_2", { id: "acme-model-1", providerID: "acme", variant: "default" }));
        await host.emit(ended("msg_2", TOKENS, undefined));
        await host.emit(started_("msg_3", { id: "acme-free-1", providerID: "acme", variant: "default" }));
        await host.emit(ended("msg_3", TOKENS, 0));
        assert.deepEqual(
            turns().map((turn) => [turn.messageId, turn.cost, turn.costFrom, turn.priced]),
            [
                ["msg_1", 2, "prices", undefined],
                ["msg_2", 0, "prices", false],
                ["msg_3", 0, "agent", undefined],
            ],
        );
    });

    test("uses a price the person gave in jig.json", async () => {
        const { host, turns } = await started({
            jig: { usage: { prices: { "acme-model-1": { input: 5, output: 5 } } } },
        });
        await host.emit(started_("msg_1", { id: "acme-model-1", providerID: "acme", variant: "default" }));
        await host.emit(ended("msg_1", { input: 1_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, 0));
        assert.equal(turns()[0]?.cost, 5);
    });

    test("counts a step once, and a failed step that was still billed", async () => {
        const { host, turns } = await started();
        await host.emit(started_("msg_1"));
        await host.emit(ended("msg_1", TOKENS, 0.04));
        await host.emit(ended("msg_1", TOKENS, 0.04));
        await host.emit(started_("msg_2"));
        await host.emit({
            type: "session.step.failed",
            data: {
                sessionID: "ses_1",
                assistantMessageID: "msg_2",
                error: { message: "boom" },
                tokens: TOKENS,
                cost: 0.02,
            },
        });
        await host.emit(started_("msg_3"));
        await host.emit({
            type: "session.step.failed",
            data: { sessionID: "ses_1", assistantMessageID: "msg_3", error: {} },
        });
        assert.deepEqual(
            turns().map((turn) => [turn.messageId, turn.cost]),
            [
                ["msg_1", 0.04],
                ["msg_2", 0.02],
            ],
        );
    });

    test("a step whose start was not seen is counted under an unknown model, still with OpenCode's cost", async () => {
        const { host, turns } = await started();
        await host.emit(ended("msg_9", TOKENS, 0.5));
        assert.deepEqual([turns()[0]?.model, turns()[0]?.cost], ["unknown", 0.5]);
    });

    test("a title, a compaction or a generation outside a step is counted too", async () => {
        const { host, turns } = await started();
        await host.emit({
            type: "session.usage.recorded",
            data: { sessionID: "ses_1", source: "title", cost: 0.001, tokens: TOKENS },
        });
        assert.deepEqual([turns()[0]?.model, turns()[0]?.cost, turns()[0]?.messageId], ["unknown", 0.001, undefined]);
    });

    test("fields in properties, as the first versions put them, are read too", async () => {
        const { host, turns } = await started();
        await host.emit({
            type: "session.step.ended",
            properties: { sessionID: "ses_1", assistantMessageID: "msg_1", cost: 0.3, tokens: TOKENS },
        });
        assert.equal(turns()[0]?.cost, 0.3);
    });

    test("events of other kinds, and events of the wrong shape, are passed over and the stream goes on", async () => {
        const { host, turns } = await started();
        for (const event of [
            null,
            "text",
            42,
            {},
            { type: "session.text.delta", data: { sessionID: "ses_1", delta: "hello" } },
            { type: "session.step.ended" },
            { type: "session.step.ended", data: { assistantMessageID: "msg_1", tokens: TOKENS, cost: 1 } },
            {
                type: "session.step.ended",
                data: { sessionID: "ses_1", assistantMessageID: "msg_1", tokens: "many", cost: "a lot" },
            },
            {
                type: "session.step.ended",
                data: { sessionID: "ses_1", assistantMessageID: "msg_2", tokens: { input: -5, output: "x" }, cost: -1 },
            },
        ]) {
            await host.emit(event);
        }
        assert.deepEqual(turns(), []);
        await host.emit(ended("msg_3", TOKENS, 0.1));
        assert.equal(turns().length, 1);
    });

    test("stops reading when the plugin is unloaded, and a version of OpenCode with no events is not counted and not a failure", async () => {
        const first = await started();
        assert.equal(first.host.subscribers(), 1);
        await first.cleanup();
        await first.host.emit(ended("msg_1", TOKENS, 0.5));
        assert.deepEqual(first.turns(), []);
        const none = await started({ events: false });
        assert.equal(none.host.subscribers(), 0);
        await none.cleanup();
    });
});
