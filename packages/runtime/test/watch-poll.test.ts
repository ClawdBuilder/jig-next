// One watch, checked and polled once. The kinds here are made up and behave badly on purpose: what they say reaches a file, a
// person and an agent, and what they are given came out of a file.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import type { ConnectorModule, JigApi, WatchKind, WatchPolled } from "@clawdbuilder/jig-protocol";
import { framed, isObject } from "@clawdbuilder/jig-runtime";
import type { RuntimeOptions } from "@clawdbuilder/jig-runtime";
import { cutFramed } from "../src/untrusted.ts";
import { EMAIL, ordersConnector, TOKEN, world } from "./support.ts";
import type { World } from "./support.ts";

const RUN = "1d5f4c9f-6a9b-4d2f-8e7c-2a1b3c4d5e6f";
type Kind = WatchKind<{ id: number; env: string }, { polls: number }>;

const spec = (env = "staging") => ({ id: 7, env });
const request = (env = "staging", more: object = {}) => ({ kind: "orders-import", spec: spec(env), ...more });

/** A runtime with one kind, which reads the environment its spec names. */
function watching(
    poll: Kind["poll"],
    more: {
        made?: World;
        kind?: Partial<Kind>;
        options?: Partial<RuntimeOptions>;
        register?: (api: JigApi) => void;
    } = {},
) {
    const made = more.made ?? world();
    const kind: Kind = {
        kind: "orders-import",
        plugin: "importer",
        intervalMs: 10_000,
        tool: "orders",
        parseSpec(raw) {
            if (!isObject(raw) || typeof raw.id !== "number" || typeof raw.env !== "string") {
                throw new TypeError("id must be a number and env a name");
            }
            return { id: raw.id, env: raw.env };
        },
        environment: (given) => given.env,
        describe: (given) => `import ${given.id}`,
        poll,
        ...more.kind,
    };
    const importer: ConnectorModule = {
        name: "importer",
        version: "1.0.0",
        tools: [],
        register(api) {
            api.watches.registerKind(kind);
            more.register?.(api);
        },
    };
    const runtime = made.runtime({
        connectors: [ordersConnector(), importer],
        agentName: "jig-watch",
        sessionId: "poller",
        ...more.options,
    });
    return { made, runtime };
}

const going = async () => ({ state: { polls: 1 } });
const polled = (reply: unknown): WatchPolled => {
    assert.ok(isObject(reply) && reply.ok === true, JSON.stringify(reply));
    return reply as unknown as WatchPolled;
};

describe("a watch that is checked before it is kept", () => {
    test("comes back with its spec as the kind made it, its environment, its tool and its title", async () => {
        const { runtime, made } = watching(() => assert.fail("a check does not poll"));
        assert.deepEqual(await runtime.watchValidate(request("staging", { spec: { ...spec(), extra: 1 } })), {
            ok: true,
            kind: "orders-import",
            plugin: "importer",
            tool: "orders",
            environment: "staging",
            title: "import 7",
            spec: spec(),
            intervalMs: 10_000,
        });
        assert.deepEqual(made.records(), []);
    });

    test("is refused for a kind nobody brings, and for a spec the kind does not take", async () => {
        const { runtime } = watching(going);
        const check = async (more: object) => {
            const reply = await runtime.watchValidate(request("staging", more));
            assert.ok(!reply.ok);
            assert.equal(reply.pause, true);
            return [reply.code, reply.message];
        };
        assert.deepEqual(await check({ kind: "other" }), [
            "unknown-kind",
            'no connector that loaded brings the watch kind "other"',
        ]);
        assert.deepEqual(await check({ spec: { id: "7" } }), ["invalid", "id must be a number and env a name"]);
        assert.equal((await check({ spec: undefined }))[0], "invalid");
        assert.match((await check({ spec: { ...spec(), pad: "x".repeat(5000) } }))[1] ?? "", /larger than 4096 bytes/);
    });

    test("is refused when the kind cannot name an environment, in words that were masked", async () => {
        const { runtime } = watching(going, {
            kind: {
                environment() {
                    throw new Error(`no service of ${EMAIL} with ${TOKEN}`);
                },
            },
        });
        const reply = await runtime.watchValidate(request());
        assert.ok(!reply.ok);
        assert.equal(reply.code, "invalid");
        assert.ok(!reply.message.includes(EMAIL));
        for (const environment of ["", undefined, 7]) {
            const odd = watching(going, { kind: { environment: () => environment as string } });
            const unnamed = await odd.runtime.watchValidate(request());
            assert.ok(!unnamed.ok && unnamed.code === "invalid");
        }
    });
});

