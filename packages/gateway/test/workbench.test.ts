// Approvals in the workbench, from end to end: a real MCP client and the gateway's server linked in memory, a real P-256 key
// registered in the state folder, and a page that writes answer files. What must hold: a yes runs the call only when the
// gateway itself verified a passkey assertion over the challenge it made, and everything else leaves the question waiting.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
    chmodSync,
    existsSync,
    linkSync,
    readdirSync,
    readFileSync,
    statSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { privateDirIn, replacePrivateFile } from "@clawdbuilder/jig-policy";
import { WORKBENCH_APPROVALS } from "@clawdbuilder/jig-protocol";
import type { ConnectorModule } from "@clawdbuilder/jig-protocol";
import { PasskeyStore, passkeysFile } from "@clawdbuilder/jig-runtime";
import { choose, connect, ERAS, newOrders, ordersConnector, run, TOKEN, world, write } from "./support.ts";
import type { World } from "./support.ts";
import { openWorkbench, Passkey, until, watched } from "./workbench-support.ts";
import type { Faults } from "./workbench-support.ts";

async function setUp(options: Parameters<World["gateway"]>[0] = {}, bench: { register?: boolean } = {}) {
    const made = world();
    const orders = newOrders();
    const gateway = await made.gateway({ connectors: [ordersConnector(orders)], ...options });
    const page = openWorkbench(made, bench);
    return { made, orders, gateway, page };
}

/** A process id that no process has: the one of a program that ran and ended. */
const deadPid = (): number => spawnSync(process.execPath, ["-e", "0"]).pid;

const mode = (file: string): number => statSync(file).mode & 0o777;
const empty = (folder: string): boolean => !existsSync(folder) || readdirSync(folder).length === 0;

for (const era of ERAS) {
    describe(`a client on ${era}`, () => {
        test('with no form asks in the workbench while it is open, and "Go ahead" with the passkey runs the call', async () => {
            const { made, orders, gateway, page } = await setUp();
            // The redactor knows the token once a tool has resolved it.
            await gateway.runtime.api.secrets.resolve("env:ORDERS_TOKEN");
            const { call } = await connect(gateway, { era });
            const pending = call("orders", write());
            const question = await page.question();
            assert.deepEqual(
                [question.version, question.gatewayPid, question.agent, question.cwd, question.tool, question.action],
                [1, process.pid, "test-agent", made.cwd, "orders", "update"],
            );
            assert.equal(question.environment, "staging");
            assert.equal(question.header, "orders · update · staging · write");
            assert.equal(question.summary, "update order ORD-1");
            assert.match(question.body ?? "", /token in the preview: /);
            assert.ok(!JSON.stringify(question).includes(TOKEN), "the question holds no secret");
            assert.deepEqual(question.choices, ["allow", "allow-session", "decline"]);
            const { passkey } = question;
            assert.deepEqual([passkey.rpId, passkey.origin], ["localhost", "http://localhost:4321"]);
            assert.deepEqual(passkey.credentialIds, [page.key.credentialId]);
            const [allow, session] = [passkey.challenges.allow, passkey.challenges["allow-session"]];
            assert.match(allow, /^[A-Za-z0-9_-]{43}$/);
            assert.match(session ?? "", /^[A-Za-z0-9_-]{43}$/);
            assert.notEqual(allow, session, "each yes has a challenge of its own");
            assert.equal(Date.parse(question.expiresAt) - Date.parse(question.askedAt), 10 * 60 * 1000);
            const file = path.join(page.questionsDir, `${question.id}.json`);
            assert.deepEqual([mode(file), mode(page.questionsDir), mode(page.answersDir)], [0o600, 0o700, 0o700]);
            assert.equal(orders.ran.length, 0, "nothing runs before the passkey");

            page.yes(question);
            assert.deepEqual(await pending, { text: "updated", isError: false });
            assert.equal(orders.ran[0]?.seen?.fingerprint, "ORD-1@1");
            const [record, ...rest] = made.records();
            assert.equal(rest.length, 0, "one call, one record");
            assert.deepEqual(
                [record?.decision, record?.approval, record?.answer, record?.outcome, record?.agent],
                ["ask", "workbench", "allow", "ok", "test-agent"],
            );
            assert.ok(empty(page.questionsDir) && empty(page.answersDir), "the files go when the question settles");
            const [used] = new PasskeyStore(passkeysFile(made.stateDir)).read().passkeys;
            assert.equal(used?.signCount, 1, "the counter was recorded");
            assert.ok(used?.lastUsedAt);
        });
    });
}

