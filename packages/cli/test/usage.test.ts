// `jig usage`: a month of turn records added up per model, agent, session, day and ticket, with cached tokens kept apart;
// the JSON the workbench shares; and only the month's day files read. The import is in usage-import.test.ts.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { turnRecord, writeRecord } from "@clawdbuilder/jig-policy";
import { readMonth } from "../src/index.ts";
import { machine, NOW } from "./support.ts";
import type { Machine } from "./support.ts";

const RUN = "0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e";

interface Turn {
    day: string;
    session: string;
    agent?: string;
    model: string;
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
    cacheWrite1h?: number;
    cost?: number;
    costFrom?: "agent" | "prices";
    priced?: false;
    messageId?: string;
    runTotal?: true;
    env?: NodeJS.ProcessEnv;
}

function turn(m: Machine, spec: Turn): void {
    const { day, env = {}, ...rest } = spec;
    const time = new Date(`${day}T12:00:00.000Z`);
    const line = turnRecord({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, ...rest }, time, env);
    writeRecord(line, time, { JIG_STATE_DIR: m.stateDir });
}

/** March: a Claude Code session with 5-minute and 1-hour cache writes, an OpenCode and a Pi one, a daemon run counted twice
 *  over; and one turn in February. */
function filled(): Machine {
    const m = machine();
    turn(m, {
        day: "2026-03-01",
        session: "s-a",
        agent: "claude-code",
        model: "us.anthropic.claude-sonnet-5-5-v1:0",
        input: 1_000_000,
        output: 100_000,
        cacheRead: 4_000_000,
        cacheWrite: 1_000_000,
        cacheWrite1h: 500_000,
        cost: 6.65,
        costFrom: "prices",
        messageId: "m1",
    });
    // The same message, written twice: counted once.
    turn(m, {
        day: "2026-03-01",
        session: "s-a",
        agent: "claude-code",
        model: "us.anthropic.claude-sonnet-5-5-v1:0",
        input: 1_000_000,
        output: 100_000,
        cacheRead: 4_000_000,
        cacheWrite: 1_000_000,
        cacheWrite1h: 500_000,
        cost: 6.65,
        costFrom: "prices",
        messageId: "m1",
    });
    turn(m, {
        day: "2026-03-02",
        session: "s-b",
        agent: "opencode",
        model: "claude-opus-5-5",
        input: 100_000,
        output: 50_000,
        cacheRead: 200_000,
        cost: 1.5,
        costFrom: "agent",
        messageId: "o1",
    });
    turn(m, {
        day: "2026-03-02",
        session: "s-c",
        agent: "pi",
        model: "acme-model-1",
        input: 1000,
        output: 500,
        costFrom: "prices",
        priced: false,
    });
    const run = { JIG_RUN_ID: RUN, JIG_TICKET: "orders-12" };
    turn(m, {
        day: "2026-03-03",
        session: "s-d",
        agent: "claude-code",
        model: "claude-sonnet-5-5",
        input: 1_000_000,
        cost: 2,
        costFrom: "prices",
        messageId: "d1",
        env: run,
    });
    // What the daemon wrote for the whole run: the same money as the line above.
    turn(m, {
        day: "2026-03-03",
        session: "s-d",
        agent: "claude-code",
        model: "claude-sonnet-5-5",
        input: 1_000_000,
        cost: 2.05,
        costFrom: "agent",
        runTotal: true,
        env: run,
    });
    turn(m, {
        day: "2026-02-28",
        session: "s-e",
        agent: "claude-code",
        model: "claude-opus-5-5",
        input: 1_000_000,
        cost: 4,
        costFrom: "prices",
        messageId: "e1",
    });
    return m;
}

const usage = (m: Machine, ...argv: string[]) => m.run(["usage", ...argv]);

// ---- the report ---------------------------------------------------------------------------------------------------------