describe("Jig's rules", () => {
    const ask = { tool: "orders", action: "watch", environment: "staging", decision: "ask" };

    test("refuse a watch they would ask about: nobody is there to ask", async () => {
        const made = world({ extends: "./company.json", orders: { limit: 10 }, rules: [ask] });
        const { runtime } = watching(() => assert.fail("it must not be polled"), { made });
        const labels = { sessionId: "session-9", ticket: "abc-1", runId: RUN, agent: "claude-code" };
        for (const reply of [
            await runtime.watchValidate(request("staging", { labels })),
            await runtime.watchPoll(request("staging", { labels })),
        ]) {
            assert.ok(!reply.ok);
            assert.deepEqual([reply.code, reply.pause, reply.environment], ["denied", true, "staging"]);
            assert.match(reply.message, /Jig's rules do not allow this watch: .*no screen/);
        }
        const records = made.records();
        assert.equal(records.length, 2);
        const { tool, action, effect, outcome, errorKind, session, ticket, runId, agent, origin } = records[0] ?? {};
        assert.deepEqual(
            { tool, action, effect, outcome, errorKind, session, ticket, runId, agent, origin },
            {
                tool: "orders",
                action: "watch",
                effect: "read",
                outcome: "blocked",
                errorKind: "no-screen",
                session: "session-9",
                ticket: "ABC-1",
                runId: RUN,
                agent: "jig-watch",
                origin: "agent",
            },
        );
    });

    test("judge it by the environment, which a tool's own classify cannot change", async () => {
        const deny = { tool: "orders", environment: "live-eu", decision: "deny" };
        const made = world({ extends: "./company.json", orders: { limit: 10 }, rules: [deny] });
        const { runtime } = watching(going, { made });
        assert.equal((await runtime.watchPoll(request("staging"))).ok, true);
        const refused = await runtime.watchPoll(request("live-eu"));
        assert.ok(!refused.ok && refused.code === "denied");
    });

    test("and a connector's gate hold it, with the gate's name in the record", async () => {
        const { runtime, made } = watching(going, {
            register: (api) =>
                api.gates.register({
                    name: "freeze",
                    plugin: "importer",
                    check: (call) =>
                        call.action === "watch" ? { decision: "deny", reason: "change freeze" } : undefined,
                }),
        });
        const reply = await runtime.watchPoll(request());
        assert.ok(!reply.ok && reply.code === "denied");
        assert.match(reply.message, /change freeze/);
        assert.equal(made.records()[0]?.error, "held by gate freeze");
    });

    test("with settings that cannot be read, allow what they allow a read call, and all of it is masked", async () => {
        const made = world("{ broken");
        const { runtime } = watching(async () => ({ state: { polls: 1 }, update: { summary: EMAIL } }), { made });
        const input = { action: "list", env: "staging" };
        const call = await runtime.executeCall({ callId: "c1", tool: "orders", input });
        assert.equal(call.decision, "allow");
        assert.ok(!call.text.includes(EMAIL));
        const reply = polled(await runtime.watchPoll(request()));
        assert.ok(!JSON.stringify(reply).includes(EMAIL));
    });
});

describe("a poll", () => {
    test("gets the checked spec and the state of the last one, and gives the state for the next", async () => {
        const seen: unknown[] = [];
        const { runtime, made } = watching(async (given, state) => {
            seen.push([given, state]);
            return { state: { polls: (state?.polls ?? 0) + 1 }, nextPollMs: 45_000 };
        });
        const first = polled(await runtime.watchPoll(request()));
        assert.deepEqual(first, {
            ok: true,
            environment: "staging",
            title: "import 7",
            state: { polls: 1 },
            nextPollMs: 45_000,
        });
        const second = polled(await runtime.watchPoll(request("staging", { state: first.state })));
        assert.deepEqual(second.state, { polls: 2 });
        assert.deepEqual(seen, [
            [spec(), undefined],
            [spec(), { polls: 1 }],
        ]);
        assert.deepEqual(made.records(), [], "a poll that goes on leaves no record");
    });

    test("starts over when the kind cannot use the state", async () => {
        const seen: unknown[] = [];
        const kind: Partial<Kind> = {
            parseState(raw) {
                if (raw === "throw") throw new Error("no");
                return isObject(raw) && typeof raw.polls === "number" ? { polls: raw.polls } : undefined;
            },
        };
        const { runtime } = watching(
            async (_spec, state) => {
                seen.push(state);
                return { state: { polls: 1 } };
            },
            { kind },
        );
        for (const state of [{ polls: 3, more: 1 }, { polls: "3" }, "throw"]) {
            await runtime.watchPoll(request("staging", { state }));
        }
        assert.deepEqual(seen, [{ polls: 3 }, undefined, undefined]);
    });

    test("says when to look again, within bounds", async () => {
        for (const [asked, given] of [
            [1, 5_000],
            [10 * 3_600_000, 3_600_000],
            [Number.NaN, undefined],
            ["60000", undefined],
        ] as const) {
            const { runtime } = watching(async () => ({ state: { polls: 1 }, nextPollMs: asked as number }));
            assert.equal(polled(await runtime.watchPoll(request())).nextPollMs, given, String(asked));
        }
    });

    test("that ends the watch leaves one record, with the outcome and the plain facts", async () => {
        const { runtime, made } = watching(
            async () => ({
                state: { polls: 4 },
                done: {
                    outcome: "failed",
                    summary: "it broke",
                    facts: { failed: 2, code: TOKEN, long: "x".repeat(65) },
                },
            }),
            {
                register: (api) => void api.secrets.resolve("env:ORDERS_TOKEN"),
            },
        );
        const labels = { sessionId: "session-9" };
        await runtime.watchPoll(request("staging", { labels }));
        const { done } = polled(await runtime.watchPoll(request("staging", { labels })));
        assert.equal(done?.outcome, "failed");
        assert.equal(done?.facts?.failed, 2);
        assert.equal(done?.facts?.long, undefined);
        assert.ok(!JSON.stringify(done).includes(TOKEN), "a string fact is redacted");
        const records = made.records();
        assert.equal(records.length, 2);
        assert.equal(records[1]?.session, "session-9");
        assert.equal(records[1]?.outcome, "ok");
        assert.equal((records[1]?.facts as Record<string, unknown> | undefined)?.result, "failed");
        assert.ok(!JSON.stringify(records).includes(TOKEN));
    });

    test("that answers with something else has failed", async () => {
        for (const answer of [
            undefined,
            "done",
            {},
            { state: {}, done: { outcome: "passed" } },
            { state: {}, done: { outcome: "great", summary: "x" } },
            { state: {}, update: "news" },
            { state: 1n },
        ]) {
            const { runtime } = watching(async () => answer as never);
            const reply = await runtime.watchPoll(request());
            assert.ok(!reply.ok && reply.code === "failed" && !reply.pause);
        }
        const large = watching(async () => ({ state: { polls: 1, pad: "x".repeat(1024 * 1024) } }));
        const reply = await large.runtime.watchPoll(request());
        assert.ok(!reply.ok);
        assert.equal(reply.message, "its saved state is too large");
    });

    test("that throws has failed, whether it throws at once or later, and may be tried again", async () => {
        const polls: Kind["poll"][] = [
            () => {
                throw new Error("no answer from the server");
            },
            async () => {
                throw new Error("no answer from the server");
            },
        ];
        for (const poll of polls) {
            const { runtime } = watching(poll);
            assert.deepEqual(await runtime.watchPoll(request()), {
                ok: false,
                code: "failed",
                message: "no answer from the server",
                pause: false,
                environment: "staging",
            });
        }
    });

    test("is given up after its time, also when it ignores its signal", async () => {
        const { runtime } = watching(() => new Promise(() => {}), { options: { watchPollTimeoutMs: 20 } });
        const reply = await runtime.watchPoll(request());
        assert.ok(!reply.ok);
        assert.deepEqual([reply.code, reply.pause], ["timeout", false]);
        assert.match(reply.message, /no answer within 1 second/);
    });

    test("ends when it is cancelled, and one cancelled before it starts does not start", async () => {
        const controller = new AbortController();
        const { runtime } = watching(
            () =>
                new Promise(() => {
                    controller.abort();
                }),
        );
        const reply = await runtime.watchPoll(request(), controller.signal);
        assert.ok(!reply.ok && reply.code === "cancelled" && !reply.pause);
        const { runtime: never } = watching(() => assert.fail("it must not be polled"));
        const early = await never.watchPoll(request(), AbortSignal.abort());
        assert.ok(!early.ok && early.code === "cancelled");
    });

    test("waits for a person when a secret store is locked, however deep the cause is", async () => {
        const locked = Object.assign(new Error("the pass store is locked"), { name: "SecretError", code: "locked" });
        const missing = Object.assign(new Error("no such entry"), { name: "SecretError", code: "missing" });
        for (const [cause, code, pause] of [
            [locked, "locked", true],
            [missing, "failed", false],
        ] as const) {
            const { runtime } = watching(async () => {
                throw new Error("the login could not be read", { cause: new Error("auth", { cause }) });
            });
            const reply = await runtime.watchPoll(request());
            assert.ok(!reply.ok);
            assert.deepEqual([reply.code, reply.pause], [code, pause]);
        }
    });
});

describe("what a poll says", () => {
    const text = `order of ${EMAIL} with ${TOKEN}`;
    const saying: Kind["poll"] = async () => ({
        state: { polls: 1 },
        update: { summary: `${text}\nsecond line`, details: text },
        done: { outcome: "passed", summary: text, details: text, facts: { who: EMAIL, code: TOKEN } },
    });
    const resolves = { register: (api: JigApi) => void api.secrets.resolve("env:ORDERS_TOKEN") };

    test("is redacted everywhere, and masked where the environment masks", async () => {
        const { runtime } = watching(saying, resolves);
        await runtime.watchPoll(request());
        const staging = JSON.stringify(polled(await runtime.watchPoll(request())));
        assert.ok(!staging.includes(TOKEN));
        assert.ok(staging.includes(EMAIL));
        const live = polled(await runtime.watchPoll(request("live-eu")));
        assert.ok(!JSON.stringify(live).includes(TOKEN));
        assert.ok(!JSON.stringify(live).includes(EMAIL));
        assert.ok(!live.update?.summary.includes("\n"), "a summary is one line");
    });

    test("is withheld when it cannot be masked, while the watch goes on with its state", async () => {
        const made = world();
        // The key of the day lives in this folder, so a file in its place leaves nothing to mask with.
        mkdirSync(made.stateDir, { recursive: true });
        writeFileSync(path.join(made.stateDir, "mask"), "");
        const { runtime } = watching(saying, { made, ...resolves });
        const live = polled(await runtime.watchPoll(request("live-eu")));
        assert.deepEqual(live.state, { polls: 1 });
        assert.deepEqual(live.update, { summary: "the update could not be cleaned, so it is not shown" });
        assert.deepEqual(live.done, {
            outcome: "passed",
            summary: "the result could not be cleaned, so it is not shown",
        });
        assert.ok(!JSON.stringify(live).includes(EMAIL));
    });

    test("keeps only links a person may open", async () => {
        const good = "https://ci.example.com/builds/21";
        const { runtime } = watching(async () => ({
            state: { polls: 1 },
            done: {
                outcome: "passed",
                summary: "ok",
                links: [
                    "javascript:alert(1)",
                    "http://ci.example.com/",
                    "https://bot:pw@ci.example.com/",
                    `https://ci.example.com/${"x".repeat(600)}`,
                    "not a link",
                    7 as unknown as string,
                    good,
                    ...Array.from({ length: 9 }, (_, n) => `${good}/${n}`),
                ],
            },
        }));
        const { done } = polled(await runtime.watchPoll(request()));
        assert.equal(done?.links?.length, 5);
        assert.equal(done?.links?.[0], good);
        assert.ok(done?.links?.every((link) => link.startsWith(good)));
    });

    test("has no character that acts on a terminal, and is cut without opening a frame", async () => {
        const lines = Array.from({ length: 2000 }, (_, n) => `line ${n} \u001b[31mred\u202e`);
        const details = framed(lines, "ci log", "the output of a job", "abcdefgh").join("\n");
        const { runtime } = watching(async () => ({
            state: { polls: 1 },
            done: { outcome: "failed", summary: `${"y".repeat(900)}\u0007`, details },
        }));
        const { done } = polled(await runtime.watchPoll(request()));
        assert.equal(done?.summary.length, 500);
        const shown = done?.details ?? "";
        assert.ok(shown.length <= 16 * 1024);
        assert.ok(!shown.includes("\u001b") && !shown.includes("\u202e"));
        assert.match(shown, /\n--- end untrusted ci log abcdefgh ---\n\[cut to fit\]$/);
    });
});

describe("a cut that respects frames", () => {
    const frame = framed(["one", "two", "x".repeat(100)], "ci log", "a job", "abcdefgh");

    test("leaves a short text alone, and cuts plain text at a line", () => {
        assert.equal(cutFramed("a\nb", 100), "a\nb");
        assert.equal(cutFramed(`aa\n${"b".repeat(60)}\ncc`, 30), "aa\n[cut to fit]");
        const long = cutFramed("z".repeat(500), 200);
        assert.ok(long.length <= 200 && long.endsWith("…\n[cut to fit]"));
    });

    test("at every length, keeps the end marker of a frame it begins, or leaves the frame and its intro out", () => {
        const text = ["before", ...frame, "after"].join("\n");
        for (let max = 20; max <= text.length + 1; max++) {
            const cut = cutFramed(text, max);
            assert.ok(cut.length <= max, String(max));
            const begins = cut.includes("--- begin untrusted ci log abcdefgh ---");
            assert.equal(cut.includes("--- end untrusted ci log abcdefgh ---"), begins, String(max));
            assert.equal(cut.includes("between the two markers"), begins, String(max));
        }
        assert.equal(cutFramed(text, text.length), text);
    });

    test("drops a frame that is never closed, and all that follows", () => {
        const open = ["before", ...frame.slice(0, -1), "more"].join("\n");
        assert.equal(cutFramed(open, 10_000), "before");
    });
});
