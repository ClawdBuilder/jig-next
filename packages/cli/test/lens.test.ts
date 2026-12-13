// Reading records: several days, all three kinds, lines that are not records, the filters and the four formats; and
// `status`, which counts today's.
import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { describe, test } from "node:test";
import { callRecord, decisionRecord, recordsFile, turnRecord, writeRecord } from "@clawdbuilder/jig-policy";
import { CLI_VERSION, readRecords, summarizeRecords, toOtlpLogs } from "../src/index.ts";
import { machine, NOW } from "./support.ts";
import type { Machine } from "./support.ts";

const LEFT_OUT = ["raw", "argument", "text"].join("-");
const REASON = "a rule says no";

const at = (daysAgo: number, second: number): Date => new Date(Date.UTC(2026, 2, 4 - daysAgo, 1, 0, second, 250));

/** Three days: today a failed call, a deny and a turn; yesterday a good call; two days ago a blocked one. */
function filled(): Machine {
    const m = machine();
    const env = { JIG_STATE_DIR: m.stateDir };
    const call = (id: string, outcome: "ok" | "error" | "blocked") => ({
        session: "s1",
        tool: "orders",
        action: "list",
        toolCallId: id,
        outcome,
    });
    const lines = [
        [callRecord({ ...call("old", "blocked"), decision: "deny", agent: "other" }, at(2, 1), env), at(2, 1)],
        [callRecord({ ...call("mid", "ok"), durationMs: 1500, enforcedBy: "mcp" }, at(1, 2), env), at(1, 2)],
        [
            callRecord(
                { ...call("new", "error"), errorKind: "tool", error: "it failed", durationMs: 12.6 },
                at(0, 3),
                env,
            ),
            at(0, 3),
        ],
        [
            decisionRecord(
                {
                    session: "s2",
                    tool: "Bash",
                    decision: "deny",
                    decisionSource: "floor",
                    enforcedBy: "hook",
                    agent: "claude-code",
                    environment: "live",
                    reason: REASON,
                },
                at(0, 4),
                env,
            ),
            at(0, 4),
        ],
        [
            turnRecord(
                { session: "s2", model: "m-1", input: 10, output: 20, cacheRead: 3, cacheWrite: 4, cost: 0.125 },
                at(0, 5),
                env,
            ),
            at(0, 5),
        ],
    ] as const;
    for (const [line, when] of lines) writeRecord(line, when, env);
    appendFileSync(recordsFile(NOW, env), '{"kind":"call","time":\nnull\n[]\n{"kind":"other","time":"2026-03-04"}\n\n');
    return m;
}

const lens = async (m: Machine, ...argv: string[]) => m.run(["lens", ...argv]);
const tools = async (m: Machine, ...argv: string[]) =>
    (await lens(m, "--json", "--days", "3", ...argv))
        .json()
        .records.map((record: any) => record.toolCallId ?? record.kind);

describe("reading records", () => {
    test("reads the asked number of UTC days, oldest first, and counts the lines that are not records", () => {
        const m = filled();
        const today = readRecords(m.stateDir, { days: 1, now: NOW });
        assert.deepEqual(
            today.records.map((r) => r.kind),
            ["call", "decision", "turn"],
        );
        assert.equal(today.skippedLines, 4);
        assert.equal(readRecords(m.stateDir, { days: 2, now: NOW }).records.length, 4);
        const all = readRecords(m.stateDir, { days: 365, now: NOW });
        assert.equal(all.records.length, 5);
        assert.deepEqual(
            all.records.map((r) => r.time),
            all.records.map((r) => r.time).toSorted(),
        );
        for (const days of [0, 366, 1.5]) assert.throws(() => readRecords(m.stateDir, { days, now: NOW }), RangeError);
    });

    test("does not read a file that is too large, and says so", async () => {
        const m = filled();
        const read = readRecords(m.stateDir, { days: 2, now: NOW, maxFileBytes: 500 });
        assert.equal(read.records.length, 1);
        assert.deepEqual(read.skippedFiles, [recordsFile(NOW, {}, m.stateDir)]);
        assert.deepEqual(readRecords(m.stateDir, { days: 1, now: new Date("2020-01-01") }).skippedFiles, []);
    });

    test("summarizes calls, decisions, blocked or denied, errors, turns and agents", () => {
        const { records } = readRecords(filled().stateDir, { days: 3, now: NOW });
        assert.deepEqual(summarizeRecords(records), {
            total: 5,
            calls: 3,
            decisions: 1,
            blocked: 2,
            errors: 1,
            turns: 1,
            settings: 0,
            agents: { other: 1, unknown: 3, "claude-code": 1 },
        });
    });
});