describe("a client with a form", () => {
    test("is asked in the workbench and not with the form while one is open", async () => {
        const { made, orders, gateway, page } = await setUp();
        const { call, asked } = await connect(gateway, { answer: () => choose("decline") });
        const pending = call("orders", write());
        page.yes(await page.question());
        assert.deepEqual(await pending, { text: "updated", isError: false });
        assert.equal(asked.length, 0);
        assert.equal(orders.ran.length, 1);
        assert.equal(made.records()[0]?.approval, "workbench");
    });

    test('remembers "Allow for this session" given with the passkey, but not for a call that asks every time', async () => {
        const { orders, gateway, page } = await setUp();
        const { call } = await connect(gateway);
        const first = call("orders", write("ORD-1"));
        page.yes(await page.question(), "allow-session");
        await first;
        const second = await call("orders", write("ORD-2"));
        assert.deepEqual(second, { text: "updated", isError: false });
        assert.deepEqual(page.questions(), [], "no question for the second call");
        assert.equal(orders.ran.length, 2);

        const purge = call("orders", { action: "purge", env: "staging", id: "ORD-1" });
        const question = await page.question();
        assert.deepEqual(
            question.choices,
            ["allow", "decline"],
            "a call that asks every time offers no session answer",
        );
        assert.deepEqual(Object.keys(question.passkey.challenges), ["allow"]);
        page.yes(question, "allow-session");
        assert.match((await page.problem(question)) ?? "", /did not offer|no passkey challenge/);
        page.yes(question);
        await purge;
        assert.equal(orders.ran.length, 3);
    });

    test('runs nothing on "Don\'t", which needs no passkey, and records it', async () => {
        const { made, orders, gateway, page } = await setUp();
        const { call } = await connect(gateway);
        const pending = call("orders", write());
        page.no(await page.question());
        const result = await pending;
        assert.equal(result.isError, true);
        assert.equal(orders.ran.length, 0);
        const record = made.records()[0];
        assert.deepEqual(
            [record?.approval, record?.answer, record?.errorKind, record?.outcome],
            ["workbench", "decline", "declined", "blocked"],
        );
        assert.ok(empty(page.questionsDir) && empty(page.answersDir));
    });

    test("is told, while it waits, that the question is in the workbench, and a cancelled call ends it", async () => {
        const { made, orders, gateway, page } = await setUp();
        const lines: string[] = [];
        const stop = new AbortController();
        const pending = run(gateway, "orders", write(), {
            canElicit: false,
            signal: stop.signal,
            progress: (text) => lines.push(text),
        });
        await page.question();
        assert.deepEqual(lines, ["Waiting for your answer in the Jig workbench."]);
        stop.abort();
        const result = await pending;
        assert.equal(result.isError, true);
        assert.equal(orders.ran.length, 0);
        assert.equal(made.records()[0]?.errorKind, "dismissed");
        assert.deepEqual(page.questions(), []);
    });
});

