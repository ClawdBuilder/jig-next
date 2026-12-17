// Stage model limits in the cross-process holds file: parsing, which entries apply to a session, and matching model
// ids (including Bedrock forms) against plain or `*` patterns without backtracking regular expressions.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { readWorkflowHolds, stageModelLimits, stageModelProblem, WORKFLOW_HOLDS_FILE } from "@clawdbuilder/jig-policy";
import type { StageModels } from "@clawdbuilder/jig-policy";

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-policy-stage-models-")));
after(() => rmSync(root, { recursive: true, force: true }));

let count = 0;
function stateWith(content: unknown): string {
    const state = path.join(root, `state-${++count}`);
    mkdirSync(state, { recursive: true });
    if (content !== undefined) {
        writeFileSync(
            path.join(state, WORKFLOW_HOLDS_FILE),
            typeof content === "string" ? content : JSON.stringify(content),
        );
    }
    return state;
}

const entry = (over: Partial<StageModels> = {}): StageModels => ({
    ticket: "PROJ-1",
    workflow: "feature",
    stage: "build",
    allowed: ["claude-sonnet-*", "claude-haiku-*"],
    repos: [],
    ...over,
});

describe("the holds file's models", () => {
    test("a file without models is valid, and a missing file has no limits", () => {
        const old = stateWith({ version: 1, holds: [] });
        assert.deepEqual(readWorkflowHolds(old), { version: 1, holds: [] });
        assert.deepEqual(stageModelLimits({ stateDir: old, root }), []);
        assert.deepEqual(stageModelLimits({ stateDir: stateWith(undefined), root }), []);
    });

    test("a valid models list is read whole by the model check, and left out of the holds", () => {
        const repo = path.join(root, "repo-a");
        const models = [entry({ repos: [repo] })];
        const state = stateWith({ version: 1, holds: [], models });
        assert.deepEqual(stageModelLimits({ stateDir: state, root, ticket: "PROJ-1" }), models);
        assert.deepEqual(readWorkflowHolds(state), { version: 1, holds: [] });
    });

    test("the holds read checks only that models is a list; the model check reads the rest", () => {
        assert.throws(() => readWorkflowHolds(stateWith({ version: 1, holds: [], models: "no" })), TypeError);
        const state = stateWith({ version: 1, holds: [], models: [{ ...entry(), allowed: [] }] });
        assert.deepEqual(readWorkflowHolds(state), { version: 1, holds: [] });
        assert.throws(() => stageModelLimits({ stateDir: state, root }), TypeError);
    });

    test("a broken holds list makes the model check throw too", () => {
        const state = stateWith({ version: 1, holds: [7], models: [entry()] });
        assert.throws(() => stageModelLimits({ stateDir: state, root, ticket: "PROJ-1" }), TypeError);
    });

    for (const [name, models] of [
        ["models is not a list", "no"],
        ["a model entry is not an object", [7]],
        ["allowed is empty", [{ ...entry(), allowed: [] }]],
        ["allowed is not a list", [{ ...entry(), allowed: "claude-*" }]],
        ["allowed has a bad character", [{ ...entry(), allowed: ["claude sonnet"] }]],
        ["allowed repeats one", [{ ...entry(), allowed: ["claude-*", "claude-*"] }]],
        ["allowed has too many stars", [{ ...entry(), allowed: ["a*b*c*d*e*f*g"] }]],
        ["allowed has more than 20 patterns", [{ ...entry(), allowed: Array.from({ length: 21 }, (_, i) => `m${i}`) }]],
        ["allowed has a pattern over 200 characters", [{ ...entry(), allowed: ["a".repeat(201)] }]],
        ["repos has a relative path", [{ ...entry(), repos: ["orders-api"] }]],
        ["ticket is empty", [{ ...entry(), ticket: "" }]],
        ["workflow is empty", [{ ...entry(), workflow: "" }]],
    ] as const) {
        test(`a broken models file throws a TypeError (${name})`, () => {
            const state = stateWith({ version: 1, holds: [], models });
            assert.throws(
                () => stageModelLimits({ stateDir: state, root }),
                (error: unknown) => error instanceof TypeError,
                name,
            );
        });
    }

    test("more than 1000 model entries throws a TypeError", () => {
        const entries = Array.from({ length: 1001 }, () => entry());
        const state = stateWith({ version: 1, holds: [], models: entries });
        assert.throws(
            () => stageModelLimits({ stateDir: state, root }),
            (error: unknown) => error instanceof TypeError && /1000/.test(error.message),
        );
    });
});

