// The line a change of the settings leaves: written with names and digests only, read by `jig lens` and the workbench's
// trace, counted apart from calls, and never blocked. It is the record of who changed which file, not of what it said.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { recordsFile, settingsRecord, writeRecord } from "@clawdbuilder/jig-policy";
import { readRecords, summarizeRecords, toOtlpLogs } from "../src/index.ts";
import { isBlocked } from "../src/commands/records-read.ts";
import { readTrace, traceFilter } from "../src/ui-trace.ts";
import { machine, NOW } from "./support.ts";

const BEFORE = "a".repeat(64);
const AFTER = "b".repeat(64);

function changed() {
    const m = machine();
    const env = { JIG_STATE_DIR: m.stateDir };
    const line = settingsRecord(
        {
            session: "workbench-1",
            file: m.files.jig,
            sections: ["jira", "environments"],
            action: "add",
            connection: "jira",
            proof: "session",
            before: BEFORE,
            after: AFTER,
            agent: "jig-ui",
        },
        NOW,
        env,
    );
    writeRecord(line, NOW, env, m.stateDir);
    return { m, line };
}

describe("a settings record", () => {
    test("is built from named fields: the file, the sections, the proof and the two digests, and no value", () => {
        const { m, line } = changed();
        assert.equal(line.kind, "settings");
        assert.deepEqual(Object.keys(line).sort(), [
            "action",
            "after",
            "agent",
            "agentRole",
            "before",
            "connection",
            "file",
            "id",
            "kind",
            "proof",
            "sections",
            "session",
            "time",
        ]);
        assert.equal(line.file, m.files.jig);
        assert.equal(line.proof, "session");
        assert.equal(line.time, NOW.toISOString());
    });

    test("leaves out the digest of a file that was not there", () => {
        const line = settingsRecord(
            {
                session: "s",
                file: "/x/jig.json",
                sections: ["logs"],
                action: "add",
                connection: "logs",
                proof: "session",
                after: AFTER,
            },
            NOW,
            {},
        );
        assert.equal("before" in line, false);
    });

    test("is written to the day's file and read back by the readers", () => {
        const { m, line } = changed();
        assert.ok(recordsFile(NOW, {}, m.stateDir).endsWith("2026-03-04.jsonl"));
        const read = readRecords(m.stateDir, { days: 1, now: NOW });
        assert.equal(read.skippedLines, 0);
        assert.deepEqual(read.records, [line]);
    });

    test("is counted as a settings change, and is never blocked", () => {
        const { m, line } = changed();
        const { records } = readRecords(m.stateDir, { days: 1, now: NOW });
        assert.deepEqual(summarizeRecords(records), {
            total: 1,
            calls: 0,
            decisions: 0,
            blocked: 0,
            errors: 0,
            turns: 0,
            settings: 1,
            agents: { "jig-ui": 1 },
        });
        assert.equal(isBlocked(line), false);
    });

    test("shows in the trace as its own kind, found by its section, action or connection", () => {
        const { m } = changed();
        const query = { days: 1, limit: 10 } as const;
        assert.equal(readTrace(m.stateDir, NOW, { ...query, kind: "settings" }).records.length, 1);
        assert.equal(readTrace(m.stateDir, NOW, { ...query, kind: "call" }).records.length, 0);
        for (const search of ["jira", "environments", "add", "session", "JIG-UI"]) {
            assert.equal(readTrace(m.stateDir, NOW, { ...query, search }).records.length, 1, search);
        }
        assert.equal(readTrace(m.stateDir, NOW, { ...query, search: "mongo" }).records.length, 0);
        assert.equal(readTrace(m.stateDir, NOW, { ...query, onlyBlocked: true }).records.length, 0);
        assert.equal(readTrace(m.stateDir, NOW, query).summary.settings, 1);
        assert.equal(traceFilter({ days: 1, limit: 1 })(changed().line), true);
    });

    test("is a row of jig lens, in the table and in every other format", async () => {
        const { m } = changed();
        const table = await m.run(["lens"]);
        assert.equal(table.code, 0, table.stderr);
        assert.match(table.stdout, /settings 1\n/);
        assert.match(
            table.stdout,
            /jig-ui +settings +jira, environments \(add\) +saved +session +jira {2}aaaaaaaa -> bbbbbbbb/,
        );
        const only = await m.run(["lens", "--kind", "settings", "--json"]);
        assert.equal(only.json().records.length, 1);
        assert.equal(only.json().summary.settings, 1);
        const calls = await m.run(["lens", "--kind", "call", "--json"]);
        assert.equal(calls.json().records.length, 0);
        const jsonl = await m.run(["lens", "--format", "jsonl"]);
        assert.equal(JSON.parse(jsonl.stdout.trim()).after, AFTER);
    });

    test("goes out as OpenTelemetry with its action, connection and proof, and no text of the file", () => {
        const { line } = changed();
        const [log] = toOtlpLogs([line]).resourceLogs[0]?.scopeLogs[0]?.logRecords ?? [];
        assert.equal(log?.body.stringValue, "settings add jira");
        assert.equal(log?.severityText, "INFO");
        const keys = Object.fromEntries(
            (log?.attributes ?? []).map((one) => [one.key, (one.value as { stringValue?: string }).stringValue]),
        );
        assert.equal(keys["jig.settings.connection"], "jira");
        assert.equal(keys["jig.settings.proof"], "session");
        assert.equal(keys["jig.action"], "add");
        assert.ok(!JSON.stringify(log).includes(AFTER));
    });
});
