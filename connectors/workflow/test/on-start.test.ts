// A stage's `onStart`: the calls a workflow makes when a ticket enters it. Each goes through the runtime's `calls.run`, so the
// person's rules decide whether it runs, asks or is refused, and one that does not run never undoes the move.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { parseWorkflow, validateWorkflowSection } from "@clawdbuilder/jig-workflow";
import type { ConnectorModule } from "@clawdbuilder/jig-protocol";
import { harness, succeeded } from "./support.ts";
import type { Harness } from "./support.ts";

const TRANSITION = { tool: "jira", action: "transition", input: { key: "{ticket}", to: "In Progress", via: ["Open"] } };
const UPDATE = {
    tool: "jira",
    action: "update",
    input: { key: "{ticket}", update: { labels: [{ add: "{values.releaseLabel}" }] } },
};

const FLOW = {
    name: "flow",
    match: { ticket: "^ACME-\\d+$" },
    branch: "feature/{ticket}",
    stages: [
        { id: "intake", onStart: [{ tool: "jira", action: "comment", input: { key: "{ticket}", text: "begun" } }] },
        { id: "research", exit: ["notes-updated"], onStart: [TRANSITION, UPDATE] },
        { id: "build", exit: [] },
        { id: "done" },
    ],
    holds: [],
};

const VALUES = { values: { releaseLabel: "acme-release-1" } };
const ALLOW = [
    { tool: "jira", action: "transition", origin: "workflow", decision: "allow" },
    { tool: "jira", action: "update", origin: "workflow", decision: "allow" },
    { tool: "jira", action: "comment", origin: "workflow", decision: "allow" },
];

/** A `jira` that writes nothing: it keeps the inputs it was given, in order, and fails for `boom`. */
function fakeJira(log: Array<Record<string, unknown>>): ConnectorModule {
    return {
        name: "jira",
        version: "1.0.0",
        tools: [
            {
                tool: "jira",
                plugin: "jira",
                label: "Jira",
                description: "A made-up Jira.",
                input: { type: "object" },
                classify: (input) => ({ action: String(input.action), environment: "external", effect: "write" }),
                async execute(input) {
                    log.push(structuredClone(input));
                    if (input.boom === true) throw new Error("Jira answered 500.\nIts second line.");
                    return { text: `${String(input.action)} on ${String(input.key)} done\nmore` };
                },
            },
        ],
    };
}

function flow(rules: unknown[] = ALLOW, section: Record<string, unknown> = VALUES, workflow: unknown = FLOW) {
    const log: Array<Record<string, unknown>> = [];
    const h = harness({
        workflows: [workflow],
        section,
        settings: { rules },
        connectors: [fakeJira(log)],
    });
    return { h, log };
}

const state = (h: Harness, ticket = "ACME-1") =>
    JSON.parse(readFileSync(path.join(h.stateDir, "workflows", ticket, "workflow.json"), "utf8"));

const withStage = (stage: Record<string, unknown>) => ({ ...FLOW, stages: [stage, { id: "done" }] });

