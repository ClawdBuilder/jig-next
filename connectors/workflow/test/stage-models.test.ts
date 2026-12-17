// Models per stage: workflow files list them, `workflow status` and replies show them, and the holds file carries
// them for the host LLM proxy even when the workflow holds no calls.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { parseWorkflow } from "@clawdbuilder/jig-workflow";
import { harness, started, succeeded } from "./support.ts";

const STAGED = {
    name: "feature",
    match: { ticket: "^ACME-\\d+$" },
    branch: "feature/{ticket}",
    stages: [
        { id: "build", exit: ["you-approve"], models: ["claude-sonnet-*", "claude-haiku-*"] },
        { id: "review", exit: [], models: ["claude-opus-*"] },
        { id: "done" },
    ],
    holds: [],
};

describe("models in workflow files", () => {
    const errors = (value: unknown) => {
        const parsed = parseWorkflow(JSON.stringify(value), "feature");
        return "errors" in parsed ? parsed.errors : [];
    };

    test("a stage keeps valid model patterns, and omits an absent list", () => {
        const good = errors({
            name: "feature",
            stages: [
                { id: "one", models: ["claude-sonnet-*", "us.anthropic.claude-opus-5*", "a.b_c:d/e@f"] },
                { id: "done" },
            ],
        });
        assert.deepEqual(good, []);
        const parsed = parseWorkflow(
            JSON.stringify({
                name: "feature",
                stages: [{ id: "one", models: ["claude-*"] }, { id: "done" }],
            }),
            "feature",
        );
        assert.ok("workflow" in parsed);
        assert.deepEqual(parsed.workflow.stages[0]?.models, ["claude-*"]);
        assert.equal(parsed.workflow.stages[1]?.models, undefined);
    });

    test("refuses an empty list, duplicates, bad characters, too many stars, too many entries and the last stage", () => {
        assert.deepEqual(errors({ name: "feature", stages: [{ id: "one", models: [] }, { id: "done" }] }), [
            "stages[0].models: name at least one model",
        ]);
        assert.match(
            errors({
                name: "feature",
                stages: [{ id: "one", models: ["claude-*", "claude-*"] }, { id: "done" }],
            })[0] ?? "",
            /^stages\[0\]\.models\[1\]: "claude-\*" is listed twice$/,
        );
        assert.match(
            errors({
                name: "feature",
                stages: [{ id: "one", models: ["claude sonnet"] }, { id: "done" }],
            })[0] ?? "",
            /^stages\[0\]\.models\[0\]: "claude sonnet" is not a model pattern/,
        );
        assert.match(
            errors({
                name: "feature",
                stages: [{ id: "one", models: ["a*b*c*d*e*f*g"] }, { id: "done" }],
            })[0] ?? "",
            /is not a model pattern/,
        );
        assert.match(
            errors({
                name: "feature",
                stages: [
                    { id: "one", models: Array.from({ length: 21 }, (_, index) => `model-${index}`) },
                    { id: "done" },
                ],
            })[0] ?? "",
            /^stages\[0\]\.models: must be a list of at most 20/,
        );
        assert.match(
            errors({ name: "feature", stages: [{ id: "one", models: ["claude-*"] }] })[0] ?? "",
            /^stages\[0\]\.models: the last stage limits nothing$/,
        );
    });
});

describe("stage models in the holds file and replies", () => {
    test("are written without holds, follow advance and back, and are left out at the last stage", async () => {
        const h = harness({ workflows: [STAGED] });
        const file = () =>
            h.holdsFile() as {
                version: 1;
                holds: Array<Record<string, unknown>>;
                models?: Array<Record<string, unknown>>;
            };
        const startedText = succeeded(await h.call({ action: "start", ticket: "ACME-1" }));
        assert.match(startedText, /Models for this stage: claude-sonnet-\*, claude-haiku-\*/);
        assert.deepEqual(file(), {
            version: 1,
            holds: [],
            models: [
                {
                    ticket: "ACME-1",
                    workflow: "feature",
                    stage: "build",
                    allowed: ["claude-sonnet-*", "claude-haiku-*"],
                    repos: [],
                },
            ],
        });
        assert.equal(file().holds.length, 0, "the workflow has no holds");

        succeeded(await h.call({ action: "bind", ticket: "ACME-1" }));
        assert.deepEqual(file().models?.[0]?.repos, [h.repo]);

        const status = succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.match(status, /Models for this stage: claude-sonnet-\*, claude-haiku-\*/);

        const advanced = succeeded(await h.call({ action: "advance", ticket: "ACME-1" }));
        assert.match(advanced, /Models for this stage: claude-opus-\*/);
        const preview = h.asked.at(-1)?.preview.body ?? "";
        assert.match(preview, /Models for this stage: claude-opus-\*/);
        assert.deepEqual(file().models, [
            {
                ticket: "ACME-1",
                workflow: "feature",
                stage: "review",
                allowed: ["claude-opus-*"],
                repos: [h.repo],
            },
        ]);

        const back = succeeded(await h.call({ action: "back", ticket: "ACME-1", stage: "build" }));
        assert.match(back, /Models for this stage: claude-sonnet-\*, claude-haiku-\*/);
        assert.deepEqual(file().models?.[0]?.stage, "build");
        assert.deepEqual(file().models?.[0]?.allowed, ["claude-sonnet-*", "claude-haiku-*"]);

        succeeded(await h.call({ action: "advance", ticket: "ACME-1" }));
        const done = succeeded(await h.call({ action: "advance", ticket: "ACME-1" }));
        assert.doesNotMatch(done, /Models for this stage:/);
        assert.equal("models" in file(), false);

        // A file written before models were kept still reads.
        writeFileSync(path.join(h.stateDir, "workflow-holds.json"), JSON.stringify({ version: 1, holds: [] }));
        assert.equal("models" in file(), false);
    });
});
