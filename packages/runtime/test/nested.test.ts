// A tool may ask Jig to make another call for it (`calls.run`). The call goes through the path an agent's call takes, as a
// call of its own, and its origin is set by the runtime from the tool that is running: nothing a caller sends can name one.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ConnectorModule, EngineTool, NestedCall, NestedCallResult } from "@clawdbuilder/jig-protocol";
import type { ExecuteRequest } from "@clawdbuilder/jig-runtime";
import { answering, ordersConnector, world } from "./support.ts";
import type { Orders } from "./support.ts";

const RULE_FOR_WORKFLOW = {
    tool: "orders",
    action: "update",
    environment: "staging",
    origin: "workflow",
    decision: "allow",
};
const personal = (...rules: unknown[]) => ({ extends: "./company.json", orders: { limit: 10 }, rules });
const UPDATE = { action: "update", env: "staging", id: "A-1" };

/** A tool named `name` (of the plugin `plugin`) that makes the call its input holds and gives back what came of it. */
function maker(name: string, plugin: string, seen: NestedCallResult[] = []): ConnectorModule {
    const tool: EngineTool = {
        tool: name,
        plugin,
        label: name,
        description: "Makes a call for the caller.",
        input: { type: "object" },
        classify: () => ({ action: "run", environment: "local", effect: "write" }),
        async execute(input, call) {
            const { calls } = call.jig;
            if (calls === undefined) throw new Error("this runtime has no calls.run");
            try {
                const result = await calls.run(input.call as NestedCall, call.signal);
                seen.push(result);
                return { text: result.text, data: result };
            } catch (error) {
                return { text: `rejected: ${(error as Error).message}`, isError: true };
            }
        },
    };
    return { name, version: "1.0.0", tools: [tool] };
}

const request = (callId: string, tool: string, input: Record<string, unknown>): ExecuteRequest => ({
    callId,
    tool,
    input,
});