describe("lens", () => {
    test("filters by agent, kind, session, blocked, days and limit", async () => {
        const m = filled();
        assert.deepEqual(await tools(m), ["old", "mid", "new", "decision", "turn"]);
        assert.deepEqual(await tools(m, "--agent", "claude-code"), ["decision"]);
        assert.deepEqual(await tools(m, "--agent", "unknown"), []);
        assert.deepEqual(await tools(m, "--kind", "call"), ["old", "mid", "new"]);
        assert.deepEqual(await tools(m, "--kind", "turn"), ["turn"]);
        assert.deepEqual(await tools(m, "--session", "s2"), ["decision", "turn"]);
        assert.deepEqual(await tools(m, "--only-blocked"), ["old", "decision"]);
        assert.deepEqual(await tools(m, "--limit", "2"), ["decision", "turn"]);
        assert.deepEqual(await tools(m, "--days", "1", "--kind", "call"), ["new"]);
    });

    test("table: counts, agents and the newest rows with what decided and why", async () => {
        const m = filled();
        const result = await lens(m);
        assert.equal(result.code, 0);
        assert.match(
            result.stdout,
            /^Jig records, last 1 day \(UTC\)\ncalls 1 {2}decisions 1 {2}blocked\/denied 1 {2}errors 1 {2}turns 1\n/,
        );
        assert.match(result.stdout, /by agent: unknown 2, claude-code 1/);
        assert.match(result.stdout, /TIME +AGENT +KIND +TOOL\/ACTION +RESULT +BY +DETAIL/);
        assert.match(result.stdout, /2026-03-04 01:00:03Z +- +call +orders list +error +- +13 ms {2}it failed/);
        assert.match(result.stdout, /claude-code +decision +Bash +deny +hook +a rule says no/);
        assert.match(result.stdout, /turn +m-1 +10 in, 20 out +- +\$0\.1250/);
        assert.match(result.stderr, /warning: skipped 4 lines that are not a record/);
        const limited = await lens(m, "--limit", "1");
        assert.match(limited.stdout, /\(the newest 1 of 3; see more with --limit\)/);
        assert.doesNotMatch(limited.stdout, /orders list/);
        assert.match((await lens(machine())).stdout, /calls 0 .*\nNo records\./);
    });

    test("table: shows 25 rows by default, and no control character a record holds", async () => {
        const m = machine();
        const env = { JIG_STATE_DIR: m.stateDir };
        for (let n = 0; n < 30; n++) {
            const input = { session: "s", tool: `t${n}\x1b[2J`, outcome: "ok" as const, toolCallId: `${n}` };
            writeRecord(callRecord(input, at(0, n), env), at(0, n), env);
        }
        const { stdout } = await lens(m);
        assert.equal(stdout.split("\n").filter((line) => line.startsWith("2026-")).length, 25);
        assert.ok(!stdout.includes("\x1b"));
    });

    test("json holds the summary of every match and the records asked for", async () => {
        const result = (await lens(filled(), "--format", "json", "--days", "3", "--limit", "1")).json();
        assert.deepEqual(Object.keys(result), ["schema", "days", "total", "summary", "records"]);
        assert.deepEqual([result.schema, result.days, result.total, result.records.length], [1, 3, 5, 1]);
        assert.equal(result.summary.calls, 3);
    });

    test("jsonl is one record on each line, and standard output holds nothing else", async () => {
        const result = await lens(filled(), "--format", "jsonl", "--days", "3");
        const lines = result.stdout.trimEnd().split("\n");
        assert.equal(lines.length, 5);
        assert.deepEqual(
            lines.map((line) => JSON.parse(line).kind),
            ["call", "call", "call", "decision", "turn"],
        );
        assert.equal((await lens(machine(), "--format", "jsonl")).stdout, "");
    });
});

