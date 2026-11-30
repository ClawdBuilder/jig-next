// A host that cannot hold a call open while a person answers: it asks `assess` what the call would ask, and later runs it
// with the answer, or refuses it for a reason of its own.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ApprovalAnswer, Assessment, ExecuteRequest, Runtime } from "@clawdbuilder/jig-runtime";
import { ordersConnector, world } from "./support.ts";
import type { Orders } from "./support.ts";

let calls = 0;
const request = (more: Partial<ExecuteRequest> = {}): ExecuteRequest => ({
    callId: `call-${++calls}`,
    tool: "orders",
    input: { action: "update", env: "staging", id: "ORD-1" },
    hasUI: true,
    ...more,
});

function setUp() {
    const made = world();
    const orders: Orders = { ran: [], version: 1 };
    const runtime = made.runtime({ connectors: [ordersConnector(orders)] });
    return { made, orders, runtime };
}

async function question(runtime: Runtime, more: Partial<ExecuteRequest> = {}) {
    const assessed = await runtime.assess(request(more));
    assert.equal(assessed.decision, "ask");
    return assessed as Extract<Assessment, { decision: "ask" }>;
}

const answer = (
    asked: Extract<Assessment, { decision: "ask" }>,
    decision: ApprovalAnswer["decision"] = "allow",
): ApprovalAnswer => ({ question: asked.question, preview: asked.preview, decision, kind: "form", waitedMs: 5 });

describe("assess", () => {
    test("builds the question without running or recording anything", async () => {
        const { made, orders, runtime } = setUp();
        const asked = await question(runtime);
        assert.equal(asked.preview.summary, "update order ORD-1");
        assert.equal(asked.request.allowSession, true);
        assert.equal(orders.ran.length, 0);
        assert.deepEqual(made.records(), []);
    });

    test("says allow, deny or invalid, and leaves the record to executeCall", async () => {
        const { made, runtime } = setUp();
        const decide = async (more: Partial<ExecuteRequest>) => (await runtime.assess(request(more))).decision;
        assert.equal(await decide({ input: { action: "list", env: "staging" } }), "allow");
        assert.equal(await decide({ input: { action: "update", env: "live-eu" } }), "deny");
        assert.equal(await decide({ hasUI: false }), "deny");
        assert.equal(await decide({ hasUI: undefined }), "deny", "this runtime has nobody to ask");
        assert.equal(await decide({ tool: "nothing" }), "deny");
        assert.equal(await decide({ refusal: { errorKind: "denied", reason: "no" } }), "deny");
        assert.equal(await decide({ input: { action: "update", env: "staging", id: "bad" } }), "invalid");
        assert.deepEqual(made.records(), []);
    });
});

describe("an answer given elsewhere", () => {
    test("runs the call with the preview that was shown, and is recorded", async () => {
        const { made, orders, runtime } = setUp();
        const asked = await question(runtime);
        orders.version = 2;
        const result = await runtime.executeCall(request({ answered: answer(asked) }));
        assert.match(result.text, /changed since the preview/, "the tool compared with what the person saw");
        orders.version = 1;
        assert.equal((await runtime.executeCall(request({ answered: answer(asked) }))).isError, false);
        const record = made.records().at(-1);
        assert.deepEqual([record?.approval, record?.answer, record?.waitedMs], ["form", "allow", 5]);
    });

    test("for the session is remembered, where the call allows it", async () => {
        const { runtime } = setUp();
        const asked = await question(runtime);
        await runtime.executeCall(request({ answered: answer(asked, "allow-session") }));
        assert.equal((await runtime.assess(request())).decision, "allow");
    });

    test("counts as a yes only for the question that was asked", async () => {
        const { orders, runtime } = setUp();
        const asked = await question(runtime);
        for (const input of [
            { action: "update", env: "staging", id: "ORD-2" },
            { action: "purge", env: "sandbox", id: "ORD-1" },
        ]) {
            const result = await runtime.executeCall(request({ input, answered: answer(asked) }));
            assert.equal(result.errorKind === "expired" || result.errorKind === "denied", true, result.text);
        }
        const moved = await runtime.executeCall(request({ cwd: "/", answered: answer(asked) }));
        assert.equal(moved.errorKind, "expired");
        assert.equal(orders.ran.length, 0);
    });

    test("that is a no never runs, even when the call would no longer ask", async () => {
        const { orders, runtime } = setUp();
        const [one, two] = [await question(runtime), await question(runtime)];
        await runtime.executeCall(request({ answered: answer(one, "allow-session") }));
        for (const [decision, kind] of [
            ["decline", "declined"],
            ["dismissed", "dismissed"],
            ["expired", "expired"],
        ] as const) {
            const result = await runtime.executeCall(request({ answered: answer(two, decision) }));
            assert.equal(result.errorKind, kind);
        }
        assert.equal(orders.ran.length, 1);
    });

    test("does not lift the floor, and needs someone who could be asked", async () => {
        const { orders, runtime } = setUp();
        const asked = await question(runtime);
        const production = { input: { action: "update", env: "live-eu", id: "ORD-1" }, answered: answer(asked) };
        assert.equal((await runtime.executeCall(request(production))).errorKind, "denied");
        const headless = await runtime.executeCall(request({ hasUI: false, answered: answer(asked) }));
        assert.equal(headless.errorKind, "no-screen");
        assert.equal(orders.ran.length, 0);
    });
});

describe("a host's own refusal", () => {
    test("runs nothing, even a read, and is recorded with the line the host chose", async () => {
        const { made, orders, runtime } = setUp();
        const refusal = { errorKind: "invalid", reason: "bad input: ORD-9", line: "the input is invalid" } as const;
        const result = await runtime.executeCall(request({ input: { action: "list", env: "staging" }, refusal }));
        assert.equal(result.outcome, "blocked");
        assert.equal(result.text, "Blocked by Jig: bad input: ORD-9");
        assert.equal(orders.ran.length, 0);
        const [record] = made.records();
        assert.deepEqual([record?.decision, record?.errorKind, record?.environment], ["deny", "invalid", "staging"]);
        assert.equal(record?.error, "the input is invalid");
    });
});
