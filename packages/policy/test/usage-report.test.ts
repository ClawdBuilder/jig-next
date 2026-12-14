// A month of turn records added up: by model, agent, day, ticket and session, with cached and uncached tokens apart.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { aggregateUsage, daysOfMonth, monthOf, priceTable, turnRecord, turnsToCount } from "@clawdbuilder/jig-policy";
import type { RecordLine, TurnInput } from "@clawdbuilder/jig-policy";

const table = priceTable();
const RUN = "0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e";

function turn(at: string, input: Partial<TurnInput> = {}, env: NodeJS.ProcessEnv = {}): RecordLine {
    return turnRecord(
        {
            session: "s1",
            model: "claude-sonnet-5-5",
            input: 1000,
            output: 100,
            cacheRead: 0,
            cacheWrite: 0,
            cost: 0.003,
            ...input,
        },
        new Date(at),
        env,
    );
}

describe("a month", () => {
    test("is a calendar month in UTC", () => {
        assert.equal(monthOf(new Date("2026-12-31T23:59:59.999Z")), "2026-12");
        assert.equal(daysOfMonth("2026-02").length, 28);
        assert.equal(daysOfMonth("2028-02").length, 29);
        assert.equal(daysOfMonth("2026-12")[30], "2026-12-31");
        assert.throws(() => daysOfMonth("2026-13"), RangeError);
        assert.throws(() => daysOfMonth("26-12"), RangeError);
    });
});

describe("adding up turns", () => {
    const records: RecordLine[] = [
        turn("2026-12-01T10:00:00Z", {
            agent: "claude-code",
            input: 10,
            output: 20,
            cacheRead: 1000,
            cacheWrite: 500,
            cacheWrite1h: 100,
            cost: 1,
        }),
        turn("2026-12-01T11:00:00Z", {
            agent: "claude-code",
            input: 30,
            output: 40,
            cacheRead: 3000,
            cacheWrite: 0,
            cost: 2,
        }),
        turn("2026-12-02T09:00:00Z", {
            agent: "pi",
            session: "s2",
            model: "claude-opus-5-5",
            input: 100,
            output: 50,
            cost: 4,
            ticket: "ORDERS-1",
        }),
        turn("2026-11-30T23:00:00Z", { agent: "pi", session: "s2", cost: 100 }),
        turn("2027-01-01T00:00:00Z", { agent: "pi", session: "s2", cost: 100 }),
    ];
    const report = aggregateUsage(records, { month: "2026-12", table });

    test("keeps cached and uncached tokens apart, and leaves out other months", () => {
        assert.deepEqual(
            { ...report.total, cost: Number(report.total.cost.toFixed(6)) },
            {
                turns: 3,
                input: 140,
                cacheWrite: 500,
                cacheWrite1h: 100,
                cacheRead: 4000,
                output: 110,
                tokens: 140 + 500 + 4000 + 110,
                cacheHitPct: (4000 / (140 + 4000 + 500)) * 100,
                cost: 7,
                unpriced: 0,
            },
        );
    });

    test("cuts by model, agent, day and ticket, dearest first, days in order", () => {
        assert.deepEqual(
            report.byModel.map((row) => [row.key, row.cost]),
            [
                ["claude-opus-5-5", 4],
                ["claude-sonnet-5-5", 3],
            ],
        );
        assert.deepEqual(
            report.byAgent.map((row) => [row.key, row.turns, row.cost]),
            [
                ["pi", 1, 4],
                ["claude-code", 2, 3],
            ],
        );
        assert.deepEqual(
            report.byDay.map((row) => row.key),
            ["2026-12-01", "2026-12-02"],
        );
        assert.deepEqual(
            report.byTicket.map((row) => [row.key, row.cost]),
            [["ORDERS-1", 4]],
        );
    });

    test("lists sessions with their first and last time, agent, ticket and models", () => {
        assert.equal(report.sessions, 2);
        const [first, second] = report.bySession;
        assert.equal(first?.key, "s2");
        assert.equal(first?.agent, "pi");
        assert.equal(first?.ticket, "ORDERS-1");
        assert.deepEqual(first?.models, ["claude-opus-5-5"]);
        assert.equal(second?.first, "2026-12-01T10:00:00.000Z");
        assert.equal(second?.last, "2026-12-01T11:00:00.000Z");
        assert.deepEqual(second?.models, ["claude-sonnet-5-5"]);
    });

    test("shows only as many sessions as asked, and says how many there are", () => {
        const few = aggregateUsage(records, { month: "2026-12", table, maxSessions: 1 });
        assert.equal(few.bySession.length, 1);
        assert.equal(few.sessions, 2);
    });

    test("an empty month has no hit rate rather than a division by zero", () => {
        const none = aggregateUsage([], { month: "2026-12", table });
        assert.equal(none.total.cacheHitPct, null);
        assert.equal(none.total.turns, 0);
        assert.deepEqual(none.byModel, []);
    });

    test("a turn with no agent is counted under unknown", () => {
        const odd = aggregateUsage([turn("2026-12-03T00:00:00Z")], { month: "2026-12", table });
        assert.deepEqual(
            odd.byAgent.map((row) => row.key),
            ["unknown"],
        );
    });

    test("ignores other kinds of record and turns whose numbers are not numbers", () => {
        const decision = { kind: "decision", time: "2026-12-01T00:00:00Z" } as unknown as RecordLine;
        const bad = { ...turn("2026-12-01T00:00:00Z"), input: "x", cost: Number.NaN } as unknown as RecordLine;
        const read = aggregateUsage([decision, bad], { month: "2026-12", table });
        assert.equal(read.total.turns, 1);
        assert.equal(read.total.input, 0);
        assert.equal(read.total.cost, 0);
    });
});

