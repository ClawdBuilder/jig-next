// A rule may name who made the call: the agent (every call's default), a workflow, or a person (a test the workbench runs
// for them). A rule with an origin matches only calls of that origin, so a person can let a workflow's calls run unasked
// without letting the agent make the same call.
// Nothing about the origin loosens the floor.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { callRecord, evaluateOperation, loadPolicyConfig, ruleMatches, sessionKey } from "@clawdbuilder/jig-policy";
import type { PolicyEvalContext } from "@clawdbuilder/jig-policy";
import type { CallClass, Operation, ToolDeclaration } from "@clawdbuilder/jig-protocol";

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-policy-origin-")));
after(() => rmSync(root, { recursive: true, force: true }));
const home = path.join(root, "home");
const work = path.join(home, "work");
mkdirSync(work, { recursive: true });
const env: NodeJS.ProcessEnv = { JIG_STATE_DIR: path.join(root, "state") };

let count = 0;
function configOf(value: unknown) {
    const file = path.join(root, `config-${++count}.json`);
    writeFileSync(file, JSON.stringify(value));
    return loadPolicyConfig({ file });
}

/** A tool `jira` whose calls are writes to the environment the input names, as a connector's classify says. */
function jira(environment = "external"): ReadonlyMap<string, ToolDeclaration> {
    const classify = (input: Readonly<Record<string, unknown>>): CallClass => ({
        action: String(input.action),
        environment,
        effect: "write",
    });
    return new Map([["jira", { tool: "jira", plugin: "jira", classify }]]);
}

const call = (tool = "jira", action = "transition"): Operation => ({
    kind: "tool.call",
    rawTool: tool,
    input: { action },
});

function judge(config: ReturnType<typeof configOf>, over: Partial<PolicyEvalContext> = {}, op: Operation = call()) {
    return evaluateOperation(op, { config, cwd: work, home, env, hasUI: true, declarations: jira(), ...over });
}

const allowWorkflow = { tool: "jira", action: "transition", origin: "workflow", decision: "allow" };

describe("a rule's origin", () => {
    test("is read from jig.json, and a value that is not an origin is a problem naming the key", () => {
        const good = configOf({ rules: [allowWorkflow, { ...allowWorkflow, origin: "agent", decision: "ask" }] });
        assert.deepEqual(good.problems, []);
        assert.deepEqual(
            good.rules.map((rule) => rule.origin),
            ["workflow", "agent"],
        );
        const bad = configOf({ rules: [{ ...allowWorkflow, origin: "robot" }] });
        assert.equal(bad.rules.length, 0, "a wrong rule is left out");
        assert.match(JSON.stringify(bad.problems), /rules\[0\]\.origin/);
    });

    test("may name a person, whose calls are the workbench's own and are not the agent's", () => {
        const config = configOf({ rules: [{ tool: "jira", origin: "person", decision: "allow" }] });
        assert.deepEqual(config.problems, []);
        assert.equal(config.rules[0]?.origin, "person");
        assert.equal(judge(config, { origin: "person" }).finalDecision, "allow");
        assert.equal(judge(config).finalDecision, "ask", "the agent's same call is not covered");
        assert.equal(judge(config, { origin: "workflow" }).finalDecision, "ask");
        const denyPerson = configOf({ rules: [{ tool: "jira", origin: "person", decision: "deny" }] });
        assert.equal(judge(denyPerson, { origin: "person" }).finalDecision, "deny");
        assert.equal(judge(denyPerson).finalDecision, "ask");
    });

    test("lets a workflow's call run unasked while the same call from the agent still asks", () => {
        const config = configOf({ rules: [allowWorkflow] });
        const agent = judge(config);
        assert.equal(agent.finalDecision, "ask", "no origin means the agent");
        assert.equal(judge(config, { origin: "agent" }).finalDecision, "ask");
        const workflow = judge(config, { origin: "workflow" });
        assert.equal(workflow.finalDecision, "allow");
        assert.equal(workflow.finalSource, "rule");
        // Another action of the same tool is not covered by a rule for transition.
        assert.equal(judge(config, { origin: "workflow" }, call("jira", "update")).finalDecision, "ask");
    });

    test("a rule for the agent does not apply to a workflow's call, and a rule with no origin applies to both", () => {
        const denyAgent = configOf({ rules: [{ tool: "jira", origin: "agent", decision: "deny" }] });
        assert.equal(judge(denyAgent).finalDecision, "deny");
        assert.equal(judge(denyAgent, { origin: "workflow" }).finalDecision, "ask");
        const both = configOf({ rules: [{ tool: "jira", decision: "allow" }] });
        assert.equal(judge(both).finalDecision, "allow");
        assert.equal(judge(both, { origin: "workflow" }).finalDecision, "allow");
    });

    test("is not looked at by ruleMatches unless the rule names one", () => {
        const call = {
            tool: "jira",
            environment: "external",
            environmentKind: "external",
            effect: "write",
            unknown: false,
        } as const;
        const rule = { tool: "jira", decision: "allow" } as const;
        assert.equal(ruleMatches(rule, call), true);
        assert.equal(ruleMatches({ ...rule, origin: "workflow" }, call), false);
        assert.equal(ruleMatches({ ...rule, origin: "workflow" }, { ...call, origin: "workflow" }), true);
        assert.equal(ruleMatches({ ...rule, origin: "agent" }, { ...call, origin: "workflow" }), false);
        assert.equal(ruleMatches({ ...rule, origin: "agent" }, call), true);
    });
});