describe("jig usage", () => {
    test("the month so far: total, by model, by agent and the sessions, cached and not cached apart", async () => {
        const m = filled();
        const { code, stdout, stderr } = await usage(m);
        assert.equal(code, 0, stderr);
        assert.match(stdout, /^Usage for 2026-03 \(UTC\)\./);
        for (const heading of ["Total: 4 turns in 4 sessions", "By model", "By agent", "Sessions, dearest first"]) {
            assert.ok(stdout.includes(heading), heading);
        }
        assert.ok(!stdout.includes("By day") && !stdout.includes("By ticket"));
        const line = (start: string): string[] => {
            const found = stdout.split("\n").find((text) => text.trim().startsWith(start));
            assert.ok(found, `no line starts with ${start}`);
            return found.trim().split(/\s{2,}/);
        };
        // A model's id as the agent wrote it is the model it is: Bedrock's name and the plain name are one row.
        assert.deepEqual(line("claude-sonnet-5-5"), [
            "claude-sonnet-5-5",
            "2,000,000",
            "1,000,000",
            "4,000,000",
            "100,000",
            "7,100,000",
            "57.1%",
            "$8.65",
        ]);
        assert.deepEqual(line("claude-opus-5-5"), [
            "claude-opus-5-5",
            "100,000",
            "0",
            "200,000",
            "50,000",
            "350,000",
            "66.7%",
            "$1.50",
        ]);
        // The total heads the tables: input, cache write, cache read, output, total, cache hit, cost.
        assert.deepEqual(
            stdout
                .split("\n")
                .find((text) => /^\s+input\s+cache write/.test(text))
                ?.trim()
                .split(/\s{2,}/),
            ["input", "cache write", "cache read", "output", "total", "cache hit", "cost"],
        );
        assert.deepEqual(line("2,101,000"), [
            "2,101,000",
            "1,000,000",
            "4,200,000",
            "150,500",
            "7,451,500",
            "57.5%",
            "$10.15*",
        ]);
        // The dearest session first, with its ticket and times.
        assert.deepEqual(line("s-a"), [
            "s-a",
            "claude-code",
            "-",
            "2026-03-01 12:00",
            "2026-03-01 12:00",
            "1,000,000",
            "1,000,000",
            "4,000,000",
            "100,000",
            "6,100,000",
            "66.7%",
            "$6.65",
        ]);
        assert.deepEqual(line("s-d").slice(0, 3), ["s-d", "claude-code", "ORDERS-12"]);
        // A model with no price is marked and named, and its cost is not guessed.
        assert.deepEqual(line("acme-model-1").slice(-1), ["$0.00*"]);
        assert.match(stdout, /\* 1 turn without a price, so the cost leaves them out: acme-model-1\./);
    });

    test("the report as JSON is what the workbench shows: a message counted once, a daemon's run total left out", async () => {
        const m = filled();
        const { code, json } = await usage(m, "--format", "json");
        assert.equal(code, 0);
        const report = json();
        assert.equal(report.schema, 1);
        assert.equal(report.month, "2026-03");
        assert.deepEqual(
            {
                ...report.total,
                cost: Number(report.total.cost.toFixed(6)),
                cacheHitPct: Number(report.total.cacheHitPct.toFixed(2)),
            },
            {
                turns: 4,
                input: 2_101_000,
                cacheWrite: 1_000_000,
                cacheWrite1h: 500_000,
                cacheRead: 4_200_000,
                output: 150_500,
                tokens: 7_451_500,
                cacheHitPct: 57.53,
                cost: 10.15,
                unpriced: 1,
            },
        );
        assert.deepEqual(
            report.byModel.map((row: any) => [row.key, row.cost, row.unpriced]),
            [
                ["claude-sonnet-5-5", 8.65, 0],
                ["claude-opus-5-5", 1.5, 0],
                ["acme-model-1", 0, 1],
            ],
        );
        assert.deepEqual(
            report.byAgent.map((row: any) => row.key),
            ["claude-code", "opencode", "pi"],
        );
        assert.deepEqual(
            report.byDay.map((row: any) => row.key),
            ["2026-03-01", "2026-03-02", "2026-03-03"],
        );
        assert.deepEqual(
            report.byTicket.map((row: any) => [row.key, row.cost]),
            [["ORDERS-12", 2]],
        );
        assert.deepEqual(report.unpricedModels, ["acme-model-1"]);
        assert.deepEqual([report.sessions, report.skippedLines, report.skippedFiles], [4, 0, 0]);
        // --json is the same.
        assert.deepEqual((await usage(m, "--json")).json(), report);
    });

    test("--month reads another month, and the current month is the one of now", async () => {
        const m = filled();
        const feb = (await usage(m, "--month", "2026-02", "--format", "json")).json();
        assert.equal(feb.total.cost, 4);
        assert.deepEqual(
            feb.byModel.map((row: any) => row.key),
            ["claude-opus-5-5"],
        );
        const empty = await usage(m, "--month", "2026-01");
        assert.equal(empty.code, 0);
        assert.match(empty.stdout, /^No usage is recorded for 2026-01\./);
        assert.equal((await usage(m, "--month", "2026-01", "--json")).json().total.turns, 0);
    });

    test("--by gives one cut under the total", async () => {
        const m = filled();
        const day = (await usage(m, "--by", "day")).stdout;
        assert.ok(
            day.includes("By day") &&
                day.includes("2026-03-02") &&
                !day.includes("By model") &&
                !day.includes("By agent"),
        );
        const ticket = (await usage(m, "--by", "ticket")).stdout;
        assert.ok(ticket.includes("By ticket") && ticket.includes("ORDERS-12") && !ticket.includes("By day"));
        const none = (await usage(m, "--by", "ticket", "--month", "2026-02")).stdout;
        assert.match(none, /No turn names a ticket/);
        assert.ok(!none.includes("By ticket"));
        const model = (await usage(m, "--by", "model")).stdout;
        assert.ok(model.includes("By model") && !model.includes("By agent") && !model.includes("Sessions"));
        const sessions = (await usage(m, "--by", "session")).stdout;
        assert.ok(
            sessions.includes("By session, dearest first") &&
                sessions.includes("s-c") &&
                !sessions.includes("By model"),
        );
    });

    test("the default view lists the ten dearest sessions, and says how many there are", async () => {
        const m = machine();
        for (let index = 1; index <= 12; index++) {
            turn(m, {
                day: "2026-03-01",
                session: `s-${String(index).padStart(2, "0")}`,
                agent: "pi",
                model: "claude-sonnet-5-5",
                input: index * 1_000_000,
                costFrom: "prices",
                cost: index * 2,
            });
        }
        const text = (await usage(m)).stdout;
        assert.ok(text.includes("Top 10 of 12 sessions, dearest first"));
        assert.ok(text.includes("s-12") && text.includes("s-03") && !text.includes("s-02"));
        const all = (await usage(m, "--by", "session")).stdout;
        assert.ok(all.includes("s-01") && !all.includes("not listed"));
        const json = (await usage(m, "--json")).json();
        assert.equal(json.sessions, 12);
    });

    test("--agent and --session leave out the turns of others", async () => {
        const m = filled();
        const opencode = (await usage(m, "--agent", "opencode", "--json")).json();
        assert.deepEqual(
            [opencode.total.turns, opencode.total.cost, opencode.byAgent.map((row: any) => row.key)],
            [1, 1.5, ["opencode"]],
        );
        const session = (await usage(m, "--session", "s-a", "--json")).json();
        assert.deepEqual([session.total.turns, session.total.cost, session.sessions], [1, 6.65, 1]);
        const nobody = (await usage(m, "--agent", "nobody", "--json")).json();
        assert.equal(nobody.total.turns, 0);
    });

    test("a daemon's run total is the whole of a run that has no line for each message", async () => {
        const m = machine();
        const run = { JIG_RUN_ID: RUN, JIG_TICKET: "orders-12" };
        turn(m, {
            day: "2026-03-03",
            session: "s-d",
            agent: "claude-code",
            model: "claude-sonnet-5-5",
            input: 1_000_000,
            cost: 2.05,
            costFrom: "agent",
            runTotal: true,
            env: run,
        });
        const report = (await usage(m, "--json")).json();
        assert.deepEqual([report.total.turns, report.total.cost, report.byTicket[0]?.key], [1, 2.05, "ORDERS-12"]);
    });

    test('turns that name no agent are "unknown", and an agent named like a property of every object stays a name', async () => {
        const m = machine();
        turn(m, {
            day: "2026-03-01",
            session: "s1",
            model: "claude-sonnet-5-5",
            input: 1_000_000,
            cost: 2,
            costFrom: "prices",
        });
        turn(m, {
            day: "2026-03-01",
            session: "s2",
            agent: "__proto__",
            model: "claude-sonnet-5-5",
            input: 1_000_000,
            cost: 2,
            costFrom: "prices",
        });
        const report = (await usage(m, "--json")).json();
        assert.deepEqual(report.byAgent.map((row: any) => row.key).sort(), ["__proto__", "unknown"]);
    });

    test("a price from jig.json counts: a model Jig has none for, and a better price for one it has", async () => {
        const m = filled();
        m.settings({
            usage: {
                prices: {
                    "acme-model-1": { input: 1000, output: 2000 },
                    "claude-opus-5-5": { input: 100, output: 100 },
                },
            },
        });
        const report = (await usage(m, "--json")).json();
        const acme = report.byModel.find((row: any) => row.key === "acme-model-1");
        // 1,000 input at 1000 dollars and 500 output at 2000, per million.
        assert.deepEqual([acme.cost, acme.unpriced], [2, 0]);
        assert.deepEqual(report.unpricedModels, []);
        // The agent's own cost for OpenCode's turn stays what it said, whatever the table says.
        assert.equal(report.byModel.find((row: any) => row.key === "claude-opus-5-5").cost, 1.5);
    });

    test("a price that is not a price is said, on standard error, and the rest is read", async () => {
        const m = filled();
        m.settings({ usage: { prices: { "acme-model-1": { input: -1, output: "free" } } } });
        const { code, stderr, json } = await usage(m, "--json");
        assert.equal(code, 0);
        assert.match(stderr, /jig\.json: usage\.prices\.acme-model-1\.input/);
        assert.equal(json().total.turns, 4);
    });

    test("reads only the month's day files: a file of another month that cannot be read is never opened", async () => {
        const m = filled();
        const records = path.join(m.stateDir, "records");
        mkdirSync(path.join(records, "2026-04-02.jsonl"));
        writeFileSync(path.join(records, "2025-12-31.jsonl"), "this is not a record\n");
        const clean = (await usage(m, "--json")).json();
        assert.deepEqual([clean.skippedLines, clean.skippedFiles], [0, 0]);
        // In the month, the same things are counted and said.
        mkdirSync(path.join(records, "2026-03-09.jsonl"));
        writeFileSync(path.join(records, "2026-03-10.jsonl"), 'this is not a record\n{"kind":"turn"\n');
        const dirty = await usage(m, "--json");
        assert.deepEqual([dirty.json().skippedLines, dirty.json().skippedFiles], [2, 1]);
        assert.match(dirty.stderr, /2 lines that are not records and 1 file that could not be read were skipped/);
        assert.equal(dirty.json().total.turns, 4);
    });

    test("the month reader opens day files by name, and a leap day is a day", () => {
        const m = machine();
        turn(m, { day: "2028-02-29", session: "s1", agent: "pi", model: "claude-sonnet-5-5", input: 1 });
        turn(m, { day: "2028-03-01", session: "s2", agent: "pi", model: "claude-sonnet-5-5", input: 1 });
        const read = readMonth(m.stateDir, "2028-02");
        assert.deepEqual(
            read.records.map((record) => record.session),
            ["s1"],
        );
        assert.deepEqual(readdirSync(path.join(m.stateDir, "records")), ["2028-02-29.jsonl", "2028-03-01.jsonl"]);
        assert.throws(() => readMonth(m.stateDir, "2028-13"), RangeError);
    });

    test("a flag that is not right is a usage error", async () => {
        const m = filled();
        for (const [argv, message] of [
            [["--month", "2026-3"], /--month must be written YYYY-MM/],
            [["--month", "2026-13"], /--month must be written YYYY-MM/],
            [["--by", "colour"], /--by must be one of model, agent, session, day, ticket/],
            [["--format", "xml"], /--format must be one of table, json/],
            [["--format", "table", "--json"], /--json does not go with --format table/],
            [["--since", "2026-03-01"], /--since is for `jig-v2 usage import claude-code`/],
            [["--yes"], /--yes is for `jig-v2 usage import claude-code`/],
            [["export"], /unknown argument "export"/],
            [["import"], /name the agent/],
            [["import", "pi"], /there is no import for "pi"/],
            [["import", "claude-code", "--by", "model"], /--by does not go with import/],
            [["import", "claude-code", "--since", "2026-02-30"], /--since must be a day written YYYY-MM-DD/],
            [["import", "claude-code", "extra"], /unexpected argument "extra"/],
        ] as const) {
            const result = await usage(m, ...argv);
            assert.equal(result.code, 2, argv.join(" "));
            assert.match(result.stderr, message, argv.join(" "));
            assert.equal(result.stdout, "");
        }
    });

    test("is in the help of jig and has its own", async () => {
        const m = machine();
        assert.match((await m.run(["help"])).stdout, /^ {2}usage {9}What the agents cost in a month/m);
        const help = (await m.run(["usage", "--help"])).stdout;
        assert.match(help, /^Usage: jig-v2 usage \[--month <YYYY-MM>\]/);
        assert.equal((await m.run(["help", "usage"])).stdout, help);
        for (const flag of [
            "--month",
            "--by",
            "--agent",
            "--session",
            "--format",
            "--claude-config-dir",
            "--since",
            "--yes",
        ]) {
            assert.ok(help.includes(flag), flag);
        }
    });
});

describe("the workbench's source", () => {
    test("gives the report that `jig usage --json` prints, from the same files and prices", async () => {
        const m = filled();
        m.settings({ usage: { prices: { "acme-model-1": { input: 1000, output: 2000 } } } });
        const { createUiSource } = await import("../src/ui-source.ts");
        const { createContext } = await import("../src/context.ts");
        const ui = await import("@clawdbuilder/jig-ui");
        const ctx = createContext({ env: m.env, cwd: m.cwd, adapters: m.adapters(), now: () => NOW }, undefined);
        const source = createUiSource(ctx, ui);
        const asked = await source.usage?.("2026-03");
        assert.deepEqual(asked, (await usage(m, "--json")).json());
        assert.equal(asked?.byModel.find((row) => row.key === "acme-model-1")?.cost, 2);
        assert.equal((await source.usage?.("2026-04"))?.total.turns, 0);
    });
});