describe("turns with no price", () => {
    const unknown = turn("2026-12-01T10:00:00Z", { model: "acme-model-1", cost: 0, priced: false, input: 500 });

    test("are counted, their cost is missing and the model is named", () => {
        const report = aggregateUsage([unknown], { month: "2026-12", table });
        assert.equal(report.total.unpriced, 1);
        assert.equal(report.total.input, 500);
        assert.equal(report.total.cost, 0);
        assert.deepEqual(report.unpricedModels, ["acme-model-1"]);
    });

    test("are priced after all once the person gives the model a price", () => {
        const priced = priceTable({ "acme-model-1": { input: 2, output: 8 } });
        const report = aggregateUsage([unknown], { month: "2026-12", table: priced });
        assert.equal(report.total.unpriced, 0);
        assert.equal(report.total.cost, 0.001 + 0.0008);
        assert.deepEqual(report.unpricedModels, []);
    });

    test("a model has one row whatever its provider calls it, once its price is known", () => {
        const names = [
            "claude-sonnet-5-5",
            "us.anthropic.claude-sonnet-5-5-v1:0",
            "anthropic/claude-sonnet-5-5[1m]",
            "Acme-Model",
        ];
        const lines = names.map((model, index) => turn(`2026-12-01T10:00:0${index}Z`, { model }));
        const report = aggregateUsage(lines, { month: "2026-12", table });
        assert.deepEqual(
            report.byModel.map((row) => [row.key, row.turns]),
            [
                ["claude-sonnet-5-5", 3],
                ["Acme-Model", 1],
            ],
        );
    });

    test("a turn the agent priced at 0 is free, not unpriced", () => {
        const free = turn("2026-12-01T10:00:00Z", { model: "acme-model-1", cost: 0 });
        assert.equal(aggregateUsage([free], { month: "2026-12", table }).total.unpriced, 0);
    });
});

describe("counting each message once", () => {
    test("a message written twice counts once, as its later line", () => {
        const a = turn("2026-12-01T10:00:00Z", { agent: "claude-code", messageId: "msg_1", output: 5, cost: 1 });
        const b = turn("2026-12-01T10:00:01Z", { agent: "claude-code", messageId: "msg_1", output: 9, cost: 2 });
        const other = turn("2026-12-01T10:00:02Z", { agent: "claude-code", messageId: "msg_2", output: 1, cost: 4 });
        const report = aggregateUsage([a, b, other], { month: "2026-12", table });
        assert.equal(report.total.turns, 2);
        assert.equal(report.total.output, 10);
        assert.equal(report.total.cost, 6);
    });

    test("the same id in another session or agent is another message", () => {
        const lines = [
            turn("2026-12-01T10:00:00Z", { agent: "claude-code", messageId: "msg_1" }),
            turn("2026-12-01T10:00:00Z", { agent: "claude-code", session: "other", messageId: "msg_1" }),
            turn("2026-12-01T10:00:00Z", { agent: "opencode", messageId: "msg_1" }),
        ];
        assert.equal(turnsToCount(lines).length, 3);
    });

    test("a run's total is left out when its session has a line for each message, and kept when it has none", () => {
        const total = turn(
            "2026-12-01T12:00:00Z",
            { agent: "claude-code", session: "run-s", cost: 9, runTotal: true },
            { JIG_RUN_ID: RUN },
        );
        const messages = [
            turn(
                "2026-12-01T10:00:00Z",
                { agent: "claude-code", session: "run-s", messageId: "m1", cost: 2 },
                { JIG_RUN_ID: RUN },
            ),
            turn(
                "2026-12-01T11:00:00Z",
                { agent: "claude-code", session: "run-s", messageId: "m2", cost: 3 },
                { JIG_RUN_ID: RUN },
            ),
        ];
        const both = aggregateUsage([...messages, total], { month: "2026-12", table });
        assert.equal(both.total.cost, 5);
        assert.equal(both.total.turns, 2);
        const alone = aggregateUsage([total], { month: "2026-12", table });
        assert.equal(alone.total.cost, 9);
        assert.equal(alone.total.turns, 1);
    });

    test("a run's total is also left out when only the run id says it is the same work", () => {
        const total = turn(
            "2026-12-01T12:00:00Z",
            { agent: "claude-code", session: "agent-session", cost: 9, runTotal: true },
            { JIG_RUN_ID: RUN },
        );
        const message = turn(
            "2026-12-01T10:00:00Z",
            { agent: "claude-code", session: "hook-session", messageId: "m1", cost: 2 },
            { JIG_RUN_ID: RUN },
        );
        assert.equal(aggregateUsage([message, total], { month: "2026-12", table }).total.cost, 2);
    });
});