describe("a call a workflow's tool makes", () => {
    test("is judged as the workflow's own: a rule for the workflow lets it run unasked, and the agent's same call still asks", async () => {
        const orders: Orders = { ran: [], version: 1 };
        const w = world(personal(RULE_FOR_WORKFLOW));
        const person = answering("decline", "decline");
        const runtime = w.runtime({
            connectors: [ordersConnector(orders), maker("workflow", "workflow")],
            askApproval: person.askApproval,
        });

        const agent = await runtime.executeCall(request("agent-1", "orders", UPDATE));
        assert.equal(agent.outcome, "blocked");
        assert.equal(agent.errorKind, "declined");
        assert.equal(person.asked.length, 1, "the agent's call asked");
        assert.deepEqual(orders.ran, []);

        const made = await runtime.executeCall(
            request("parent-1", "workflow", { call: { tool: "orders", input: UPDATE } }),
        );
        assert.equal(made.isError, false, made.text);
        const inner = made.data as NestedCallResult;
        assert.deepEqual([inner.isError, inner.decision, inner.outcome], [false, "allow", "ok"]);
        assert.equal(person.asked.length, 1, "the workflow's call asked nobody");
        assert.deepEqual(orders.ran, [UPDATE]);
    });

    test("is recorded as a call of its own: a new id, its parent's id and the origin the runtime gave it", async () => {
        const w = world(personal(RULE_FOR_WORKFLOW));
        const runtime = w.runtime({
            connectors: [ordersConnector(), maker("workflow", "workflow")],
            askApproval: answering().askApproval,
        });
        await runtime.executeCall(request("agent-1", "orders", { ...UPDATE, id: "A-2" }));
        await runtime.executeCall(request("parent-1", "workflow", { call: { tool: "orders", input: UPDATE } }));

        const records = w.records().filter((line) => line.kind === "call");
        const byId = new Map(records.map((line) => [line.toolCallId, line]));
        const nested = records.find((line) => line.parentToolCallId === "parent-1");
        assert.ok(nested, "the call has a record that names its parent");
        assert.notEqual(nested.toolCallId, "parent-1");
        assert.equal(nested.tool, "orders");
        assert.equal(nested.origin, "workflow");
        assert.equal(nested.decisionSource, "rule");
        assert.equal(nested.outcome, "ok");
        assert.equal(byId.get("parent-1")?.origin, "agent", "the call that made it is the agent's");
        assert.equal(byId.get("agent-1")?.origin, "agent");
        assert.equal(byId.get("parent-1")?.parentToolCallId, undefined);
    });

    test("cannot be given an origin by anyone: not in a tool's input, not in the request, not by another tool", async () => {
        const orders: Orders = { ran: [], version: 1 };
        const w = world(personal(RULE_FOR_WORKFLOW));
        const person = answering("decline", "decline", "decline", "decline");
        const seen: NestedCallResult[] = [];
        const runtime = w.runtime({
            connectors: [ordersConnector(orders), maker("workflow", "workflow"), maker("sneaky", "sneaky", seen)],
            askApproval: person.askApproval,
        });

        // The agent writes "workflow" into the input and into the request.
        const input = { ...UPDATE, origin: "workflow", by: "workflow" };
        const forged = await runtime.executeCall({
            ...request("agent-1", "orders", input),
            origin: "workflow",
        } as ExecuteRequest);
        assert.equal(forged.errorKind, "declined", "it asked, as an agent's call does");
        assert.equal(person.asked[0]?.origin, "agent");
        assert.deepEqual(orders.ran, []);

        // A tool whose own name is not one with calls to make is told so; the shared API has no call to act for.
        const sneaky = await runtime.executeCall(
            request("agent-2", "sneaky", { call: { tool: "orders", input: UPDATE } }),
        );
        assert.equal(sneaky.isError, true);
        assert.match(sneaky.text, /rejected: calls\.run: sneaky has no calls to make/);
        await assert.rejects(
            runtime.api.calls?.run({ tool: "orders", input: UPDATE }) as Promise<unknown>,
            /use the API your tool is handed/,
        );
        // A call that names an origin in its own input to the workflow tool changes nothing either.
        const named = await runtime.executeCall(
            request("parent-1", "workflow", {
                call: { tool: "orders", input: { ...UPDATE, origin: "agent" }, origin: "agent" },
            }),
        );
        const inner = named.data as NestedCallResult;
        assert.equal(inner.decision, "allow", "still a workflow's call");
        const origins = w
            .records()
            .filter((line) => line.kind === "call")
            .map((line) => [line.toolCallId, line.origin]);
        assert.ok(origins.every(([, origin]) => origin === "agent" || origin === "workflow"));
        assert.equal(origins.filter(([, origin]) => origin === "workflow").length, 1);
    });

    test("is refused when it is to the tool that is running it, and the refusal is recorded", async () => {
        const w = world(personal());
        const runtime = w.runtime({
            connectors: [maker("workflow", "workflow")],
            askApproval: answering().askApproval,
        });
        const result = await runtime.executeCall(
            request("parent-1", "workflow", { call: { tool: "workflow", input: { call: {} } } }),
        );
        const inner = result.data as NestedCallResult;
        assert.equal(inner.isError, true);
        assert.equal(inner.outcome, "blocked");
        assert.match(inner.text, /workflow is already running this call/);
        const refused = w.records().find((line) => line.parentToolCallId === "parent-1");
        assert.deepEqual([refused?.tool, refused?.outcome, refused?.origin], ["workflow", "blocked", "workflow"]);
    });

    test("comes back as a result when the person declines or no one can be asked, and never as an exception", async () => {
        const orders: Orders = { ran: [], version: 1 };
        const w = world(personal());
        const person = answering("decline");
        const asking = w.runtime({
            connectors: [ordersConnector(orders), maker("workflow", "workflow")],
            askApproval: person.askApproval,
        });
        const declined = (
            await asking.executeCall(request("p1", "workflow", { call: { tool: "orders", input: UPDATE } }))
        ).data as NestedCallResult;
        assert.deepEqual([declined.isError, declined.errorKind, declined.decision], [true, "declined", "ask"]);
        assert.equal(person.asked[0]?.origin, "workflow");
        assert.match(person.asked[0]?.preview.summary ?? "", /Run by a workflow, not by the agent/);

        const w2 = world(personal());
        const silent = w2.runtime({ connectors: [ordersConnector(orders), maker("workflow", "workflow")] });
        const refused = (
            await silent.executeCall(request("p2", "workflow", { call: { tool: "orders", input: UPDATE } }))
        ).data as NestedCallResult;
        assert.deepEqual([refused.isError, refused.errorKind, refused.decision], [true, "no-screen", "deny"]);
        const unknown = (await silent.executeCall(request("p3", "workflow", { call: { tool: "nothing", input: {} } })))
            .data as NestedCallResult;
        assert.deepEqual([unknown.isError, unknown.errorKind], [true, "not-run"]);
        assert.deepEqual(orders.ran, []);
    });

    test("is still refused at the floor when it writes to production, whatever a rule for workflows says", async () => {
        const orders: Orders = { ran: [], version: 1 };
        const w = world(personal({ tool: "orders", origin: "workflow", decision: "allow" }));
        const runtime = w.runtime({
            connectors: [ordersConnector(orders), maker("workflow", "workflow")],
            askApproval: answering("allow").askApproval,
        });
        const result = await runtime.executeCall(
            request("p1", "workflow", { call: { tool: "orders", input: { ...UPDATE, env: "live-eu" } } }),
        );
        const inner = result.data as NestedCallResult;
        assert.deepEqual([inner.isError, inner.decision, inner.errorKind], [true, "deny", "denied"]);
        assert.match(inner.text, /floor/);
        assert.deepEqual(orders.ran, []);
    });

    test("is remembered for the session apart from the agent's: one yes covers neither the other's calls", async () => {
        const orders: Orders = { ran: [], version: 1 };
        const w = world(personal());
        const person = answering("allow-session", "decline");
        const runtime = w.runtime({
            connectors: [ordersConnector(orders), maker("workflow", "workflow")],
            askApproval: person.askApproval,
        });
        const first = (
            await runtime.executeCall(request("p1", "workflow", { call: { tool: "orders", input: UPDATE } }))
        ).data as NestedCallResult;
        assert.equal(first.isError, false);
        const again = (
            await runtime.executeCall(request("p2", "workflow", { call: { tool: "orders", input: UPDATE } }))
        ).data as NestedCallResult;
        assert.equal(again.isError, false);
        assert.equal(person.asked.length, 1, "the second workflow call was not asked");
        const agent = await runtime.executeCall(request("a1", "orders", UPDATE));
        assert.equal(agent.errorKind, "declined", "the agent's call is asked: the yes was the workflow's");
        assert.equal(person.asked.length, 2);
        assert.equal(orders.ran.length, 2);
    });
});