describe("the file", () => {
    test("takes the example: calls with an input, placeholders and a list", () => {
        const parsed = parseWorkflow(JSON.stringify(FLOW), "flow");
        assert.ok("workflow" in parsed, JSON.stringify(parsed));
        const research = parsed.workflow.stages[1];
        assert.deepEqual(research?.onStart, [TRANSITION, UPDATE]);
        assert.equal(parsed.workflow.stages[2]?.onStart, undefined, "a stage with none has none");
        const bare = parseWorkflow(
            JSON.stringify(withStage({ id: "a", onStart: [{ tool: "jira", action: "get" }] })),
            "flow",
        );
        assert.ok("workflow" in bare);
        assert.deepEqual(bare.workflow.stages[0]?.onStart, [{ tool: "jira", action: "get", input: {} }]);
    });

    test("refuses what is not a call, naming the key at fault", () => {
        const errors = (onStart: unknown) => {
            const parsed = parseWorkflow(JSON.stringify(withStage({ id: "a", onStart })), "flow");
            return "errors" in parsed ? parsed.errors : [];
        };
        assert.match(errors("jira")[0] ?? "", /^stages\[0\]\.onStart: must be a list of at most 10 calls/);
        assert.match(errors({})[0] ?? "", /^stages\[0\]\.onStart: must be a list/);
        const eleven = Array.from({ length: 11 }, () => ({ tool: "jira", action: "get" }));
        assert.match(errors(eleven)[0] ?? "", /at most 10 calls/);
        assert.equal(errors(eleven.slice(0, 10)).length, 0);
        assert.match(errors(["jira get"])[0] ?? "", /^stages\[0\]\.onStart\[0\]: must be an object/);
        assert.match(errors([{ action: "get" }])[0] ?? "", /onStart\[0\]\.tool: must be the name of a Jig tool/);
        assert.match(errors([{ tool: "", action: "get" }])[0] ?? "", /onStart\[0\]\.tool/);
        assert.match(errors([{ tool: 7, action: "get" }])[0] ?? "", /onStart\[0\]\.tool/);
        assert.match(
            errors([{ tool: "jira" }])[0] ?? "",
            /onStart\[0\]\.action: must be the name of one of the tool's actions/,
        );
        assert.match(errors([{ tool: "jira", action: "" }])[0] ?? "", /onStart\[0\]\.action/);
        assert.match(
            errors([{ tool: "jira", action: "get", input: [] }])[0] ?? "",
            /onStart\[0\]\.input: must be an object/,
        );
        assert.match(
            errors([{ tool: "jira", action: "get", input: "x" }])[0] ?? "",
            /onStart\[0\]\.input: must be an object/,
        );
        assert.match(
            errors([{ tool: "jira", action: "get", when: "now" }])[0] ?? "",
            /onStart\[0\]\.when: unknown field/,
        );
        assert.match(
            errors([{ tool: "jira", action: "get", input: { action: "update" } }])[0] ?? "",
            /onStart\[0\]\.input\.action: name the action in "action"/,
        );
    });

    test("refuses a call to the workflow tool, which would start itself again", () => {
        const parsed = parseWorkflow(
            JSON.stringify(
                withStage({
                    id: "a",
                    onStart: [{ tool: "workflow", action: "advance", input: { ticket: "{ticket}" } }],
                }),
            ),
            "flow",
        );
        assert.ok("errors" in parsed);
        assert.match(
            parsed.errors.join("\n"),
            /stages\[0\]\.onStart\[0\]\.tool: a workflow does not call the workflow tool/,
        );
    });

    test("checks placeholders when the file is read, at any depth", () => {
        const inputs = (input: unknown) => {
            const parsed = parseWorkflow(
                JSON.stringify(withStage({ id: "a", onStart: [{ tool: "jira", action: "get", input }] })),
                "flow",
            );
            return "errors" in parsed ? parsed.errors.join("\n") : "";
        };
        assert.equal(
            inputs({ key: "{ticket}", text: "{values.release-label} for {ticket}", list: [{ x: ["{values.a_b}"] }] }),
            "",
        );
        assert.equal(inputs({ text: "{{ticket}} and {{code}}x}}" }), "", "a doubled brace writes a brace");
        assert.match(inputs({ key: "{tickets}" }), /onStart\[0\]\.input\.key: "\{tickets\}" is not a placeholder/);
        assert.match(
            inputs({ a: { b: ["fine", "{values.}"] } }),
            /input\.a\.b\[1\]: "\{values\.\}" is not a placeholder/,
        );
        assert.match(inputs({ a: "{values.1x}" }), /input\.a: .* is not a placeholder/);
        assert.match(inputs({ a: "{ticket" }), /input\.a: "\{" is not a placeholder/);
        assert.match(inputs({ a: "ticket}" }), /input\.a: "\}" is not a placeholder/);
        assert.match(inputs({ a: "{}" }), /input\.a: "\{\}" is not a placeholder/);
        assert.match(inputs({ a: "{values.x.y}" }), /is not a placeholder/);
        assert.match(inputs({ a: "{TICKET}" }), /is not a placeholder/);
    });
});

