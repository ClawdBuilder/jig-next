// `jig-gateway --watch` as the daemon meets it: lines in, lines out. Most of it runs in this process over streams of the
// test; what only a program shows (its real standard output, its exit) is checked by starting one.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import { runWatchMain, WATCH_AGENT } from "@clawdbuilder/jig-gateway";
import type { WatchMainExtra } from "@clawdbuilder/jig-gateway";
import { MAX_WATCH_LINE_BYTES, WATCH_PROTOCOL } from "@clawdbuilder/jig-protocol";
import type { ConnectorModule, WatchKind } from "@clawdbuilder/jig-protocol";
import { COMPANY, TOKEN, world } from "./support.ts";
import type { World } from "./support.ts";

const WATCH = "0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e";
const OTHER = "1d5f4c9f-6a9b-4d2f-8e7c-2a1b3c4d5e6f";
const INDEX = path.resolve(import.meta.dirname, "../src/index.ts");

type Line = Record<string, unknown> & { reply?: Record<string, unknown> };

function importer(poll: WatchKind<{ env: string }, unknown>["poll"]): ConnectorModule {
    return {
        name: "importer",
        version: "1.0.0",
        tools: [],
        register: (api) =>
            api.watches.registerKind({
                kind: "orders-import",
                plugin: "importer",
                intervalMs: 10_000,
                tool: "orders",
                parseSpec(raw) {
                    const env = (raw as { env?: unknown } | null)?.env;
                    if (typeof env !== "string") throw new TypeError("env must be a name");
                    return { env };
                },
                environment: (spec) => spec.env,
                describe: () => "an import",
                poll,
            }),
    };
}

/** The lines a stream gives, one at a time. */
function reader(stream: NodeJS.ReadableStream) {
    const lines: Line[] = [];
    const waiting: Array<(line: Line) => void> = [];
    let held = "";
    stream.setEncoding("utf8");
    stream.on("data", (text: string) => {
        held += text;
        for (let at = held.indexOf("\n"); at >= 0; at = held.indexOf("\n")) {
            const line = JSON.parse(held.slice(0, at)) as Line;
            held = held.slice(at + 1);
            const next = waiting.shift();
            if (next === undefined) lines.push(line);
            else next(line);
        }
    });
    return {
        next: (): Promise<Line> => {
            const line = lines.shift();
            return line === undefined ? new Promise((resolve) => waiting.push(resolve)) : Promise.resolve(line);
        },
        left: () => lines,
    };
}

/** The program in this process, with the streams of a child. */
async function start(t: TestContext, made: World, extra: WatchMainExtra) {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const argv = ["--watch", "--config-dir", made.configDir];
    const ended = runWatchMain(argv, { stdin, stdout, env: made.env, stateDir: made.stateDir, ...extra });
    t.after(async () => {
        stdin.end();
        await ended;
    });
    const { next, left } = reader(stdout);
    const hello = await next();
    const send = (value: unknown) => stdin.write(typeof value === "string" ? value : `${JSON.stringify(value)}\n`);
    const poll = (id: string, watchId = WATCH, more: object = {}) =>
        send({ op: "poll", id, watchId, request: { kind: "orders-import", spec: { env: "staging" }, ...more } });
    return { hello, next, left, send, poll, stdin, ended };
}

const counting = () =>
    importer(async (_spec, state) => ({ state: { polls: ((state as Line)?.polls as number) + 1 || 1 } }));