describe("the floor holds for every origin", () => {
    test("a write to production by a workflow is still refused, whatever a rule says", () => {
        const config = configOf({ rules: [{ tool: "jira", origin: "workflow", decision: "allow" }] });
        const judged = judge(config, { origin: "workflow", declarations: jira("production") });
        assert.equal(judged.finalDecision, "deny");
        assert.equal(judged.verdict.floor, "production-write");
        // A rule that names production and a write cannot be given at all, with an origin or without.
        const lowering = configOf({
            rules: [
                { tool: "jira", environment: "production", effect: "write", origin: "workflow", decision: "allow" },
            ],
        });
        assert.equal(lowering.rules.length, 0);
        assert.match(JSON.stringify(lowering.problems), /production writes, which are always denied/);
    });

    test("a wildcard rule for workflow calls does not allow a tool nobody classified", () => {
        const config = configOf({ rules: [{ tool: "*", origin: "workflow", decision: "allow" }] });
        const mystery = call("mystery");
        const judged = judge(config, { origin: "workflow" }, mystery);
        assert.equal(judged.finalDecision, "ask");
        assert.equal(judged.verdict.floor, "unknown-tool");
        assert.equal(judge(config, { origin: "workflow", hasUI: false }, mystery).finalDecision, "deny");
    });

    test("a call that needs a screen still has none to ask on when a workflow made it", () => {
        const config = configOf({ rules: [{ tool: "jira", origin: "agent", decision: "allow" }] });
        const judged = judge(config, { origin: "workflow", hasUI: false });
        assert.equal(judged.finalDecision, "deny");
        assert.equal(judged.verdict.floor, "no-screen");
    });
});

describe("a yes for the session", () => {
    const base = { tool: "jira", action: "transition", environment: "external" } as const;

    test("is kept apart by origin, so a workflow's yes is not the agent's and the other way round", () => {
        const agent = sessionKey(base);
        assert.equal(sessionKey({ ...base, origin: "agent" }), agent, "the agent's key is what it was before origins");
        const workflow = sessionKey({ ...base, origin: "workflow" });
        assert.notEqual(workflow, agent);
        const config = configOf({});
        const answeredForWorkflow = judge(config, { origin: "workflow", sessionAllows: new Set([workflow]) });
        assert.equal(answeredForWorkflow.finalDecision, "allow");
        assert.equal(judge(config, { sessionAllows: new Set([workflow]) }).finalDecision, "ask");
        assert.equal(judge(config, { origin: "workflow", sessionAllows: new Set([agent]) }).finalDecision, "ask");
        assert.equal(judge(config, { sessionAllows: new Set([agent]) }).finalDecision, "allow");
    });
});

describe("a record", () => {
    test("carries the origin it was given, and none when the hook wrote it", () => {
        const input = {
            session: "s",
            tool: "jira",
            outcome: "ok",
            toolCallId: "c1",
            parentToolCallId: "c0",
        } as const;
        const now = new Date("2026-12-01T10:00:00Z");
        const line = callRecord({ ...input, origin: "workflow" }, now, {});
        assert.equal(line.origin, "workflow");
        assert.equal(line.parentToolCallId, "c0");
        assert.equal("origin" in callRecord(input, now, {}), false);
    });
});
