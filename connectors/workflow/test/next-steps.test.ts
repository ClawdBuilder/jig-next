import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { commit, FEATURE, harness, PLAN, started, succeeded, writeNotes, writePlan } from "./support.ts";
import type { Harness } from "./support.ts";

const ticket = "ACME-1";
async function status(h: Harness) {
    const reply = await h.call({ action: "status", ticket });
    const text = succeeded(reply);
    const data = reply.data as { nextSteps: string[]; missing: string[]; coverage?: Record<string, number[]> };
    assert.ok(data.nextSteps.every((line) => text.includes(line)));
    return data;
}

test("status warns about entry calls without running them or treating a later hold as current work", async () => {
    const h = harness({
        workflows: [
            {
                ...FEATURE,
                stages: [
                    { id: "inspect" },
                    {
                        id: "review",
                        onStart: [{ tool: "jira", action: "comment", input: { body: "untrusted text" } }],
                        exit: ["scenarios-pass"],
                    },
                    { id: "done" },
                ],
                holds: [{ until: "scenarios-pass", calls: ["git push"] }],
            },
        ],
    });
    await started(h);
    const before = h.events.length;
    const reply = await status(h);
    assert.equal(reply.coverage, undefined);
    assert.match(reply.nextSteps[0] ?? "", /automatic calls/);
    assert.doesNotMatch(reply.nextSteps.join(" "), /untrusted text|submit_plan/);
    assert.equal(h.events.length, before);
});

test("status points to evidence before a human gate, without asking or changing the ticket", async () => {
    const h = harness({
        workflows: [
            {
                ...FEATURE,
                stages: [{ id: "research", exit: ["you-approve", "notes-updated"] }, { id: "done" }],
            },
        ],
    });
    await started(h);
    const file = path.join(h.stateDir, "workflows", ticket, "workflow.json");
    const before = readFileSync(file, "utf8");
    const first = await status(h);
    assert.deepEqual(first.missing, ["you-approve", "notes-updated"]);
    assert.match(first.nextSteps.join(" "), /notes.md/);
    assert.doesNotMatch(first.nextSteps.join(" "), /workflow advance/);
    assert.equal(readFileSync(file, "utf8"), before);
    writeNotes(h, "The failure happens on retry.");
    const ready = await status(h);
    assert.match(ready.nextSteps.join(" "), /workflow advance.*approval/);
    succeeded(await h.call({ action: "advance", ticket }));
    assert.deepEqual((await status(h)).nextSteps, []);
});

test("partial coverage keeps passes, failures, waivers and missing cases separate within the stage", async () => {
    const h = harness({
        workflows: [
            {
                ...FEATURE,
                stages: [
                    { id: "test", exit: ["scenarios-pass", "you-approve"], scenarios: [1, 2, 3, 4, 6] },
                    { id: "done" },
                ],
            },
        ],
    });
    await started(h);
    assert.equal((await status(h)).coverage, undefined);
    writePlan(h, `${PLAN}3. A retry succeeds.\n4. The limit is accepted.\n5. A different stage.\n`);
    succeeded(await h.call({ action: "submit_plan", ticket }));
    succeeded(
        await h.call({ action: "scenario", ticket, number: 1, status: "pass", evidence: "The order showed 0.30." }),
    );
    succeeded(
        await h.call({ action: "scenario", ticket, number: 2, status: "fail", evidence: "The service returned 409." }),
    );
    succeeded(
        await h.call({ action: "waive", ticket, number: 3, reason: "Intentionally skipped in this environment." }),
    );
    const partial = await status(h);
    assert.deepEqual(partial.coverage, {
        passed: [1],
        failed: [2],
        waived: [3],
        pending: [4],
        changed: [],
        absent: [6],
        headMoved: [],
    });
    assert.match(partial.nextSteps.join(" "), /[Ff]ailed 2/);
    assert.match(partial.nextSteps.join(" "), /pending 4/);
    assert.doesNotMatch(partial.nextSteps.join(" "), /workflow advance|Intentionally|409/);
    assert.ok((await h.call({ action: "advance", ticket })).isError);
    commit(h.repo);
    assert.deepEqual((await status(h)).coverage?.headMoved, [1, 2]);
    writePlan(h, PLAN.replace("3 items", "4 items"));
    const edited = await status(h);
    assert.equal(edited.coverage, undefined);
    assert.match(edited.nextSteps.join(" "), /plan/);
    succeeded(await h.call({ action: "submit_plan", ticket }));
    assert.deepEqual((await status(h)).coverage?.changed, [1]);
});

test("a later hold is not a task in the current stage, and a malformed last stage cannot advance", async () => {
    const h = harness({ workflows: [{ ...FEATURE, stages: [{ id: "begin" }, { id: "end", exit: ["review-done"] }] }] });
    await started(h);
    assert.match((await status(h)).nextSteps.join(" "), /workflow advance/);
    succeeded(await h.call({ action: "advance", ticket }));
    const final = await status(h);
    assert.match(final.nextSteps.join(" "), /last stage/);
    assert.doesNotMatch(final.nextSteps.join(" "), /workflow advance/);
});