describe("the workflow section's values", () => {
    test("are an object of short one-line texts with plain names", () => {
        assert.deepEqual(validateWorkflowSection(VALUES), []);
        assert.deepEqual(validateWorkflowSection({ values: {} }), []);
        assert.match(validateWorkflowSection({ values: [] })[0] ?? "", /workflow\.values: must be an object/);
        assert.match(validateWorkflowSection({ values: "x" })[0] ?? "", /workflow\.values: must be an object/);
        assert.match(
            validateWorkflowSection({ values: { a: 1 } })[0] ?? "",
            /workflow\.values\.a: must be one line of text/,
        );
        assert.match(validateWorkflowSection({ values: { a: "x".repeat(201) } })[0] ?? "", /workflow\.values\.a/);
        assert.match(validateWorkflowSection({ values: { a: "x\ny" } })[0] ?? "", /workflow\.values\.a/);
        assert.match(
            validateWorkflowSection({ values: { "1a": "x" } })[0] ?? "",
            /workflow\.values\.1a: is not a name/,
        );
        assert.match(validateWorkflowSection({ values: { "a b": "x" } })[0] ?? "", /is not a name/);
        const many = Object.fromEntries(Array.from({ length: 51 }, (_, index) => [`v${index}`, "x"]));
        assert.match(validateWorkflowSection({ values: many })[0] ?? "", /at most 50/);
    });
});