describe("an answer the gateway does not accept", () => {
    test("is refused with a reason written into the question, and the question keeps waiting", async () => {
        const { made, orders, gateway, page } = await setUp();
        // The key was used before: its counter stands at 5.
        new PasskeyStore(passkeysFile(made.stateDir)).recordUse(
            page.key.stored().fingerprint,
            5,
            "2026-12-02T10:00:00.000Z",
        );
        page.key.counter = 5;
        const stranger = new Passkey();
        const { call } = await connect(gateway);
        const pending = watched(call("orders", write()));
        const q = await page.question();
        const allow = q.passkey.challenges.allow;
        const other = q.passkey.challenges["allow-session"] as string;
        const sign = (faults?: Faults, challenge = allow) => page.key.assert(challenge, faults);
        const yes = (assertion: unknown, extra: Record<string, unknown> = {}) =>
            page.answer(q, { ...page.answered(q, "allow", { assertion }), ...extra });
        const attempts: Array<[string, () => void, RegExp]> = [
            ["a page at another origin", () => yes(sign({ origin: "http://localhost:4322" })), /another page/],
            ["the challenge of the other yes", () => yes(sign({}, other)), /different question/],
            ["no user verification", () => yes(sign({ flags: 0x01 })), /check who you are/],
            ["no user presence", () => yes(sign({ flags: 0x04 })), /was present/],
            ["a ceremony that is not a get", () => yes(sign({ type: "webauthn.create" })), /could not be verified/],
            ["a key that is not registered", () => yes(stranger.assert(allow)), /not one this question was sent for/],
            ["a bad signature", () => yes(sign({ badSignature: true })), /signature could not be verified/],
            ["a counter that did not go up", () => yes(sign({ counter: 3 })), /counter went backwards/],
            ["a field the answer should not have", () => yes(sign(), { extra: true }), /answer had a field/],
            [
                "a field the passkey answer should not have",
                () => yes({ ...sign(), extra: true }),
                /passkey answer had a field/,
            ],
            ["a yes with no passkey", () => page.answer(q, page.answered(q, "allow")), /without a passkey/],
            [
                "a decline that carries a passkey",
                () => page.answer(q, page.answered(q, "decline", { assertion: sign() })),
                /decline came with/,
            ],
            ["another question's id", () => yes(sign(), { id: randomUUID() }), /another question/],
            ["a choice the question did not offer", () => yes(sign(), { choice: "look" }), /did not offer/],
            ["a version that is not 1", () => yes(sign(), { version: 2 }), /version/],
            ["no time", () => yes(sign(), { answeredAt: "later" }), /did not say when/],
            ["a field of the wrong type", () => yes({ ...sign(), signature: 5 }), /form the gateway reads/],
            [
                "a field that is too long",
                () => yes({ ...sign(), clientDataJSON: "A".repeat(9000) }),
                /form the gateway reads/,
            ],
            ["text that is not JSON", () => page.answer(q, "{nope"), /could not be read/],
            ["an array", () => page.answer(q, "[]"), /could not be read/],
            ["a file that is too big", () => page.plant(q, "big"), /is too big/],
            ["a file that others can write", () => page.plant(q, "loose"), /can be written by other users/],
            ["a link", () => page.plant(q, "link"), /is a link/],
        ];
        for (const [name, send, why] of attempts) {
            send();
            const problem = (await page.problem(q)) ?? "";
            assert.match(problem, why, name);
            assert.match(
                problem,
                /^[^\n]{1,200} Nothing was approved\.$/,
                `${name}: one short sentence for the person`,
            );
            assert.equal(pending.settled, false, `${name}: the question keeps waiting`);
            assert.equal(orders.ran.length, 0, `${name}: nothing runs`);
        }
        assert.equal(page.questions().length, 1);
        page.yes(q);
        assert.deepEqual(await pending.promise, { text: "updated", isError: false });
        assert.equal(orders.ran.length, 1);
        assert.equal(made.records().length, 1, "the refused answers made no record: the call has one");
        const [used] = new PasskeyStore(passkeysFile(made.stateDir)).read().passkeys;
        assert.equal(used?.signCount, page.key.counter);
    });

    test("is refused when the key was taken out of the registry meanwhile", async () => {
        const { made, orders, gateway, page } = await setUp();
        const second = new Passkey();
        const store = new PasskeyStore(passkeysFile(made.stateDir));
        store.add(second.stored());
        const { call } = await connect(gateway);
        const pending = watched(call("orders", write()));
        const q = await page.question();
        assert.deepEqual(q.passkey.credentialIds, [page.key.credentialId, second.credentialId]);
        store.remove(second.stored().fingerprint);
        page.answer(q, page.answered(q, "allow", { assertion: second.assert(q.passkey.challenges.allow) }));
        assert.match((await page.problem(q)) ?? "", /not registered/);
        assert.equal(pending.settled, false);
        page.yes(q);
        await pending.promise;
        assert.equal(orders.ran.length, 1);
    });

    test("is refused when something changed the question the person read, and the question is put back", async () => {
        const { orders, gateway, page } = await setUp();
        const { call } = await connect(gateway);
        const pending = watched(call("orders", write()));
        const q = await page.question();
        const file = path.join(page.questionsDir, `${q.id}.json`);
        writeFileSync(file, readFileSync(file, "utf8").replace("update order ORD-1", "read order ORD-1"));
        page.yes(q);
        assert.match((await page.problem(q)) ?? "", /changed by something else/);
        assert.equal(page.questions()[0]?.summary, "update order ORD-1");
        assert.equal(pending.settled, false);
        page.yes(q);
        await pending.promise;
        assert.equal(orders.ran.length, 1);
    });

    test("does nothing when it is written again after the question settled, or for another question", async () => {
        const { made, orders, gateway, page } = await setUp();
        const { call } = await connect(gateway);
        const first = call("orders", write());
        const q = await page.question();
        page.yes(q);
        await first;
        // The same file, whole, once more: nobody waits for it.
        page.answer(q, page.answered(q, "allow", { assertion: page.key.assert(q.passkey.challenges.allow) }));
        await new Promise((resolve) => setTimeout(resolve, 1500));
        assert.equal(orders.ran.length, 1);
        assert.equal(made.records().length, 1);

        // The same call asked again is a new question with new challenges: an old assertion does not answer it.
        const again = watched(call("orders", write()));
        const next = await until(() => page.questions().find((asked) => asked.id !== q.id), "the second question");
        assert.notEqual(next.passkey.challenges.allow, q.passkey.challenges.allow);
        page.answer(next, page.answered(next, "allow", { assertion: page.key.assert(q.passkey.challenges.allow) }));
        assert.match((await page.problem(next)) ?? "", /different question/);
        assert.equal(again.settled, false);
        page.no(next);
        await again.promise;
        assert.equal(orders.ran.length, 1);
    });
});