describe("which stage limits apply to a session", () => {
    const repo = path.join(root, "orders-api");
    const sub = path.join(repo, "src", "orders");
    const other = path.join(root, "billing");
    for (const folder of [repo, sub, other]) mkdirSync(folder, { recursive: true });
    const link = path.join(root, "link-to-orders");
    symlinkSync(sub, link);

    const byRepo = entry({ ticket: "PROJ-1", workflow: "feature", stage: "build", repos: [repo] });
    const byTicketOnly = entry({
        ticket: "PROJ-2",
        workflow: "fix",
        stage: "plan",
        allowed: ["claude-opus-*"],
        repos: [],
    });
    const byOther = entry({
        ticket: "PROJ-3",
        workflow: "feature",
        stage: "review",
        allowed: ["claude-haiku-*"],
        repos: [other],
    });
    const state = stateWith({ version: 1, holds: [], models: [byRepo, byTicketOnly, byOther] });

    test("matches the root, a subfolder and a link into a bound repository", () => {
        assert.deepEqual(stageModelLimits({ stateDir: state, root: repo }), [byRepo]);
        assert.deepEqual(stageModelLimits({ stateDir: state, root: sub }), [byRepo]);
        assert.deepEqual(stageModelLimits({ stateDir: state, root: link }), [byRepo]);
        assert.deepEqual(stageModelLimits({ stateDir: state, root: other }), [byOther]);
        assert.deepEqual(stageModelLimits({ stateDir: state, root: root }), []);
    });

    test("matches the ticket even with no repository bound, and both matches add up", () => {
        assert.deepEqual(stageModelLimits({ stateDir: state, root, ticket: "PROJ-2" }), [byTicketOnly]);
        assert.deepEqual(stageModelLimits({ stateDir: state, root: repo, ticket: "PROJ-2" }), [byRepo, byTicketOnly]);
        assert.deepEqual(stageModelLimits({ stateDir: state, root: repo, ticket: "PROJ-3" }), [byRepo, byOther]);
        assert.deepEqual(stageModelLimits({ stateDir: state, root: repo, ticket: "PROJ-9" }), [byRepo]);
    });
});

describe("model matching and the refusal message", () => {
    const limit = entry();

    test("allows when every pattern matches, and refuses a model outside any limit", () => {
        assert.equal(stageModelProblem([], undefined), undefined);
        assert.equal(stageModelProblem([limit], "claude-sonnet-5-5"), undefined);
        assert.equal(stageModelProblem([limit], "claude-haiku-5-5"), undefined);
        assert.equal(
            stageModelProblem([limit], "claude-opus-5-5"),
            "Jig: stage build of PROJ-1 (workflow feature) allows the models claude-sonnet-*, claude-haiku-*, " +
                "and this request asked for claude-opus-5-5. Choose an allowed model and try again.",
        );
    });

    test("refuses an undefined model when there is any limit", () => {
        const problem = stageModelProblem([limit], undefined);
        assert.match(problem ?? "", /asked for no model\. Choose an allowed model and try again\.$/);
        assert.match(problem ?? "", /^Jig: stage build of PROJ-1 \(workflow feature\) allows the models /);
    });

    test("matches a Bedrock id through normalizeModel", () => {
        const bedrock = "us.anthropic.claude-sonnet-5-5-20261001-v1:0";
        assert.equal(stageModelProblem([limit], bedrock), undefined);
        assert.match(
            stageModelProblem([limit], "us.anthropic.claude-opus-5-5-20261001-v1:0") ?? "",
            /asked for us\.anthropic\.claude-opus-5-5-20261001-v1:0\./,
        );
    });

    test("requires every applicable limit to allow the model", () => {
        const sonnetOnly = entry({ ticket: "PROJ-1", allowed: ["claude-sonnet-*"] });
        const wider = entry({ ticket: "PROJ-2", allowed: ["claude-sonnet-*", "claude-haiku-*"] });
        assert.equal(stageModelProblem([sonnetOnly, wider], "claude-sonnet-5-5"), undefined);
        const haikuProblem = stageModelProblem([sonnetOnly, wider], "claude-haiku-5-5");
        assert.match(
            haikuProblem ?? "",
            /^Jig: stage build of PROJ-1 \(workflow feature\) allows the models claude-sonnet-\*,/,
        );
        assert.match(
            stageModelProblem([wider, sonnetOnly], "claude-opus-5-5") ?? "",
            /^Jig: stage build of PROJ-2 .* allows the models claude-sonnet-\*, claude-haiku-\*,/,
        );
    });

    test("a 200-character pattern with 5 stars matches a long id quickly", () => {
        const segments = [
            "a".repeat(33),
            "a".repeat(33),
            "a".repeat(33),
            "a".repeat(33),
            "a".repeat(33),
            "a".repeat(30),
        ];
        const pattern = segments.join("*");
        assert.equal(pattern.length, 200);
        assert.equal(pattern.match(/\*/g)?.length, 5);
        const long = "a".repeat(200_000);
        const started = performance.now();
        assert.equal(stageModelProblem([entry({ allowed: [pattern] })], long), undefined);
        assert.ok(performance.now() - started < 1000, "matching took too long");
        assert.match(stageModelProblem([entry({ allowed: [pattern] })], `${long}b`) ?? "", /asked for/);
    });
});