describe("otel", () => {
    const attributes = (record: any): Record<string, unknown> =>
        Object.fromEntries(record.attributes.map((a: any) => [a.key, Object.values(a.value)[0]]));

    test("is an OTLP/JSON logs request with the time in nanoseconds, severities and typed attributes", async () => {
        const result = await lens(filled(), "--format", "otel", "--days", "3");
        const [resourceLogs, ...more] = result.json().resourceLogs;
        assert.equal(more.length, 0);
        assert.deepEqual(resourceLogs.resource.attributes, [
            { key: "service.name", value: { stringValue: "jig" } },
            { key: "service.version", value: { stringValue: CLI_VERSION } },
        ]);
        const [scopeLogs] = resourceLogs.scopeLogs;
        assert.deepEqual(scopeLogs.scope, { name: "@clawdbuilder/jig-cli", version: CLI_VERSION });
        const logs = scopeLogs.logRecords;
        assert.deepEqual(
            logs.map((l: any) => [l.severityText, l.severityNumber]),
            [
                ["WARN", 13],
                ["INFO", 9],
                ["ERROR", 17],
                ["WARN", 13],
                ["INFO", 9],
            ],
        );
        assert.equal(logs[2].timeUnixNano, `${at(0, 3).getTime()}000000`);
        assert.equal(logs[2].body.stringValue, "call orders list: error");
        assert.equal(logs[3].body.stringValue, "decision Bash: deny");
        const failed = attributes(logs[2]);
        assert.deepEqual(
            [failed["jig.record.kind"], failed["jig.tool"], failed["jig.action"], failed["jig.outcome"]],
            ["call", "orders", "list", "error"],
        );
        assert.deepEqual([failed["jig.error.kind"], failed["jig.duration_ms"]], ["tool", "13"]);
        assert.deepEqual([failed["jig.session"], failed["jig.agent.role"]], ["s1", "main"]);
        const denied = attributes(logs[3]);
        assert.deepEqual(
            [denied["jig.agent"], denied["jig.decision"], denied["jig.decision.source"], denied["jig.enforced_by"]],
            ["claude-code", "deny", "floor", "hook"],
        );
        assert.equal(denied["jig.environment"], "live");
        assert.ok(typeof denied["jig.record.id"] === "string");
        const cost = logs[4].attributes.find((a: any) => a.key === "jig.cost_usd");
        assert.deepEqual(cost.value, { doubleValue: 0.125 });
        assert.deepEqual(logs[4].attributes.find((a: any) => a.key === "jig.tokens.input").value, { intValue: "10" });
    });

    test("takes only the listed fields: no error or reason text, and nothing a line should not hold", () => {
        const line = {
            kind: "call",
            id: "1",
            time: "2026-03-04T00:00:00Z",
            session: "s",
            tool: "t",
            outcome: "blocked",
            toolCallId: "c",
            error: LEFT_OUT,
            reason: LEFT_OUT,
            args: { command: LEFT_OUT },
            output: LEFT_OUT,
            facts: { code: LEFT_OUT },
            durationMs: "not a number",
        };
        const exported = JSON.stringify(toOtlpLogs([line as never], "9.9.9"));
        assert.ok(!exported.includes(LEFT_OUT), exported);
        assert.ok(!exported.includes("jig.duration_ms"));
        assert.ok(exported.includes('"version":"9.9.9"'));
    });

    test("puts only text into a body, whatever a line holds under those names", () => {
        const line = { kind: "call", time: "2026-03-04T00:00:00Z", tool: [LEFT_OUT], action: { a: LEFT_OUT } };
        const [resource] = toOtlpLogs([line as never]).resourceLogs;
        const [record] = resource?.scopeLogs[0]?.logRecords ?? [];
        assert.equal(record?.body.stringValue, "call");
        assert.ok(!JSON.stringify(record).includes(LEFT_OUT));
    });
});

describe("status", () => {
    test("gathers the settings, agents, upstreams, connectors and today's counts", async () => {
        const m = filled();
        m.put(`${m.configDir}/team.json`, { secrets: { backends: ["env"] } });
        m.settings({
            extends: "./team.json",
            upstreams: { orders: { command: "orders-mcp", environment: "staging" } },
            connectors: { extra: "some-package" },
        });
        const report = (await m.run(["status", "--json"])).json();
        assert.equal(report.schema, 1);
        assert.deepEqual([report.configFile.exists, report.problemCount, report.stateDir], [true, 0, m.stateDir]);
        assert.deepEqual(report.extendsFiles, [`${m.configDir}/team.json`]);
        assert.deepEqual(report.secretBackends, ["env"]);
        assert.equal(report.agents[0].detected, true);
        assert.equal(report.upstreams[0].pin.state, "unpinned");
        assert.deepEqual(report.connectors, [{ name: "extra", module: "some-package" }]);
        assert.deepEqual(report.records, {
            date: "2026-03-04",
            calls: 1,
            decisions: 1,
            blocked: 1,
            errors: 1,
            turns: 1,
        });
        const human = await m.run(["status"]);
        assert.equal(human.code, 0);
        assert.match(human.stdout, /^agent +claude-code 2\.1\.300: detected$/m);
        assert.match(human.stdout, /^upstream +orders \(staging\): unpinned$/m);
        assert.match(human.stdout, /^today +2026-03-04 \(UTC\): 1 call, 1 decision, 1 blocked, 1 error, 1 turn$/m);
    });
});
