// The labels of completion and evidence: a last stage with exits, skipped CI checks, a test command that prints
// nothing, and where a reported scenario came from.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import type { ConnectorModule, SandboxProvider } from "@clawdbuilder/jig-protocol";
import { parseWorkflow } from "@clawdbuilder/jig-workflow";
import { countChecks } from "../src/forge.ts";
import { readState } from "../src/store.ts";
import { commit, FEATURE, git, harness, ok, started, succeeded, writeNotes, writePlan } from "./support.ts";
import type { Harness } from "./support.ts";

const stateFile = (h: Harness, ticket = "ACME-1") => path.join(h.stateDir, "workflows", ticket, "workflow.json");
const stateOf = (h: Harness, ticket = "ACME-1") => {
    const read = readState(h.stateDir, ticket);
    assert.equal(read.kind, "state");
    return read.state;
};

async function toBuild(h: Harness): Promise<void> {
    await started(h);
    writeNotes(h, "# ACME-1 notes\n\nTotals are rounded in OrdersService.\n");
    succeeded(await h.call({ action: "advance", ticket: "ACME-1" }));
    writePlan(h);
    succeeded(await h.call({ action: "submit_plan", ticket: "ACME-1" }));
    succeeded(await h.call({ action: "advance", ticket: "ACME-1" }));
}

describe("a last stage with exits", () => {
    test("loads with a migration warning, shows it in list and status, and does not claim the work is done", async () => {
        const LAST = {
            name: "last",
            match: { ticket: "^ACME-\\d+$" },
            branch: "feature/{ticket}",
            stages: [{ id: "open" }, { id: "close", exit: ["ticket-closed"] }],
        };
        const warning =
            'stage close is the last stage, so its exits are never checked: add an empty final stage, for example { "id": "done" }';
        const parsed = parseWorkflow(JSON.stringify(LAST), "last");
        assert.ok("workflow" in parsed);
        assert.deepEqual(parsed.warnings, [warning]);

        const h = harness({ workflows: [LAST] });
        const listed = succeeded(await h.call({ action: "list" }));
        assert.ok(listed.includes(warning), listed);
        await started(h);
        succeeded(await h.call({ action: "advance", ticket: "ACME-1" }));
        assert.equal(stateOf(h).stage, "close");

        const status = succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.ok(status.includes(warning), status);
        assert.match(status, /ticket-closed: NOT MET/);

        const done = await h.call({ action: "advance", ticket: "ACME-1" });
        assert.equal(done.isError, false, done.text);
        assert.equal(done.text, `not done: ${warning}`);
        assert.deepEqual(done.data, { ticket: "ACME-1", stage: "close", done: false });
    });
});

describe("skipped and neutral CI checks", () => {
    test("are counted apart, shown in the pass summary, and never made into a passed gate", async () => {
        const rollup = (items: string[]) => items.map((conclusion) => ({ status: "COMPLETED", conclusion }));
        assert.deepEqual(countChecks(rollup(["SKIPPED", "NEUTRAL"])), {
            pass: 0,
            fail: 0,
            pending: 0,
            skipped: 2,
            total: 2,
        });
        assert.deepEqual(countChecks(rollup(["SUCCESS", "SUCCESS", "SUCCESS", "SKIPPED", "NEUTRAL"])), {
            pass: 3,
            fail: 0,
            pending: 0,
            skipped: 2,
            total: 5,
        });

        const gitSection: ConnectorModule = {
            name: "git",
            version: "0.0.0",
            tools: [],
            sections: [{ name: "git", validate: () => [] }],
        };
        const h = harness({ connectors: [gitSection] });
        await toBuild(h);
        git(h.repo, "checkout", "--quiet", "-b", "feature/ACME-1");
        const head = commit(h.repo);
        writeFileSync(stateFile(h), JSON.stringify({ ...stateOf(h), stage: "deliver" }));
        let checks = rollup(["SUCCESS", "SUCCESS", "SUCCESS", "SKIPPED", "NEUTRAL"]);
        h.gh = () =>
            ok(
                JSON.stringify({
                    number: 7,
                    state: "OPEN",
                    isDraft: false,
                    url: "https://github.com/acme/orders-api/pull/7",
                    headRefOid: head,
                    statusCheckRollup: checks,
                }),
            );

        let status = succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.match(status, /checks-pass: met\n {4}orders-api: 3 passed, 2 skipped at [0-9a-f]{7}/);
        assert.deepEqual(stateOf(h).pullRequests[h.repo]?.checks, {
            pass: 3,
            fail: 0,
            pending: 0,
            skipped: 2,
            total: 5,
        });

        checks = rollup(["SKIPPED", "NEUTRAL"]);
        status = succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.match(status, /checks-pass: NOT MET\n {4}orders-api: no check ran: all 2 were skipped or neutral/);
        const refused = await h.call({ action: "advance", ticket: "ACME-1" });
        assert.equal(refused.isError, true);
        assert.match(refused.text, /checks-pass: NOT MET/);
    });
});

