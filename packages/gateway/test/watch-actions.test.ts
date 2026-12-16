// The `jig` tool's actions on watches: an agent sees and changes those of its own session and its ticket, and nothing of
// anyone else's, by whatever id it gives.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Gateway } from "@clawdbuilder/jig-gateway";
import type { WatchBackend, WatchInfo } from "@clawdbuilder/jig-protocol";
import { ordersConnector, run, status, TOKEN, world } from "./support.ts";

const SESSION = "session-1";
const id = (first: string): string => `${first}-5f8a-4c1e-9d6b-1f0a2b3c4d5e`;
const MINE = id("0c4f3b8e");
const TICKETS = id("1d5f4c9f");
const THEIRS = id("2e6a5dab");

const watch = (over: Partial<WatchInfo> = {}): WatchInfo => ({
    id: MINE,
    kind: "ops-ci",
    plugin: "ops",
    tool: "ci",
    environment: "external",
    title: "pull request #12 of orders-api",
    status: "open",
    startedAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:05:00.000Z",
    timeoutAt: "2026-12-01T11:00:00.000Z",
    polls: 3,
    errors: 0,
    lastPollAt: "2026-12-01T10:05:00.000Z",
    sessionId: SESSION,
    ...over,
});

const ended = (over: Partial<WatchInfo> = {}): WatchInfo =>
    watch({
        status: "done",
        endedAt: new Date(Date.now() + 60_000).toISOString(),
        result: {
            outcome: "failed",
            summary: "2 checks failed",
            details: "unit: 1 test failed",
            links: ["https://ci.example.com/7"],
        },
        ...over,
    });

const paused = (over: Partial<WatchInfo> = {}): WatchInfo =>
    watch({
        status: "paused",
        paused: { code: "locked", reason: "the secret store is locked" },
        ...over,
    } as Partial<WatchInfo>);

/** A place with these watches, and the ids it was asked to change. */
function keeping(watches: WatchInfo[], more: Partial<WatchBackend> = {}) {
    const changed: string[] = [];
    const backend: WatchBackend = {
        start: () => Promise.reject(new Error("not asked here")),
        list: async () => watches,
        get: async (wanted) => watches.find((one) => one.id === wanted),
        stop: async (wanted) => changed.push(`stop ${wanted}`) > 0,
        resume: async (wanted) => changed.push(`resume ${wanted}`) > 0,
        ...more,
    };
    return { backend, changed };
}

async function gatewayWith(watches: WatchInfo[], more: Partial<WatchBackend> = {}) {
    const made = world();
    const { backend, changed } = keeping(watches, more);
    const gateway = await made.gateway({ connectors: [ordersConnector()], sessionId: SESSION, watches: backend });
    return { made, gateway, changed };
}

const act = (gateway: Gateway, args: Record<string, unknown>) => run(gateway, "jig", args);

describe("a gateway with no place for watches", () => {
    test("has a jig tool with status alone, and says nothing of watches", async () => {
        const gateway = await world().gateway({ connectors: [ordersConnector()] });
        const tool = gateway.runtime.tools.get("jig");
        assert.ok(tool);
        assert.deepEqual((tool.input.properties as { action: { enum: string[] } }).action.enum, ["status"]);
        assert.match((await act(gateway, { action: "watches" })).text, /jig has one action/);
        assert.doesNotMatch(await status(gateway), /Watches/);
    });
});

describe("what each action is judged as", () => {
    test("looking is a local read, and changing a local write", async () => {
        const { gateway } = await gatewayWith([watch()]);
        const tool = gateway.runtime.tools.get("jig");
        const said = (input: Record<string, unknown>) => tool?.classify(input, "/");
        assert.deepEqual(said({ action: "watches" }), { action: "watches", environment: "local", effect: "read" });
        for (const [action, effect] of [
            ["watch_show", "read"],
            ["watch_stop", "write"],
            ["watch_resume", "write"],
        ]) {
            assert.deepEqual(said({ action, watch_id: MINE }), { action, environment: "local", effect });
        }
    });

    test("a wrong call is refused in words, and changes nothing", async () => {
        const { gateway, changed } = await gatewayWith([watch()]);
        for (const [args, why] of [
            [{ action: "stop" }, /action must be one of status, watches, watch_show, watch_stop, watch_resume/],
            [{ action: "watch_stop" }, /watch_stop needs watch_id/],
            [{ action: "watch_stop", watch_id: MINE.slice(0, 7) }, /at least its first 8 characters/],
            [{ action: "watch_stop", watch_id: "../../../etc" }, /needs watch_id/],
            [{ action: "watch_stop", watch_id: MINE, status: "open" }, /takes no status/],
            [{ action: "watches", watch_id: MINE }, /takes no watch_id/],
            [{ action: "watches", status: "gone" }, /status must be one of open, paused, done/],
        ] as const) {
            const result = await act(gateway, args);
            assert.equal(result.isError, true, JSON.stringify(args));
            assert.match(result.text, why);
        }
        assert.deepEqual(changed, []);
    });
});