describe("an answer that is still being put in place", () => {
    test("is not used up while the file has two names, and is taken once it has one", async () => {
        const { orders, gateway, page } = await setUp();
        const { call } = await connect(gateway);
        const pending = watched(call("orders", write()));
        const q = await page.question();
        // `jig ui` writes a temporary file, links it to the answer's name, and only then removes the temporary name.
        const temporary = path.join(path.dirname(page.answersDir), `${q.id}.partial`);
        const answer = page.answered(q, "allow", { assertion: page.key.assert(q.passkey.challenges.allow) });
        writeFileSync(temporary, JSON.stringify(answer), { mode: 0o600 });
        const final = path.join(page.answersDir, `${q.id}.json`);
        linkSync(temporary, final);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        assert.equal(pending.settled, false, "the answer is not read while it has two names");
        assert.ok(existsSync(final), "and it is not deleted");
        assert.equal(page.questions()[0]?.problem, undefined, "and no problem is written");
        unlinkSync(temporary);
        assert.deepEqual(await pending.promise, { text: "updated", isError: false });
        assert.equal(orders.ran.length, 1);
        assert.ok(empty(page.questionsDir) && empty(page.answersDir));
    });
});

describe("a question that nobody answers", () => {
    test("expires, refuses, and leaves no file", async () => {
        const { made, orders, gateway, page } = await setUp({ approvalTtlMs: 200 });
        const { call } = await connect(gateway);
        const result = await call("orders", write());
        assert.equal(result.isError, true);
        assert.match(result.text, /in time/);
        assert.equal(orders.ran.length, 0);
        const record = made.records()[0];
        assert.deepEqual([record?.errorKind, record?.approval], ["expired", undefined]);
        assert.deepEqual(page.questions(), []);
    });

    test("is removed, with its answer, when the gateway stops", async () => {
        const { made, orders, gateway, page } = await setUp();
        const { call } = await connect(gateway);
        const pending = watched(call("orders", write()));
        const q = await page.question();
        page.no(q); // an answer that nobody has taken yet when the gateway stops
        await gateway.stop();
        assert.equal((await pending.promise).isError, true);
        assert.equal(orders.ran.length, 0);
        assert.ok(empty(page.questionsDir) && empty(page.answersDir));
        assert.ok(made.records().length <= 1);
    });

    test("at most twenty wait at once; the next call asks the usual way, which a client with no form cannot", async () => {
        const { gateway, page } = await setUp();
        const { call } = await connect(gateway);
        const waiting = Array.from({ length: 20 }, (_, index) => watched(call("orders", write(`ORD-${index}`))));
        await until(() => (page.questions().length === 20 ? true : undefined), "twenty questions");
        const extra = await call("orders", write("ORD-X"));
        assert.equal(extra.isError, true);
        assert.match(extra.text, /no screen/);
        assert.equal(page.questions().length, 20);
        await gateway.stop();
        await Promise.all(waiting.map((one) => one.promise));
        assert.deepEqual(page.questions(), []);
    });
});