describe("a test command that succeeds with no output", () => {
    test("records outputLines and says the command succeeded, with no output, keeping exit 0 as the gate", async () => {
        const sandboxWith = (output: string): SandboxProvider => ({
            active: true,
            canWrite: () => false,
            run: async () => ({ code: 0, output, timedOut: false, truncated: false }),
        });
        const h = harness({ sandbox: sandboxWith("") });
        await toBuild(h);
        const text = succeeded(await h.call({ action: "test", ticket: "ACME-1" }));
        assert.match(
            text,
            /^orders-api: PASSED: command succeeded \(exit 0\), no output at [0-9a-f]{7} in the sandbox/,
        );
        const record = stateOf(h).tests[h.repo];
        assert.ok(record);
        assert.equal(record.passed, true);
        assert.equal(record.outputLines, 0);

        const withOutput = harness({ sandbox: sandboxWith("line one\nline two\n") });
        await toBuild(withOutput);
        const printed = succeeded(await withOutput.call({ action: "test", ticket: "ACME-1" }));
        assert.match(printed, /^orders-api: PASSED: command succeeded \(exit 0\) at [0-9a-f]{7} in the sandbox/);
        assert.doesNotMatch(printed, /no output/);
        assert.equal(stateOf(withOutput).tests[withOutput.repo]?.outputLines, 2);

        const raw = JSON.parse(readFileSync(stateFile(h), "utf8"));
        delete raw.tests[h.repo].outputLines;
        writeFileSync(stateFile(h), JSON.stringify(raw));
        assert.equal(
            stateOf(h).tests[h.repo]?.outputLines,
            undefined,
            "an older record without outputLines still reads",
        );
    });
});

describe("scenario provenance", () => {
    test("records the source and heads, shows them with HEAD movement, and keeps waived separate", async () => {
        const PROVENANCE = {
            ...FEATURE,
            name: "provenance",
            stages: FEATURE.stages.map((stage) => (stage.id === "accept" ? { ...stage, scenarios: [1, 2] } : stage)),
        };
        const h = harness({ workflows: [PROVENANCE] });
        await started(h);
        writePlan(h);
        succeeded(await h.call({ action: "submit_plan", ticket: "ACME-1" }));
        const head = git(h.repo, "rev-parse", "HEAD");
        succeeded(
            await h.call({
                action: "scenario",
                ticket: "ACME-1",
                number: 1,
                status: "pass",
                evidence: "The order showed 0.30.",
            }),
        );
        const saved = stateOf(h).scenarios["1"];
        assert.ok(saved);
        assert.equal(saved.source, "agent");
        assert.deepEqual(saved.heads, { [h.repo]: head });

        succeeded(
            await h.call({
                action: "waive",
                ticket: "ACME-1",
                number: 2,
                reason: "Empty orders are rejected upstream.",
            }),
        );
        writeFileSync(stateFile(h), JSON.stringify({ ...stateOf(h), stage: "accept" }));

        let status = succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.match(status, new RegExp(`scenario 1: passed, agent reported at ${head.slice(0, 7)}`));
        assert.doesNotMatch(status, /HEAD moved since/);
        assert.match(status, /scenario 2: waived \(Empty orders are rejected upstream\.\)/);
        assert.doesNotMatch(status, /scenario 2: (passed|failed)|scenario 2: waived.*(reported|source not recorded)/);

        commit(h.repo);
        status = succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.match(
            status,
            new RegExp(`scenario 1: passed, agent reported at ${head.slice(0, 7)} \\(HEAD moved since\\)`),
        );

        const raw = JSON.parse(readFileSync(stateFile(h), "utf8"));
        delete raw.scenarios["1"].source;
        delete raw.scenarios["1"].heads;
        writeFileSync(stateFile(h), JSON.stringify(raw));
        status = succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.match(status, /scenario 1: passed, source not recorded/);
        assert.equal(stateOf(h).scenarios["1"]?.source, undefined);
    });
});