describe("whose watches", () => {
    const all = () => [
        watch(),
        watch({ id: TICKETS, sessionId: "an earlier one", ticket: "ABC-12", title: "branch abc-12" }),
        watch({ id: THEIRS, sessionId: "another", ticket: "XYZ-9", title: "branch xyz-9" }),
    ];

    test("a session with no ticket has its own only", async () => {
        const { gateway } = await gatewayWith(all());
        const { text } = await act(gateway, { action: "watches" });
        assert.match(text, /^Watches of this session: 1$/m);
        assert.match(text, /- 0c4f3b8e pull request #12 of orders-api \(external\): open, polled 3 times/);
        assert.doesNotMatch(text, /abc-12|xyz-9/);
    });

    test("and those of its ticket once it works on one, however the key is written", async () => {
        const { gateway } = await gatewayWith(all());
        gateway.runtime.api.setTicket("abc-12");
        const { text } = await act(gateway, { action: "watches" });
        assert.match(text, /^Watches of this session and of ABC-12: 2$/m);
        assert.match(text, /branch abc-12/);
        assert.doesNotMatch(text, /xyz-9/);
    });

    test("another's is neither shown, stopped nor resumed, and is not described", async () => {
        const { gateway, changed } = await gatewayWith(all());
        for (const action of ["watch_show", "watch_stop", "watch_resume"]) {
            for (const watch_id of [THEIRS, THEIRS.slice(0, 8)]) {
                const result = await act(gateway, { action, watch_id });
                assert.equal(result.isError, true);
                assert.match(result.text, /belongs to another ticket or another session/);
                assert.doesNotMatch(result.text, /xyz/i);
            }
        }
        assert.deepEqual(changed, []);
    });

    test("a watch with no session and no ticket is nobody's", async () => {
        const { sessionId: _, ...nobody } = watch();
        const { gateway } = await gatewayWith([nobody]);
        assert.match((await act(gateway, { action: "watches" })).text, /^No watches of this session\.$/);
    });
});

describe("what is shown", () => {
    test("a list by status, and how each goes or ended", async () => {
        const { gateway } = await gatewayWith([
            watch({ errors: 2, lastError: "the CI server did not answer" }),
            ended({ id: TICKETS }),
            paused({ id: THEIRS }),
            watch({ id: id("4a8c7fdd"), polls: 1 }),
        ]);
        const { text } = await act(gateway, { action: "watches" });
        assert.match(text, /0c4f3b8e .*open, .*the last poll failed: the CI server did not answer/);
        assert.match(text, /1d5f4c9f .*failed: 2 checks failed/);
        assert.match(text, /2e6a5dab .*paused \(locked\): the secret store is locked/);
        assert.match(text, /4a8c7fdd .*open, polled once at 2026-12-01/);
        const done = await act(gateway, { action: "watches", status: "done" });
        assert.match(done.text, /^Watches of this session: 1$/m);
        assert.match((await act(gateway, { action: "watches", status: "open" })).text, /: 2$/m);
    });

    test("one watch with its details and links, and what to do about a paused one", async () => {
        const { gateway } = await gatewayWith([ended(), paused({ id: THEIRS })]);
        const { text } = await act(gateway, { action: "watch_show", watch_id: MINE.slice(0, 8).toUpperCase() });
        assert.match(text, new RegExp(`^Watch ${MINE}: pull request #12 of orders-api$`, "m"));
        assert.match(text, /unit: 1 test failed/);
        assert.match(text, /https:\/\/ci\.example\.com\/7/);
        assert.match((await act(gateway, { action: "watch_show", watch_id: THEIRS })).text, /use watch_resume/);
    });

    test("a watch that woke its run says so", async () => {
        const { gateway } = await gatewayWith([
            ended({
                wake: {
                    at: "2026-12-01T10:06:00.000Z",
                    status: "woken",
                    runId: "4a8c7fdd-1111-4222-8333-444455556666",
                },
            }),
        ]);
        const { text } = await act(gateway, { action: "watch_show", watch_id: MINE.slice(0, 8) });
        assert.match(text, /^Wake: woken run 4a8c7fdd$/m);
        const refused = await gatewayWith([
            ended({ wake: { at: "2026-12-01T10:06:00.000Z", status: "refused", reason: "ticket-busy" } }),
        ]);
        assert.match(
            (await act(refused.gateway, { action: "watch_show", watch_id: MINE.slice(0, 8) })).text,
            /^Wake: refused \(ticket-busy\)$/m,
        );
    });

    test("what a watch says goes through the same cleaning as every result", async () => {
        const { gateway } = await gatewayWith([ended({ result: { outcome: "failed", summary: `said ${TOKEN}` } })]);
        await gateway.runtime.api.secrets.resolve("env:ORDERS_TOKEN");
        assert.doesNotMatch((await act(gateway, { action: "watches" })).text, new RegExp(TOKEN));
    });

    test("that nothing polls an open watch, when its place says so", async () => {
        const problem = () => "no Jig daemon runs, so nothing is polled until `jig daemon start`";
        const open = await gatewayWith([watch()], { problem });
        for (const args of [{ action: "watches" }, { action: "watch_show", watch_id: MINE }, { action: "status" }]) {
            assert.match((await act(open.gateway, args)).text, /no Jig daemon runs/, args.action);
        }
        const over = await gatewayWith([ended()], { problem });
        assert.doesNotMatch((await act(over.gateway, { action: "watches" })).text, /no Jig daemon runs/);
    });
});

describe("changing one", () => {
    test("stops an open one and resumes a paused one, by its whole id", async () => {
        const { gateway, changed } = await gatewayWith([watch(), paused({ id: TICKETS })]);
        assert.match(
            (await act(gateway, { action: "watch_stop", watch_id: "0c4f3b8e" })).text,
            /^Stopped watch 0c4f3b8e-/,
        );
        assert.match(
            (await act(gateway, { action: "watch_resume", watch_id: "1d5f4c9f" })).text,
            /^Resumed watch 1d5f4c9f-/,
        );
        assert.deepEqual(changed, [`stop ${MINE}`, `resume ${TICKETS}`]);
    });

    test("says that nothing was changed when it has ended, is not paused, or someone was faster", async () => {
        const { gateway, changed } = await gatewayWith([watch(), ended({ id: TICKETS })]);
        const said = async (action: string, watch_id: string) => (await act(gateway, { action, watch_id })).text;
        assert.match(await said("watch_stop", TICKETS), /^Nothing was changed: .* has ended, failed: 2 checks failed/);
        assert.match(await said("watch_resume", TICKETS), /^Nothing was changed: .* has ended/);
        assert.match(await said("watch_resume", MINE), /^Nothing was changed: .* is not paused/);
        assert.deepEqual(changed, []);
        const late = await gatewayWith([watch()], { stop: async () => false });
        assert.match((await act(late.gateway, { action: "watch_stop", watch_id: MINE })).text, /^Nothing was changed/);
    });

    test("an id that names two watches changes neither, and one that names none says so", async () => {
        const twin = MINE.replace("5f8a", "6f8a");
        const { gateway, changed } = await gatewayWith([watch(), watch({ id: twin })]);
        assert.match(
            (await act(gateway, { action: "watch_stop", watch_id: "0c4f3b8e" })).text,
            /names 2 watches: .*6f8a/,
        );
        assert.match((await act(gateway, { action: "watch_stop", watch_id: THEIRS })).text, /there is no watch/);
        assert.deepEqual(changed, []);
    });

    test("with no daemon the reason reaches the agent as an error", async () => {
        const { gateway } = await gatewayWith([watch()], {
            stop: () => Promise.reject(new Error("no Jig daemon runs, and it is what keeps watches")),
        });
        const result = await act(gateway, { action: "watch_stop", watch_id: MINE });
        assert.equal(result.isError, true);
        assert.match(result.text, /no Jig daemon runs/);
    });
});

describe("jig status", () => {
    test("counts the session's watches, and those that ended since it began", async () => {
        const { gateway } = await gatewayWith([
            watch(),
            paused({ id: TICKETS }),
            ended({ id: THEIRS }),
            ended({ id: id("3f7b6ebc"), endedAt: "2020-01-01T00:00:00.000Z" }),
        ]);
        assert.match(
            await status(gateway),
            /^Watches: 1 open, 1 paused, 1 ended since the start of this session — run `jig` action `watches`$/m,
        );
    });

    test("says nothing when there is nothing to look at, and is readable when the watches are not", async () => {
        const old = await gatewayWith([ended({ endedAt: "2020-01-01T00:00:00.000Z" })]);
        assert.doesNotMatch(await status(old.gateway), /Watches/);
        const broken = await gatewayWith([], { list: () => Promise.reject(new Error("a bad folder")) });
        assert.match(await status(broken.gateway), /^Watches: they cannot be read now$/m);
    });
});