describe("a workbench that goes away", () => {
    test("hands the question to the form for a client that has one", async () => {
        const { made, orders, gateway, page } = await setUp();
        const { call, asked } = await connect(gateway, { answer: () => choose("allow") });
        const pending = call("orders", write());
        await page.question();
        page.close();
        assert.deepEqual(await pending, { text: "updated", isError: false });
        assert.equal(asked.length, 1);
        assert.equal(orders.ran.length, 1);
        assert.deepEqual([made.records()[0]?.approval, made.records().length], ["form", 1]);
        assert.deepEqual(page.questions(), []);
    });

    test("refuses for a client that has none, also when it moved to another address", async () => {
        const { made, orders, gateway, page } = await setUp();
        const { call } = await connect(gateway);
        const pending = call("orders", write());
        await page.question();
        page.open({ origin: "http://localhost:5555" });
        const result = await pending;
        assert.equal(result.isError, true);
        assert.match(result.text, /the workbench closed before the question was answered/);
        assert.equal(orders.ran.length, 0);
        assert.equal(made.records()[0]?.errorKind, "no-screen");
        assert.deepEqual(page.questions(), []);
    });
});

describe("with no workbench to ask in", () => {
    const cases: Array<
        [string, (page: ReturnType<typeof openWorkbench>, made: World) => void, Parameters<World["gateway"]>[0]?]
    > = [
        ["none is open", (page) => page.close()],
        ["its process is gone", (page) => page.open({ pid: deadPid() })],
        ["its address is not http on localhost", (page) => page.open({ origin: "http://127.0.0.1:4321" })],
        ["its address is a different scheme", (page) => page.open({ origin: "https://localhost:4321" })],
        ["its address has a port too big", (page) => page.open({ origin: "http://localhost:99999" })],
        ["its file is of another version", (page) => page.open({ version: 2 })],
        ["its file names no process", (page) => page.open({ pid: "1" })],
        ["its file can be written by others", (page) => chmodSync(page.presence, 0o666)],
        [
            "the passkey was never confirmed",
            (_, made) => {
                const file = passkeysFile(made.stateDir);
                const text = readFileSync(file, "utf8");
                writeFileSync(file, text.replace(/"confirmedAt": "[^"]*",?/, ""));
            },
        ],
        ["the gateway is set not to use it", () => undefined, { workbenchApproval: false }],
    ];
    for (const [name, change, options] of cases) {
        test(`asks with the form as before when ${name}`, async () => {
            const { made, orders, gateway, page } = await setUp(options);
            change(page, made);
            const { call, asked } = await connect(gateway, { answer: () => choose("allow") });
            assert.deepEqual(await call("orders", write()), { text: "updated", isError: false });
            assert.equal(asked.length, 1);
            assert.equal(orders.ran.length, 1);
            assert.equal(made.records()[0]?.approval, "form");
            assert.ok(!existsSync(page.questionsDir) || empty(page.questionsDir), "no question was written");
        });
    }

    test("asks with the form as before when no passkey is registered", async () => {
        const { made, gateway, page } = await setUp({}, { register: false });
        const { call, asked } = await connect(gateway, { answer: () => choose("allow") });
        assert.deepEqual(await call("orders", write()), { text: "updated", isError: false });
        assert.equal(asked.length, 1);
        assert.equal(made.records()[0]?.approval, "form");
        assert.ok(!existsSync(page.questionsDir));
    });

    test("still refuses a client with no form", async () => {
        const { made, orders, gateway, page } = await setUp({}, { register: false });
        const { call } = await connect(gateway);
        assert.match((await call("orders", write())).text, /no screen/);
        page.close();
        assert.match((await call("orders", write())).text, /no screen/);
        assert.equal(orders.ran.length, 0);
        assert.deepEqual(
            made.records().map((record) => record.errorKind),
            ["no-screen", "no-screen"],
        );
    });
});

describe("the question file", () => {
    function wordy(): ConnectorModule {
        return {
            name: "docs",
            version: "1.0.0",
            tools: [
                {
                    tool: "docs",
                    plugin: "docs",
                    label: "Docs",
                    description: "Writes the docs.",
                    input: { type: "object", properties: {}, additionalProperties: false },
                    classify: () => ({ action: "update", environment: "staging", effect: "write" }),
                    async preview() {
                        return {
                            summary: "update the docs",
                            body: "+ one more line of the change\n".repeat(150_000),
                            format: "diff",
                            fingerprint: "d1",
                        };
                    },
                    async execute() {
                        return { text: "updated" };
                    },
                },
            ],
        };
    }

    test("cuts a body that is too long, says so, and still answers", async () => {
        const { made, gateway, page } = await setUp({ connectors: [wordy()] });
        const { call } = await connect(gateway);
        const pending = call("docs", {});
        const q = await page.question();
        const file = path.join(page.questionsDir, `${q.id}.json`);
        assert.ok(statSync(file).size <= WORKBENCH_APPROVALS.questionMaxBytes);
        assert.equal(q.header, "docs · update · staging · write");
        assert.equal(q.summary, "update the docs");
        assert.equal(q.format, "diff");
        assert.ok(q.body?.startsWith("+ one more line of the change\n"));
        assert.match(q.body ?? "", /was too long to show here, and was cut\.\)$/);
        assert.equal(JSON.stringify(q).includes("html"), false);
        page.yes(q);
        assert.deepEqual(await pending, { text: "updated", isError: false });
        assert.equal(made.records()[0]?.approval, "workbench");
    });

    test("of a gateway that is gone is removed when the next question is asked, and no other file is", async () => {
        const { made, gateway, page } = await setUp();
        privateDirIn(made.stateDir, "approvals", "questions");
        privateDirIn(made.stateDir, "approvals", "answers");
        const [gone, alive] = [randomUUID(), randomUUID()];
        const asked = (id: string, pid: number) =>
            replacePrivateFile(path.join(page.questionsDir, `${id}.json`), JSON.stringify({ gatewayPid: pid }));
        asked(gone, deadPid());
        asked(alive, process.pid);
        replacePrivateFile(path.join(page.answersDir, `${gone}.json`), "{}");
        replacePrivateFile(path.join(page.questionsDir, "notes.json"), "{}");
        const { call } = await connect(gateway);
        const pending = call("orders", write());
        const q = await until(() => page.questions().find((one) => one.tool === "orders"), "the question");
        assert.equal(existsSync(path.join(page.questionsDir, `${gone}.json`)), false);
        assert.equal(existsSync(path.join(page.answersDir, `${gone}.json`)), false);
        assert.ok(existsSync(path.join(page.questionsDir, `${alive}.json`)), "a question of a running gateway stays");
        assert.ok(existsSync(path.join(page.questionsDir, "notes.json")), "what is not a question stays");
        page.no(q);
        await pending;
    });
});