describe("entering a stage", () => {
    test("makes the calls on start, advance and back, in order, and keeps what each came to", async () => {
        const { h, log } = flow();
        const started = succeeded(await h.call({ action: "start", ticket: "ACME-1" }));
        assert.deepEqual(log, [{ action: "comment", key: "ACME-1", text: "begun" }]);
        assert.match(started, /On entering intake:\n {2}jira comment: ran - comment on ACME-1 done\n?/);
        assert.equal(state(h).onStart.stage, "intake");

        writeFileSync(path.join(h.ticketsDir, "ACME-1", "notes.md"), "# notes\n\nsomething new\n");
        const advanced = succeeded(await h.call({ action: "advance", ticket: "ACME-1" }));
        assert.deepEqual(
            log.slice(1),
            [
                { action: "transition", key: "ACME-1", to: "In Progress", via: ["Open"] },
                { action: "update", key: "ACME-1", update: { labels: [{ add: "acme-release-1" }] } },
            ],
            "in the order of the file, with the ticket and the person's value in place",
        );
        const lines = advanced.split("\n");
        const at = lines.indexOf("On entering research:");
        assert.deepEqual(lines.slice(at, at + 3), [
            "On entering research:",
            "  jira transition: ran - transition on ACME-1 done",
            "  jira update: ran - update on ACME-1 done",
        ]);
        const saved = state(h);
        assert.deepEqual(saved.onStart.stage, "research");
        assert.match(saved.onStart.at, /^\d{4}-\d\d-\d\dT/);
        assert.deepEqual(
            saved.onStart.results,
            [
                { tool: "jira", action: "transition", outcome: "ran", text: "transition on ACME-1 done" },
                { tool: "jira", action: "update", outcome: "ran", text: "update on ACME-1 done" },
            ],
            "one short line each",
        );
        assert.equal(saved.stage, "research");

        writeFileSync(path.join(h.ticketsDir, "ACME-1", "notes.md"), "# notes\n\nand then this\n");
        succeeded(await h.call({ action: "advance", ticket: "ACME-1" }));
        assert.equal(log.length, 3, "build has no calls, so nothing was made");
        assert.equal(state(h).onStart.stage, "research", "the state keeps the last run");
        succeeded(await h.call({ action: "back", ticket: "ACME-1", stage: "research" }));
        assert.equal(log.length, 5, "going back into a stage makes its calls again");
        assert.equal(state(h).stage, "research");
        assert.equal(h.asked.length, 0, "the rules allowed every one: nobody was asked");
    });

    test("does not run what a stage does not list, and a state written before onStart still reads", async () => {
        const { h, log } = flow(ALLOW, VALUES, withStage({ id: "only" }));
        succeeded(await h.call({ action: "start", ticket: "ACME-1" }));
        assert.deepEqual(log, []);
        const file = path.join(h.stateDir, "workflows", "ACME-1", "workflow.json");
        const saved = JSON.parse(readFileSync(file, "utf8"));
        assert.equal("onStart" in saved, false);
        assert.match(succeeded(await h.call({ action: "status", ticket: "ACME-1" })), /ACME-1/);
    });

    test("asks the person when no rule allows a call, and a no does not undo the move or stop the next call", async () => {
        const { h, log } = flow([{ tool: "jira", action: "update", origin: "workflow", decision: "allow" }]);
        succeeded(await h.call({ action: "start", ticket: "ACME-1" }));
        h.asked.length = 0;
        h.person = () => "decline";
        writeFileSync(path.join(h.ticketsDir, "ACME-1", "notes.md"), "# notes\n\nmore\n");
        const text = succeeded(await h.call({ action: "advance", ticket: "ACME-1" }));
        assert.equal(state(h).stage, "research", "the move stands");
        assert.deepEqual(
            h.asked.map((request) => [request.tool, request.classification.action, request.origin]),
            [["jira", "transition", "workflow"]],
        );
        assert.deepEqual(
            state(h).onStart.results.map((result: { action: string; outcome: string }) => [
                result.action,
                result.outcome,
            ]),
            [
                ["transition", "declined"],
                ["update", "ran"],
            ],
        );
        assert.match(text, /jira transition: declined - Blocked by Jig: the user declined this call/);
        assert.deepEqual(log.slice(1), [
            { action: "update", key: "ACME-1", update: { labels: [{ add: "acme-release-1" }] } },
        ]);
    });

    test("is refused by a rule that denies it, and the move stands and the other calls go on", async () => {
        const { h, log } = flow([
            { tool: "jira", action: "transition", origin: "workflow", decision: "deny" },
            { tool: "jira", action: "update", origin: "workflow", decision: "allow" },
            { tool: "jira", action: "comment", origin: "workflow", decision: "allow" },
        ]);
        succeeded(await h.call({ action: "start", ticket: "ACME-1" }));
        writeFileSync(path.join(h.ticketsDir, "ACME-1", "notes.md"), "# notes\n\nmore\n");
        const text = succeeded(await h.call({ action: "advance", ticket: "ACME-1" }));
        assert.equal(state(h).stage, "research");
        assert.deepEqual(
            state(h).onStart.results.map((result: { action: string; outcome: string }) => result.outcome),
            ["refused", "ran"],
        );
        assert.match(
            text,
            /jira transition: refused - Blocked by Jig: jira transition in external is refused by a rule/,
        );
        assert.equal(log.length, 2, "the comment of the first stage and the update");
        assert.equal(h.asked.length, 0);
    });

    test("a call that fails is a failure in the reply and the state, and the move stands", async () => {
        const boom = { tool: "jira", action: "update", input: { key: "{ticket}", boom: true } };
        const { h, log } = flow(ALLOW, VALUES, withStage({ id: "only", onStart: [boom, TRANSITION] }));
        const text = succeeded(await h.call({ action: "start", ticket: "ACME-1" }));
        assert.equal(state(h).stage, "only");
        assert.deepEqual(
            state(h).onStart.results.map((result: { action: string; outcome: string }) => [
                result.action,
                result.outcome,
            ]),
            [
                ["update", "failed"],
                ["transition", "ran"],
            ],
        );
        assert.match(text, /jira update: failed - Jira answered 500\./);
        assert.doesNotMatch(text, /Its second line/, "one line each");
        assert.equal(log.length, 2);
    });

    test("fills {ticket} and {values.NAME} in strings at any depth, and skips a call whose value is not set", async () => {
        const deep = {
            tool: "jira",
            action: "update",
            input: {
                key: "{ticket}",
                note: { list: ["{values.releaseLabel}-{ticket}", "{{ticket}}"], n: 3, ok: true },
            },
        };
        const missing = { tool: "jira", action: "update", input: { key: "{ticket}", label: "{values.nope}" } };
        const { h, log } = flow(ALLOW, VALUES, withStage({ id: "only", onStart: [missing, deep, TRANSITION] }));
        const text = succeeded(await h.call({ action: "start", ticket: "ACME-7" }));
        assert.deepEqual(log, [
            {
                action: "update",
                key: "ACME-7",
                note: { list: ["acme-release-1-ACME-7", "{ticket}"], n: 3, ok: true },
            },
            { action: "transition", key: "ACME-7", to: "In Progress", via: ["Open"] },
        ]);
        assert.deepEqual(
            state(h, "ACME-7").onStart.results.map((result: { outcome: string }) => result.outcome),
            ["skipped", "ran", "ran"],
        );
        assert.match(text, /jira update: skipped - there is no value "nope": add it to workflow\.values in jig\.json/);
    });

    test("a value the person left out skips every call that needs it, with no values section at all", async () => {
        const { h, log } = flow(ALLOW, {});
        succeeded(await h.call({ action: "start", ticket: "ACME-1" }));
        writeFileSync(path.join(h.ticketsDir, "ACME-1", "notes.md"), "# notes\n\nmore\n");
        succeeded(await h.call({ action: "advance", ticket: "ACME-1" }));
        assert.deepEqual(
            state(h).onStart.results.map((result: { action: string; outcome: string }) => [
                result.action,
                result.outcome,
            ]),
            [
                ["transition", "ran"],
                ["update", "skipped"],
            ],
        );
        assert.equal(log.length, 2);
    });

    test("lets the person allow these calls without allowing the agent the same tool", async () => {
        const { h, log } = flow();
        succeeded(await h.call({ action: "start", ticket: "ACME-1" }));
        assert.equal(h.asked.length, 0);
        h.person = () => "decline";
        const direct = await h.tool("jira", { action: "transition", key: "ACME-1", to: "In Progress" });
        assert.equal(direct.errorKind, "declined", "the agent's own call asks, and the person said no");
        assert.equal(h.asked.length, 1);
        assert.equal(h.asked[0]?.origin, "agent");
        assert.equal(log.length, 1, "only the workflow's comment ran");
    });

    test("is recorded: the calls carry the workflow origin and the id of the call that made them", async () => {
        const { h } = flow();
        succeeded(await h.call({ action: "start", ticket: "ACME-1" }));
        const folder = path.join(h.stateDir, "records");
        const lines = (await import("node:fs"))
            .readdirSync(folder)
            .flatMap((name) => readFileSync(path.join(folder, name), "utf8").split("\n"))
            .filter((line) => line !== "")
            .map((line) => JSON.parse(line) as Record<string, unknown>);
        const parent = lines.find((line) => line.tool === "workflow");
        const made = lines.find((line) => line.tool === "jira");
        assert.equal(parent?.origin, "agent");
        assert.equal(made?.origin, "workflow");
        assert.equal(made?.parentToolCallId, parent?.toolCallId);
        assert.equal(made?.ticket, "ACME-1");
        assert.equal(JSON.stringify(made).includes("begun"), false, "a record holds no arguments");
    });

    test("list names the calls, and the question before a move says what moving on will make", async () => {
        const { h } = flow([]);
        succeeded(await h.call({ action: "start", ticket: "ACME-1" }));
        assert.match(
            succeeded(await h.call({ action: "list" })),
            /calls on entering a stage: intake: jira comment; research: jira transition, jira update/,
        );
        const { h: gated } = flow(ALLOW, VALUES, {
            ...FLOW,
            stages: [{ id: "intake", exit: ["you-approve"] }, FLOW.stages[1], { id: "done" }],
        });
        succeeded(await gated.call({ action: "start", ticket: "ACME-1" }));
        succeeded(await gated.call({ action: "advance", ticket: "ACME-1" }));
        const asked = gated.asked.find((request) => request.tool === "workflow");
        assert.match(asked?.preview.body ?? "", /### Calls made on entering it\n\n- jira transition\n- jira update/);
    });
});