describe("jig-gateway --watch", () => {
    test("says hello once its connectors have loaded: the protocol, the folder of the settings, the kinds", async (t) => {
        const made = world();
        const { hello } = await start(t, made, { connectors: [counting()] });
        assert.deepEqual(Object.keys(hello).sort(), ["configDir", "kinds", "notes", "op", "version", "watchProtocol"]);
        assert.deepEqual([hello.op, hello.watchProtocol, hello.configDir], ["hello", WATCH_PROTOCOL, made.configDir]);
        assert.deepEqual(hello.kinds, [
            { kind: "orders-import", plugin: "importer", tool: "orders", intervalMs: 10_000 },
        ]);
        assert.deepEqual(hello.notes, []);
    });

    test("checks a watch, polls it, and gives the state back for the next poll", async (t) => {
        const child = await start(t, world(), { connectors: [counting()] });
        child.send({ op: "validate", id: "a", request: { kind: "orders-import", spec: { env: "staging", x: 1 } } });
        const checked = await child.next();
        assert.deepEqual([checked.op, checked.id, checked.reply?.ok], ["result", "a", true]);
        assert.deepEqual(checked.reply?.spec, { env: "staging" });
        child.poll("b");
        const first = await child.next();
        assert.deepEqual([first.id, first.reply?.ok, first.reply?.state], ["b", true, { polls: 1 }]);
        child.poll("c", WATCH, { state: first.reply?.state });
        assert.deepEqual((await child.next()).reply?.state, { polls: 2 });
        child.poll("d", WATCH, { kind: "other" });
        const unknown = await child.next();
        assert.deepEqual([unknown.reply?.ok, unknown.reply?.code], [false, "unknown-kind"]);
    });

    test("polls one watch once at a time, and others beside it; a cancelled poll is answered", async (t) => {
        const waits = importer(() => new Promise(() => {}));
        const child = await start(t, world(), { connectors: [waits] });
        child.poll("a");
        child.poll("b");
        assert.deepEqual(await child.next(), {
            op: "error",
            id: "b",
            code: "busy",
            message: "the watch is being polled, or too many requests are open",
        });
        child.poll("a", OTHER);
        assert.equal((await child.next()).code, "busy", "an id in use is not taken again");
        child.poll("c", OTHER);
        child.send({ op: "cancel", id: "a" });
        const cancelled = await child.next();
        assert.deepEqual([cancelled.id, cancelled.reply?.code], ["a", "cancelled"]);
        child.poll("d");
        child.send({ op: "cancel", id: "d" });
        assert.equal((await child.next()).id, "d", "the watch can be polled again");
    });

    test("ends on shutdown and when its input ends, also while a poll is open, and answers nothing more", async (t) => {
        const signals: AbortSignal[] = [];
        const waits = () =>
            importer((_spec, _state, signal) => {
                signals.push(signal);
                return new Promise(() => {});
            });
        for (const end of ["shutdown", "input"]) {
            const child = await start(t, world(), { connectors: [waits()] });
            child.poll("a");
            if (end === "shutdown") child.send({ op: "shutdown" });
            else child.stdin.end();
            assert.equal(await child.ended, 0);
            assert.deepEqual(child.left(), []);
        }
        assert.ok(signals.every((signal) => signal.aborted));
    });

    test("answers a line it cannot use and goes on, and passes over one that is too long", async (t) => {
        const child = await start(t, world(), { connectors: [counting()] });
        const request = { kind: "orders-import", spec: { env: "staging" } };
        const cases: Array<[unknown, string | undefined]> = [
            ["{ not json\n", undefined],
            [[], undefined],
            [{ op: "validate", request }, undefined],
            [{ op: "validate", id: "../x", request }, undefined],
            [{ op: "validate", id: "a" }, "a"],
            [{ op: "poll", id: "a", watchId: "../runs", request }, "a"],
            [{ op: "run", id: "a", request }, "a"],
        ];
        for (const [line, id] of cases) {
            child.send(line);
            const reply = await child.next();
            assert.deepEqual([reply.op, reply.id, reply.code], ["error", id, "not-understood"], JSON.stringify(line));
        }
        child.send(`{"op":"validate","pad":"${"x".repeat(MAX_WATCH_LINE_BYTES)}"}\n\n`);
        assert.equal((await child.next()).code, "too-large");
        child.poll("z");
        assert.equal((await child.next()).id, "z");
    });

    test("records a refused watch as the watch's, polled by jig-watch", async (t) => {
        const made = world({
            extends: "./company.json",
            rules: [{ tool: "orders", action: "watch", environment: "staging", decision: "ask" }],
        });
        const child = await start(t, made, { connectors: [counting()] });
        child.poll("a", WATCH, { labels: { sessionId: "session-9", ticket: "ABC-1" } });
        assert.equal((await child.next()).reply?.code, "denied");
        const [record] = made.records();
        assert.deepEqual(
            [record?.session, record?.ticket, record?.agent, record?.action],
            ["session-9", "ABC-1", WATCH_AGENT, "watch"],
        );
    });
});

describe("settings that change under it", () => {
    const edits: Array<[string, (made: World) => void]> = [
        ["jig.json", (made) => made.settings({ extends: "./company.json", rules: [] })],
        [
            "the file it extends",
            (made) =>
                writeFileSync(path.join(made.configDir, "company.json"), JSON.stringify({ ...COMPANY, rules: [] })),
        ],
        ["a file that is gone", (made) => rmSync(path.join(made.configDir, "company.json"))],
    ];
    for (const [what, change] of edits) {
        test(`end it, with every open request told to ask again: ${what}`, async (t) => {
            const made = world();
            let polling = (): void => {};
            const started = new Promise<void>((resolve) => {
                polling = resolve;
            });
            const waits = importer(() => {
                polling();
                return new Promise(() => {});
            });
            const child = await start(t, made, { connectors: [waits] });
            child.poll("a");
            await started;
            change(made);
            child.poll("b", OTHER);
            assert.deepEqual(await child.next(), { op: "restart", id: "a", reason: "config" });
            assert.deepEqual(await child.next(), { op: "restart", id: "b", reason: "config" });
            assert.equal(await child.ended, 0);
            assert.deepEqual(child.left(), []);
        });
    }

    test("an extended file that was missing at the start and is there now is a change", async (t) => {
        const made = world({ extends: "./later.json" });
        const child = await start(t, made, { connectors: [counting()] });
        child.poll("a");
        assert.equal((await child.next()).op, "result", "nothing changed yet");
        writeFileSync(path.join(made.configDir, "later.json"), JSON.stringify(COMPANY));
        child.poll("b");
        assert.equal((await child.next()).op, "restart");
    });
});

/** A connector as a file, whose code tightens the rules, adds a kind and prints where it must not. */
const COMPANY_CONNECTOR = `
console.log("loading");
process.stdout.write("more");
export default {
    name: "company", version: "1.0.0", tools: [],
    register(api) {
        api.gates.register({ name: "freeze", plugin: "company", check: (call) =>
            call.environment === "live-eu" ? { decision: "deny", reason: "change freeze" } : undefined });
        api.watches.registerKind({
            kind: "company-import", plugin: "company", intervalMs: 5000, tool: "company",
            parseSpec: (raw) => ({ env: String(raw.env) }), environment: (spec) => spec.env, describe: () => "import",
            poll: async () => {
                console.log("polling");
                return { state: {}, update: { summary: "with " + (await api.secrets.resolve("env:ORDERS_TOKEN")) } };
            },
        });
    },
};
`;

describe("the connectors section", () => {
    test("is loaded from the folder of the settings: a company's gate and kinds hold for a poll", async (t) => {
        const made = world({ extends: "./company.json", connectors: { company: "./company.mjs", gone: "./gone.mjs" } });
        writeFileSync(
            path.join(made.configDir, "company.mjs"),
            COMPANY_CONNECTOR.replace(/^(console|process).*$/gm, ""),
        );
        // The poller's own folder is never where a connector is looked for.
        mkdirSync(path.join(made.stateDir, "daemon"), { recursive: true });
        writeFileSync(path.join(made.stateDir, "daemon", "gone.mjs"), COMPANY_CONNECTOR.replace('"company"', '"gone"'));
        const child = await start(t, made, { connectors: [counting()] });
        const kinds = child.hello.kinds as Array<{ kind: string }>;
        assert.deepEqual(
            kinds.map(({ kind }) => kind),
            ["orders-import", "company-import"],
        );
        assert.match(String((child.hello.notes as string[])[0]), /gone\.mjs did not load/);
        child.poll("a", WATCH, { spec: { env: "live-eu" } });
        const held = await child.next();
        assert.equal(held.reply?.code, "denied");
        assert.match(String(held.reply?.message), /change freeze/);
    });

    test("a connector of it cannot take the gateway's own name", async (t) => {
        const made = world({ extends: "./company.json", connectors: { jig: "./jig.mjs" } });
        writeFileSync(
            path.join(made.configDir, "jig.mjs"),
            'export default { name: "jig", version: "1.0.0", tools: [] };\n',
        );
        const child = await start(t, made, {});
        assert.match(String((child.hello.notes as string[])[0]), /connector jig did not start/);
    });
});

test("as a program: only its own lines are on standard output, no secret in them, and it ends with status 0", async () => {
    const made = world({ extends: "./company.json", connectors: { company: "./company.mjs" } });
    writeFileSync(path.join(made.configDir, "company.mjs"), COMPANY_CONNECTOR);
    const program = `import { runWatchMain } from ${JSON.stringify(INDEX)}; process.exit(await runWatchMain(process.argv.slice(1)));`;
    const args = ["--input-type=module", "-e", program, "--", "--watch", "--config-dir", made.configDir];
    const child = spawn(process.execPath, args, {
        cwd: made.cwd,
        env: { ...made.env, JIG_STATE_DIR: made.stateDir },
        stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (text) => {
        stderr += String(text);
    });
    const ended = new Promise((resolve) => child.on("close", resolve));
    const { next, left } = reader(child.stdout);
    assert.equal((await next()).op, "hello");
    const request = { kind: "company-import", spec: { env: "staging" } };
    child.stdin.write(`${JSON.stringify({ op: "poll", id: "a", watchId: WATCH, request })}\n`);
    const polled = await next();
    assert.equal(polled.reply?.ok, true);
    assert.ok(!JSON.stringify(polled).includes(TOKEN));
    child.stdin.write(`${JSON.stringify({ op: "shutdown" })}\n`);
    assert.equal(await ended, 0, stderr);
    assert.deepEqual(left(), []);
    assert.equal(stderr, "");
});

test("a program that cannot start prints nothing and says so with its status", async () => {
    const stdout = new PassThrough();
    const made = world();
    const status = await runWatchMain(["--watch", "--no-such-flag"], {
        stdin: new PassThrough(),
        stdout,
        env: made.env,
        stateDir: made.stateDir,
    });
    assert.equal(status, 1);
    assert.equal(stdout.read(), null);
});
